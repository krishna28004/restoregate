using System.Text.Json;

namespace RestoreGate.Core;

public sealed record VerifiedRestore(CopyResult Copy, RestoreReceipt Receipt);
public sealed record RestoreReceiptCheck(int Matched, int Changed, int Missing, int Unreadable);

public sealed record RestoreReceipt(int Version, DateTimeOffset VerifiedAtUtc, IReadOnlyList<BackupFile> Files)
{
    internal const int CurrentVersion = 1;

    public void Save(string path, CancellationToken token = default)
    {
        token.ThrowIfCancellationRequested();
        var target = SafePaths.Local(path);
        if (!SafePaths.SafeName(Path.GetFileName(target)))
            throw new ArgumentException("Choose an ordinary filename for the verification receipt.");
        var parent = SafePaths.Folder(Path.GetDirectoryName(target)!);
        var pending = Path.Combine(parent, $".restoregate-{Guid.NewGuid():N}.pending");
        var staged = false;
        try
        {
            using (var output = new FileStream(pending, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                staged = true;
                JsonSerializer.Serialize(output, this);
                if (output.Length > Backups.MaxManifestBytes)
                    throw new InvalidDataException("The verification receipt is too large.");
                output.Flush(flushToDisk: true);
            }
            token.ThrowIfCancellationRequested();
            File.Move(pending, target, overwrite: false);
            staged = false;
        }
        finally
        {
            if (staged) File.Delete(pending);
        }
    }

    public static RestoreReceiptCheck Verify(string receiptPath, string restoredFolder, CancellationToken token = default)
    {
        token.ThrowIfCancellationRequested();
        var path = SafePaths.Local(receiptPath);
        if (!SafePaths.SafeName(Path.GetFileName(path)))
            throw new ArgumentException("Choose an ordinary verification receipt file.");
        SafePaths.ExistingOrdinary(path);
        using var input = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        if (input.Length > Backups.MaxManifestBytes)
            throw new InvalidDataException("The verification receipt is too large.");
        var receipt = JsonSerializer.Deserialize<RestoreReceipt>(input);
        if (receipt is not { Version: CurrentVersion, Files.Count: > 0 and <= Backups.MaxEntries } ||
            receipt.VerifiedAtUtc == default)
            throw new InvalidDataException("This is not a supported RestoreGate verification receipt.");

        var root = SafePaths.Folder(restoredFolder);
        var entries = new Dictionary<string, BackupFile>(StringComparer.OrdinalIgnoreCase);
        foreach (var file in receipt.Files)
        {
            token.ThrowIfCancellationRequested();
            if (file is null || file.Bytes < 0 || file.Sha256 is not { Length: 64 } ||
                !file.Sha256.All(char.IsAsciiHexDigit) || !entries.TryAdd(SafePaths.RelativePath(root, file.Path), file))
                throw new InvalidDataException("The verification receipt contains an invalid file entry.");
        }

        int matched = 0, changed = 0, missing = 0, unreadable = 0;
        foreach (var (filePath, entry) in entries)
        {
            token.ThrowIfCancellationRequested();
            try
            {
                if (Backups.Matches(entry, SafePaths.Fingerprint(filePath, token))) matched++;
                else changed++;
            }
            catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException) { missing++; }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { unreadable++; }
        }
        return new(matched, changed, missing, unreadable);
    }
}
