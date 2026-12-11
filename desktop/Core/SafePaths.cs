using System.Buffers;
using System.Security.Cryptography;

namespace RestoreGate.Core;

internal static class SafePaths
{
    public static string Local(string path)
    {
        if (string.IsNullOrWhiteSpace(path) || !Path.IsPathFullyQualified(path) ||
            path.Length < 3 || !char.IsAsciiLetter(path[0]) || path[1] != ':' ||
            (path[2] != '\\' && path[2] != '/'))
            throw new ArgumentException("Choose a folder on a local drive.");
        return Path.TrimEndingDirectorySeparator(Path.GetFullPath(path));
    }

    public static bool Under(string root, string other) =>
        string.Equals(root, other, StringComparison.OrdinalIgnoreCase) ||
        other.StartsWith(Path.EndsInDirectorySeparator(root) ? root : root + Path.DirectorySeparatorChar,
            StringComparison.OrdinalIgnoreCase);

    public static bool SafeName(string name)
    {
        if (string.IsNullOrWhiteSpace(name) || name is "." or ".." || name.EndsWith('.') ||
            name.EndsWith(' ') || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)
            return false;
        var prefix = name.Split('.')[0].TrimEnd().ToUpperInvariant();
        return prefix is not ("CON" or "PRN" or "AUX" or "NUL" or "CONIN$" or "CONOUT$") &&
            !((prefix.StartsWith("COM", StringComparison.Ordinal) || prefix.StartsWith("LPT", StringComparison.Ordinal)) &&
               prefix.Length == 4 && "123456789¹²³".Contains(prefix[3]));
    }

    public static string RelativePath(string root, string relative)
    {
        if (string.IsNullOrEmpty(relative) || Path.IsPathRooted(relative) ||
            relative.Split(new[] { '/', '\\' }).Any(segment => !SafeName(segment)))
            throw new InvalidDataException("The backup contains an unsafe file path.");
        var resolved = Path.GetFullPath(Path.Combine(root, relative));
        if (!Under(root, resolved) || string.Equals(root, resolved, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("The backup path points outside the selected folder.");
        return resolved;
    }

    public static bool IsLink(string path) => (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0;

    public static void ExistingOrdinary(string path)
    {
        for (string? location = path; location is not null; location = Path.GetDirectoryName(location))
            if (IsLink(location)) throw new IOException("Choose a folder without a junction or symbolic link.");
    }

    public static string Folder(string path)
    {
        var folder = Local(path);
        if (!Directory.Exists(folder)) throw new DirectoryNotFoundException("Choose an existing folder.");
        ExistingOrdinary(folder);
        return folder;
    }

    public static (string Pending, string Final) NewOutput(string parent, string label)
    {
        var root = Folder(parent);
        var token = Guid.NewGuid().ToString("N")[..12];
        var name = $"{label}-{DateTime.Now:yyyyMMdd-HHmmss}-{token}";
        var final = RelativePath(root, name);
        var pending = RelativePath(root, name + ".pending");
        if (Directory.Exists(pending) || File.Exists(pending) || Directory.Exists(final) || File.Exists(final))
            throw new IOException("The output name is already in use. Try again.");
        Directory.CreateDirectory(pending);
        return (pending, final);
    }

    public static string Finish((string Pending, string Final) paths)
    {
        ExistingOrdinary(paths.Pending);
        Directory.Move(paths.Pending, paths.Final);
        return paths.Final;
    }

    public static (long Bytes, string Hash) CopyFile(string source, string destination, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        ExistingOrdinary(source);
        ExistingOrdinary(Path.GetDirectoryName(destination)!);
        using var input = new FileStream(source, FileMode.Open, FileAccess.Read, FileShare.Read);
        using var output = new FileStream(destination, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        var fingerprint = Fingerprint(input, output, token);
        output.Flush(flushToDisk: true);
        return fingerprint;
    }

    public static (long Bytes, string Hash) Fingerprint(string path, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        ExistingOrdinary(path);
        using var input = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 4096,
            FileOptions.SequentialScan);
        return Fingerprint(input, null, token);
    }

    private static (long Bytes, string Hash) Fingerprint(Stream input, Stream? output, CancellationToken token)
    {
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        const int bufferSize = 128 * 1024;
        var buffer = ArrayPool<byte>.Shared.Rent(bufferSize);
        long length = 0;
        try
        {
            while (true)
            {
                token.ThrowIfCancellationRequested();
                var read = input.Read(buffer, 0, bufferSize);
                if (read == 0) break;
                output?.Write(buffer, 0, read);
                hash.AppendData(buffer, 0, read);
                length += read;
            }
            return (length, Convert.ToHexString(hash.GetHashAndReset()));
        }
        finally
        {
            ArrayPool<byte>.Shared.Return(buffer, clearArray: true);
        }
    }

    public static void VisitTree(string root, Action<string, bool> visit, Action onLink, CancellationToken token)
    {
        var subfolders = new Stack<string>();
        subfolders.Push(root);
        while (subfolders.TryPop(out var path))
        {
            token.ThrowIfCancellationRequested();
            ExistingOrdinary(path);
            foreach (var item in Directory.EnumerateFileSystemEntries(path))
            {
                token.ThrowIfCancellationRequested();
                var attributes = File.GetAttributes(item);
                if ((attributes & FileAttributes.ReparsePoint) != 0)
                {
                    onLink();
                    continue;
                }
                var directory = (attributes & FileAttributes.Directory) != 0;
                visit(item, directory);
                if (directory) subfolders.Push(item);
            }
        }
    }
}
