using System.Text.Json;

namespace RestoreGate.Core;

public sealed record BackupFile(string Path, long Bytes, string Sha256);
public sealed record BackupManifest(int Version, string SourceName, DateTimeOffset CreatedAt, string[] Directories,
    BackupFile[] Files, int SkippedLinks);
public sealed record BackupSnapshot(string Folder, BackupManifest Manifest)
{
    public string Name => Manifest.SourceName;
    public string VersionFolderName => Path.GetFileName(Folder);
    public DateTimeOffset CreatedAt => Manifest.CreatedAt;
    public int ItemCount => Manifest.Files.Length;
}
public sealed record BackupListing(IReadOnlyList<BackupSnapshot> Snapshots, int Unreadable);

public static class Backups
{
    internal const int MaxEntries = 100_000;
    internal const int MaxManifestBytes = 64 * 1024 * 1024;
    private const string ManifestName = "restoregate.json";

    public static BackupSnapshot Create(string source, string destination, CancellationToken token = default,
        IProgress<int>? progress = null)
    {
        token.ThrowIfCancellationRequested();
        var from = SafePaths.Folder(source);
        var root = SafePaths.Folder(destination);
        if (SafePaths.Under(from, root) || SafePaths.Under(root, from))
            throw new ArgumentException("Choose separate source and backup folders.");
        token.ThrowIfCancellationRequested();
        var output = SafePaths.NewOutput(root, "Backup");
        var data = Path.Combine(output.Pending, "data");
        Directory.CreateDirectory(data);
        List<string> folders = [];
        List<BackupFile> files = [];
        int links = 0;
        SafePaths.VisitTree(from, (path, directory) =>
        {
            if (folders.Count + files.Count >= MaxEntries)
                throw new IOException("This version supports up to 100,000 entries per backup.");
            var relative = Path.GetRelativePath(from, path);
            var target = SafePaths.RelativePath(data, relative);
            if (directory)
            {
                folders.Add(relative);
                Directory.CreateDirectory(target);
            }
            else
            {
                var (bytes, hash) = SafePaths.CopyFile(path, target, token);
                files.Add(new(relative, bytes, hash));
                if (files.Count == 1 || files.Count % 10 == 0) progress?.Report(files.Count);
            }
        }, () => links++, token);
        token.ThrowIfCancellationRequested();
        var manifest = new BackupManifest(1, Path.GetFileName(from) is { Length: > 0 } name ? name : from,
            DateTimeOffset.UtcNow, folders.ToArray(), files.ToArray(), links);
        using (var stream = new FileStream(Path.Combine(output.Pending, ManifestName), FileMode.CreateNew,
                   FileAccess.Write, FileShare.None))
        {
            JsonSerializer.Serialize(stream, manifest);
            if (stream.Length > MaxManifestBytes) throw new IOException("The backup manifest exceeds its supported size.");
            stream.Flush(flushToDisk: true);
        }
        token.ThrowIfCancellationRequested();
        return new(SafePaths.Finish(output), manifest);
    }

    public static BackupListing List(string destination, CancellationToken token = default)
    {
        var parent = SafePaths.Folder(destination);
        List<BackupSnapshot> snapshots = [];
        int unreadable = 0;
        foreach (var folder in Directory.EnumerateDirectories(parent, "Backup-*"))
        {
            token.ThrowIfCancellationRequested();
            if (folder.EndsWith(".pending", StringComparison.OrdinalIgnoreCase)) continue;
            try { snapshots.Add(Open(folder, token)); }
            catch (IOException) { unreadable++; }
            catch (UnauthorizedAccessException) { unreadable++; }
            catch (JsonException) { unreadable++; }
            catch (InvalidDataException) { unreadable++; }
        }
        return new(snapshots.OrderByDescending(item => item.CreatedAt).ToArray(), unreadable);
    }

    public static BackupSnapshot Open(string folder) => Open(folder, CancellationToken.None);

    internal static BackupSnapshot Open(string folder, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        var root = SafePaths.Folder(folder);
        if (root.EndsWith(".pending", StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("This backup was not published. Choose a completed backup.");
        var info = Path.Combine(root, ManifestName);
        SafePaths.ExistingOrdinary(info);
        using var stream = new FileStream(info, FileMode.Open, FileAccess.Read, FileShare.Read);
        if (stream.Length > MaxManifestBytes) throw new InvalidDataException("The manifest is too large.");
        var manifest = JsonSerializer.Deserialize<BackupManifest>(stream)
            ?? throw new InvalidDataException("The backup has no manifest.");
        if (manifest.Version != 1 || manifest.Files is null || manifest.Directories is null ||
            manifest.Files.Length > MaxEntries || manifest.Directories.Length > MaxEntries - manifest.Files.Length ||
            string.IsNullOrWhiteSpace(manifest.SourceName) || manifest.CreatedAt == default)
            throw new InvalidDataException("The backup manifest is invalid.");
        var data = SafePaths.Folder(Path.Combine(root, "data"));
        var paths = new Dictionary<string, bool>(StringComparer.OrdinalIgnoreCase);
        foreach (var folderPath in manifest.Directories)
        {
            token.ThrowIfCancellationRequested();
            if (!paths.TryAdd(SafePaths.RelativePath(data, folderPath), false))
                throw new InvalidDataException("The backup lists a directory more than once.");
        }
        foreach (var file in manifest.Files)
        {
            token.ThrowIfCancellationRequested();
            if (file is null || file.Bytes < 0 || file.Sha256 is not { Length: 64 } ||
                !file.Sha256.All(Uri.IsHexDigit) || !paths.TryAdd(SafePaths.RelativePath(data, file.Path), true))
                throw new InvalidDataException("The backup contains an invalid file entry.");
        }
        token.ThrowIfCancellationRequested();
        var sortedPaths = paths.Keys.ToArray();
        Array.Sort(sortedPaths, StringComparer.OrdinalIgnoreCase);
        foreach (var (path, isFile) in paths)
        {
            token.ThrowIfCancellationRequested();
            if (!isFile) continue;
            var prefix = path + Path.DirectorySeparatorChar;
            var first = Array.BinarySearch(sortedPaths, prefix, StringComparer.OrdinalIgnoreCase);
            if (first < 0) first = ~first;
            if (first < sortedPaths.Length && sortedPaths[first].StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("The backup lists a file as the parent of another entry.");
        }
        token.ThrowIfCancellationRequested();
        return new(root, manifest);
    }

    public static CopyResult Restore(string snapshot, string destination, CancellationToken token = default,
        IProgress<int>? progress = null)
    {
        var checkedSnapshot = Open(snapshot, token);
        var finalRoot = SafePaths.Folder(destination);
        if (SafePaths.Under(checkedSnapshot.Folder, finalRoot))
            throw new ArgumentException("Choose a restore folder outside this backup.");
        return RestoreFiles(checkedSnapshot.Folder, finalRoot, checkedSnapshot.Manifest.Directories,
            checkedSnapshot.Manifest.Files, token, progress);
    }

    internal static CopyResult RestoreFiles(string snapshot, string destination, IReadOnlyList<string> directories,
        IReadOnlyList<BackupFile> files, CancellationToken token, IProgress<int>? progress)
    {
        token.ThrowIfCancellationRequested();
        var output = SafePaths.NewOutput(destination, "Restored");
        var data = Path.Combine(snapshot, "data");
        foreach (var relative in directories)
        {
            token.ThrowIfCancellationRequested();
            Directory.CreateDirectory(SafePaths.RelativePath(output.Pending, relative));
        }
        int count = 0;
        foreach (var file in files)
        {
            token.ThrowIfCancellationRequested();
            var source = SafePaths.RelativePath(data, file.Path);
            var target = SafePaths.RelativePath(output.Pending, file.Path);
            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            if (!Matches(file, SafePaths.CopyFile(source, target, token)))
                throw new InvalidDataException("A file failed its backup checksum. The partial restore is marked .pending.");
            if (!Matches(file, SafePaths.Fingerprint(target, token)))
                throw new InvalidDataException("A file failed verification after writing. The partial restore is marked .pending.");
            if (++count == 1 || count % 10 == 0) progress?.Report(count);
        }
        token.ThrowIfCancellationRequested();
        return new(SafePaths.Finish(output), count);
    }

    internal static bool Matches(BackupFile entry, (long Bytes, string Hash) fingerprint) =>
        entry.Bytes == fingerprint.Bytes && entry.Sha256.Equals(fingerprint.Hash, StringComparison.OrdinalIgnoreCase);
}
