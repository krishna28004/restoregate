namespace RestoreGate.Core;

public enum CoverageStatus
{
    Match, NoCopy, DifferentVersion, BackupUnreadable, CandidateUnreadable, NamedStreamsUnverified, StreamInspectionFailed
}

public sealed record CoverageFile(string RelativePath, CoverageStatus Status)
{
    internal BackupFile? VerifiedEntry { get; init; }

    public string Outcome => Status switch
    {
        CoverageStatus.Match => "Verified match",
        CoverageStatus.NoCopy => "No entry in backup",
        CoverageStatus.DifferentVersion => "Different version",
        CoverageStatus.BackupUnreadable => "Backup missing, unreadable, or damaged",
        CoverageStatus.NamedStreamsUnverified => "Unverified: named data streams",
        CoverageStatus.StreamInspectionFailed => "Unverified: stream check failed",
        _ => "Current file unreadable",
    };
}

public enum BackupVolumeRelationship { Unknown, SameVolume, DifferentVolumes }

public sealed record CoverageResult(IReadOnlyList<CoverageFile> Files, int Matched, int SkippedLinks)
{
    public BackupVolumeRelationship VolumeRelationship { get; init; }
}

public static class BackupCoverage
{
    public static CoverageResult Check(string source, string snapshot, CancellationToken token = default,
        IProgress<int>? progress = null)
    {
        token.ThrowIfCancellationRequested();
        var candidate = SafePaths.Folder(source);
        var backup = Backups.Open(snapshot, token);
        if (SafePaths.Under(candidate, backup.Folder) || SafePaths.Under(backup.Folder, candidate))
            throw new ArgumentException("Choose a candidate folder separate from the selected backup.");
        var data = Path.Combine(backup.Folder, "data");
        var entries = IndexFiles(backup, data);
        List<CoverageFile> checks = [];
        var matches = 0;
        var links = 0;
        SafePaths.VisitTree(candidate, (path, directory) =>
        {
            if (directory) return;
            if (checks.Count >= Backups.MaxEntries)
                throw new IOException("The coverage check supports up to 100,000 files.");
            var relative = Path.GetRelativePath(candidate, path);
            var savedPath = SafePaths.RelativePath(data, relative);
            var status = entries.TryGetValue(savedPath, out var entry)
                ? Compare(path, SafePaths.RelativePath(data, entry.Path), entry, token)
                : CoverageStatus.NoCopy;
            checks.Add(new(relative, status) { VerifiedEntry = status == CoverageStatus.Match ? entry : null });
            if (status == CoverageStatus.Match) matches++;
            if (checks.Count == 1 || checks.Count % 50 == 0) progress?.Report(checks.Count);
        }, () => links++, token);
        token.ThrowIfCancellationRequested();
        var currentVolume = WindowsVolumes.ForFolder(candidate);
        var backupVolume = WindowsVolumes.ForFolder(backup.Folder);
        token.ThrowIfCancellationRequested();
        var relationship = currentVolume is null || backupVolume is null ? BackupVolumeRelationship.Unknown
            : string.Equals(currentVolume, backupVolume, StringComparison.OrdinalIgnoreCase) ? BackupVolumeRelationship.SameVolume
            : BackupVolumeRelationship.DifferentVolumes;
        return new(checks.AsReadOnly(), matches, links) { VolumeRelationship = relationship };
    }

    public static CopyResult RestoreSelection(string source, string snapshot, string destination,
        IReadOnlyList<CoverageFile> selection, CancellationToken token = default, IProgress<int>? progress = null) =>
        RestoreSelectionVerified(source, snapshot, destination, selection, token, progress).Copy;

    public static VerifiedRestore RestoreSelectionVerified(string source, string snapshot, string destination,
        IReadOnlyList<CoverageFile> selection, CancellationToken token = default, IProgress<int>? progress = null)
    {
        token.ThrowIfCancellationRequested();
        if (selection.Count is 0 or > Backups.MaxEntries)
            throw new ArgumentException("Select one or more verified matches.");

        var candidate = SafePaths.Folder(source);
        var backup = Backups.Open(snapshot, token);
        var target = SafePaths.Folder(destination);
        if (SafePaths.Under(candidate, backup.Folder) || SafePaths.Under(backup.Folder, candidate) ||
            SafePaths.Under(candidate, target) || SafePaths.Under(backup.Folder, target))
            throw new ArgumentException("Choose a restore folder outside the source and backup.");

        var data = Path.Combine(backup.Folder, "data");
        var entries = IndexFiles(backup, data);
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var files = new List<BackupFile>(selection.Count);
        foreach (var row in selection)
        {
            token.ThrowIfCancellationRequested();
            if (row is not { Status: CoverageStatus.Match, VerifiedEntry: { } verified })
                throw new ArgumentException("Select only verified matches.");

            var key = SafePaths.RelativePath(data, row.RelativePath);
            if (!seen.Add(key))
                throw new ArgumentException("Select each file once.");
            if (!entries.TryGetValue(key, out var entry) || !Backups.Matches(entry, (verified.Bytes, verified.Sha256)))
                throw new InvalidDataException($"The backup entry for '{row.RelativePath}' changed. Run Check backup again.");

            var current = SafePaths.RelativePath(candidate, row.RelativePath);
            var saved = SafePaths.RelativePath(data, entry.Path);
            var status = Compare(current, saved, entry, token);
            if (status != CoverageStatus.Match)
                throw new InvalidDataException($"'{row.RelativePath}': {new CoverageFile(row.RelativePath, status).Outcome}. Run Check backup again.");
            files.Add(entry);
        }

        var copy = Backups.RestoreFiles(backup.Folder, target, [], files, token, progress);
        return new(copy, new(RestoreReceipt.CurrentVersion, DateTimeOffset.UtcNow, files.AsReadOnly()));
    }

    private static Dictionary<string, BackupFile> IndexFiles(BackupSnapshot backup, string data) =>
        backup.Manifest.Files.ToDictionary(file => SafePaths.RelativePath(data, file.Path),
            StringComparer.OrdinalIgnoreCase);

    private static CoverageStatus Compare(string current, string saved, BackupFile entry, CancellationToken token)
    {
        try
        {
            if (!Backups.Matches(entry, SafePaths.Fingerprint(current, token)))
                return CoverageStatus.DifferentVersion;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            return CoverageStatus.CandidateUnreadable;
        }
        try
        {
            if (!Backups.Matches(entry, SafePaths.Fingerprint(saved, token)))
                return CoverageStatus.BackupUnreadable;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            return CoverageStatus.BackupUnreadable;
        }

        var currentStreams = FileDataStreams.Inspect(current, token);
        var savedStreams = FileDataStreams.Inspect(saved, token);
        if (currentStreams == StreamInspection.Named || savedStreams == StreamInspection.Named)
            return CoverageStatus.NamedStreamsUnverified;
        return currentStreams == StreamInspection.PrimaryOnly && savedStreams == StreamInspection.PrimaryOnly
            ? CoverageStatus.Match : CoverageStatus.StreamInspectionFailed;
    }
}
