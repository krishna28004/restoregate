using System.Buffers.Binary;
using System.Security.Principal;
using System.Text;

namespace RestoreGate.Core;

public sealed record RecycleMetadata(string OriginalPath, long Bytes, DateTimeOffset DeletedAt);
public sealed record DeletedItem(string OriginalPath, long Bytes, DateTimeOffset DeletedAt, bool IsDirectory,
    string ContentPath)
{
    public string Name => Path.GetFileName(OriginalPath);
    public string Kind => IsDirectory ? "Folder" : "File";
    public string Size => IsDirectory ? "—" : Bytes.ToString("N0") + " bytes";
}
public sealed record RecycleScan(IReadOnlyList<DeletedItem> Items, int Skipped, int UnreadableLocations);
public sealed record CopyResult(string OutputFolder, int Files, int SkippedLinks = 0);

public static class RecycleBin
{
    private const int MaxMetadata = 65_564;
    private static readonly UnicodeEncoding Utf16 = new(false, false, true);

    public static bool TryRead(ReadOnlySpan<byte> bytes, out RecycleMetadata? entry)
    {
        entry = null;
        if (bytes.Length < 26 || bytes.Length > MaxMetadata) return false;
        var version = BinaryPrimitives.ReadInt64LittleEndian(bytes);
        var size = BinaryPrimitives.ReadInt64LittleEndian(bytes[8..]);
        var fileTime = BinaryPrimitives.ReadInt64LittleEndian(bytes[16..]);
        ReadOnlySpan<byte> name;
        if (version == 1 && bytes.Length >= 544) name = bytes.Slice(24, 520);
        else if (version == 2 && bytes.Length >= 30)
        {
            var characters = BinaryPrimitives.ReadInt32LittleEndian(bytes[24..]);
            if (characters < 2 || characters > 32768 || bytes.Length < 28 + (characters * 2)) return false;
            name = bytes.Slice(28, characters * 2);
        }
        else return false;
        if (size < 0 || fileTime <= 0) return false;
        try
        {
            var end = 0;
            while (end + 1 < name.Length && (name[end] != 0 || name[end + 1] != 0)) end += 2;
            if (end == 0 || end >= name.Length) return false;
            var original = Utf16.GetString(name[..end]);
            if (original.Any(char.IsControl)) return false;
            var localPath = SafePaths.Local(original);
            if (!SafePaths.SafeName(Path.GetFileName(localPath))) return false;
            entry = new(localPath, size, DateTimeOffset.FromFileTime(fileTime).ToUniversalTime());
            return true;
        }
        catch (ArgumentException) { return false; }
        catch (NotSupportedException) { return false; }
    }

    public static RecycleScan ScanCurrentUser(CancellationToken token = default)
    {
        using var identity = WindowsIdentity.GetCurrent();
        var sid = identity.User?.Value ?? throw new InvalidOperationException("Windows account details are unavailable.");
        var bins = new List<string>();
        foreach (var drive in DriveInfo.GetDrives())
        {
            if (drive.DriveType is not (DriveType.Fixed or DriveType.Removable)) continue;
            try
            {
                if (drive.IsReady) bins.Add(Path.Combine(drive.RootDirectory.FullName, "$Recycle.Bin", sid));
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
        return ScanFolders(bins, token);
    }

    // Also accepts test fixture directories; the app uses only ScanCurrentUser.
    public static RecycleScan ScanFolders(IEnumerable<string> bins, CancellationToken token = default)
    {
        List<DeletedItem> items = [];
        int skipped = 0, unreadable = 0;
        foreach (var bin in bins)
        {
            token.ThrowIfCancellationRequested();
            try
            {
                var folder = SafePaths.Local(bin);
                if (!Directory.Exists(folder)) continue;
                SafePaths.ExistingOrdinary(folder);
                foreach (var index in Directory.EnumerateFiles(folder, "$I*", SearchOption.TopDirectoryOnly))
                {
                    token.ThrowIfCancellationRequested();
                    try
                    {
                        SafePaths.ExistingOrdinary(index);
                        using var stream = new FileStream(index, FileMode.Open, FileAccess.Read, FileShare.Read);
                        if (stream.Length is < 26 or > MaxMetadata) { skipped++; continue; }
                        var buffer = new byte[(int)stream.Length];
                        stream.ReadExactly(buffer);
                        if (!TryRead(buffer, out var metadata) || metadata is null) { skipped++; continue; }
                        var name = Path.GetFileName(index);
                        if (name.Length < 3 || !name.StartsWith("$I", StringComparison.OrdinalIgnoreCase))
                        { skipped++; continue; }
                        var content = SafePaths.RelativePath(folder, "$R" + name[2..]);
                        SafePaths.ExistingOrdinary(content);
                        var directory = Directory.Exists(content);
                        if (!directory && (!File.Exists(content) || new FileInfo(content).Length != metadata.Bytes))
                        { skipped++; continue; }
                        items.Add(new(metadata.OriginalPath, metadata.Bytes, metadata.DeletedAt, directory, content));
                    }
                    catch (IOException) { skipped++; }
                    catch (UnauthorizedAccessException) { skipped++; }
                }
            }
            catch (IOException) { unreadable++; }
            catch (UnauthorizedAccessException) { unreadable++; }
        }

        return new(items.OrderByDescending(item => item.DeletedAt).ToArray(), skipped, unreadable);
    }

    public static CopyResult Restore(IReadOnlyCollection<DeletedItem> items, string destination, CancellationToken token = default)
    {
        token.ThrowIfCancellationRequested();
        if (items.Count == 0) throw new ArgumentException("Select at least one item.");
        var destinationFolder = SafePaths.Folder(destination);
        if (destinationFolder.Split(Path.DirectorySeparatorChar).Contains("$Recycle.Bin", StringComparer.OrdinalIgnoreCase) ||
            items.Any(item => item.IsDirectory && SafePaths.Under(SafePaths.Local(item.ContentPath), destinationFolder)))
            throw new ArgumentException("Choose a recovery folder outside the Recycle Bin and the files being copied.");
        token.ThrowIfCancellationRequested();
        var output = SafePaths.NewOutput(destinationFolder, "Recovered");
        int count = 0, index = 0, links = 0;
        foreach (var item in items)
        {
            token.ThrowIfCancellationRequested();
            if (!SafePaths.SafeName(item.Name)) throw new InvalidDataException("An item had an unsafe name.");
            var content = SafePaths.Local(item.ContentPath);
            if (!Path.GetFileName(content).StartsWith("$R", StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("An item is missing its Recycle Bin content.");
            var slot = Path.Combine(output.Pending, (++index).ToString("D3"));
            Directory.CreateDirectory(slot);
            var target = SafePaths.RelativePath(slot, item.Name);
            if (item.IsDirectory)
            {
                SafePaths.ExistingOrdinary(content);
                Directory.CreateDirectory(target);
                SafePaths.VisitTree(content, (path, isFolder) =>
                {
                    var copied = SafePaths.RelativePath(target, Path.GetRelativePath(content, path));
                    if (isFolder) Directory.CreateDirectory(copied);
                    else { SafePaths.CopyFile(path, copied, token); count++; }
                }, () => links++, token);
            }
            else
            {
                var copied = SafePaths.CopyFile(content, target, token);
                if (copied.Bytes != item.Bytes) throw new IOException("A file changed while recovering it.");
                count++;
            }
        }
        token.ThrowIfCancellationRequested();
        return new(SafePaths.Finish(output), count, links);
    }
}
