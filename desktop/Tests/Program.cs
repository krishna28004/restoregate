using System.Buffers.Binary;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using Microsoft.VisualBasic.FileIO;
using RestoreGate.Core;

var parent = Path.GetFullPath(Path.GetTempPath());
var fixture = Directory.CreateTempSubdirectory("restoregate-tests-").FullName;
var passed = 0;

void Check(bool condition, string error)
{
    if (!condition) throw new InvalidOperationException(error);
}
void Test(string name, Action run)
{
    run();
    passed++;
    Console.WriteLine("PASS " + name);
}
void Throws<T>(Action run) where T : Exception
{
    try { run(); }
    catch (T) { return; }
    throw new InvalidOperationException($"Expected {typeof(T).Name}.");
}
string Folder(string name) => Directory.CreateDirectory(Path.Combine(fixture, name)).FullName;
byte[] Record(string path, long size, int version = 2)
{
    var original = Encoding.Unicode.GetBytes(path + "\0");
    var bytes = new byte[version == 1 ? 544 : 28 + original.Length];
    BinaryPrimitives.WriteInt64LittleEndian(bytes, version);
    BinaryPrimitives.WriteInt64LittleEndian(bytes.AsSpan(8), size);
    BinaryPrimitives.WriteInt64LittleEndian(bytes.AsSpan(16), DateTime.UtcNow.ToFileTimeUtc());
    if (version == 2) BinaryPrimitives.WriteInt32LittleEndian(bytes.AsSpan(24), original.Length / 2);
    original.CopyTo(bytes, version == 1 ? 24 : 28);
    return bytes;
}

try
{
    Test("Recycle Bin parses old and modern records", () =>
    {
        foreach (var version in new[] { 1, 2 })
        {
            var expected = @"C:\Users\Example\Documents\invoice.pdf";
            Check(RecycleBin.TryRead(Record(expected, 123, version), out var item) &&
                  item!.OriginalPath == expected && item.Bytes == 123, "Expected a readable record.");
        }
    });
    Test("Recycle Bin rejects damaged metadata and invalid names", () =>
    {
        var bytes = Record(@"C:\Example\report.txt", 10);
        BinaryPrimitives.WriteInt32LittleEndian(bytes.AsSpan(24), int.MaxValue);
        Check(!RecycleBin.TryRead(bytes, out _), "Oversized metadata count was accepted.");
        Check(!RecycleBin.TryRead(Record(@"C:\Users\Example\CON.txt", 1), out _), "Reserved target recognized as a file.");
        Check(!RecycleBin.TryRead(Record(@"\\remote\share\file.pdf", 4), out _), "Remote source was accepted.");
    });
    Test("Recycle Bin copies files and folders without consuming the originals", () =>
    {
        var bin = Folder("bin");
        var destination = Folder("recovered");
        File.WriteAllText(Path.Combine(bin, "$Rfile.txt"), "contents");
        File.WriteAllBytes(Path.Combine(bin, "$Ifile.txt"), Record(@"C:\Example\report.txt", 8));
        File.WriteAllBytes(Path.Combine(bin, "$Ibroken.txt"), Record(@"C:\Example\missing.txt", 1));
        var nested = Directory.CreateDirectory(Path.Combine(bin, "$Rfolder")).FullName;
        File.WriteAllText(Path.Combine(nested, "note.txt"), "nested");
        File.WriteAllBytes(Path.Combine(bin, "$Ifolder"), Record(@"C:\Example\Folder", 0));
        File.WriteAllText(Path.Combine(destination, "report.txt"), "keep");
        var result = RecycleBin.ScanFolders([bin]);
        Check(result.Items.Count == 2 && result.Skipped == 1, "Unexpected Recycle Bin records.");
        var copy = RecycleBin.Restore(result.Items.ToArray(), destination);
        Check(copy.Files == 2 && File.Exists(Path.Combine(bin, "$Rfile.txt")), "Recovery lost the source.");
        Check(File.ReadAllText(Path.Combine(destination, "report.txt")) == "keep", "Existing file overwritten.");
        var copied = Directory.EnumerateFiles(copy.OutputFolder, "*", System.IO.SearchOption.AllDirectories)
            .Select(File.ReadAllText).Order().ToArray();
        Check(copied.SequenceEqual(new[] { "contents", "nested" }), "Missing recovered contents.");
    });
    Test("Manual backup restores saved bytes even after the source is deleted", () =>
    {
        var source = Folder("backup-source");
        var target = Folder("backup-storage");
        var output = Folder("restore-target");
        Directory.CreateDirectory(Path.Combine(source, "empty"));
        var payload = Path.Combine(source, "report.txt");
        File.WriteAllText(payload, "old version");
        var snapshot = Backups.Create(source, target);
        File.Delete(payload);
        var result = Backups.Restore(snapshot.Folder, output);
        Check(Backups.List(target).Snapshots.Count == 1, "Backup missing from listing.");
        Check(File.ReadAllText(Path.Combine(result.OutputFolder, "report.txt")) == "old version", "Old file not restored.");
        Check(Directory.Exists(Path.Combine(result.OutputFolder, "empty")), "Empty folder missing.");
    });
    Test("A corrupted backup does not publish a successful restore", () =>
    {
        var source = Folder("bad-source");
        var storage = Folder("bad-storage");
        var destination = Folder("bad-output");
        File.WriteAllText(Path.Combine(source, "file.txt"), "first");
        var snapshot = Backups.Create(source, storage);
        File.WriteAllText(Path.Combine(snapshot.Folder, "data", "file.txt"), "wrong");
        Throws<InvalidDataException>(() => Backups.Restore(snapshot.Folder, destination));
        Check(Directory.EnumerateDirectories(destination).All(path => path.EndsWith(".pending")),
            "A corrupt recovery was published.");
    });
    Test("Pre-cancelled backup, restore and Recycle Bin copy leave destinations empty", () =>
    {
        var source = Folder("cancel-source");
        var storage = Folder("cancel-storage");
        var output = Folder("cancel-output");
        File.WriteAllText(Path.Combine(source, "file.txt"), "delete me");
        var snapshot = Backups.Create(source, storage);
        using var cancellation = new CancellationTokenSource();
        cancellation.Cancel();
        var token = cancellation.Token;
        Throws<OperationCanceledException>(() => Backups.Create(source, storage, token));
        Throws<OperationCanceledException>(() => Backups.Restore(snapshot.Folder, output, token));
        Throws<OperationCanceledException>(() => RecycleBin.Restore(
            [new(@"C:\Example\file.txt", 9, DateTimeOffset.Now, false, source)], output, token));
        Throws<OperationCanceledException>(() => BackupCoverage.Check(source, snapshot.Folder, token));
        Check(Directory.GetFileSystemEntries(storage).Length == 1, "Cancelled backup wrote to storage.");
        Check(Directory.GetFileSystemEntries(output).Length == 0, "Cancelled recovery wrote to its destination.");
    });
    Test("Backup coverage distinguishes matches, same-size edits, missing copies, and unreadable data", () =>
    {
        var source = Folder("coverage-source");
        var storage = Folder("coverage-storage");
        var originals = new[] { "match.txt", "changed.txt", "damaged.txt", "missing.txt", "locked.txt" };
        foreach (var name in originals) File.WriteAllText(Path.Combine(source, name), "original");
        var snapshot = Backups.Create(source, storage);
        var data = Path.Combine(snapshot.Folder, "data");
        File.WriteAllText(Path.Combine(source, "changed.txt"), "modified");
        File.WriteAllText(Path.Combine(source, "new.txt"), "new file");
        File.WriteAllText(Path.Combine(data, "damaged.txt"), "modified");
        File.Delete(Path.Combine(data, "missing.txt"));
        using var locked = File.Open(Path.Combine(source, "locked.txt"), FileMode.Open, FileAccess.Read, FileShare.None);
        var report = BackupCoverage.Check(source, snapshot.Folder);
        var statuses = report.Files.ToDictionary(file => file.RelativePath, file => file.Status);
        Check(report.Files.Count == 6 && report.Matched == 1 && report.SkippedLinks == 0, "Incorrect coverage totals.");
        var drive = new DriveInfo(source);
        if (drive.DriveType is (DriveType.Fixed or DriveType.Removable) && drive.DriveFormat == "NTFS")
            Check(report.VolumeRelationship == BackupVolumeRelationship.SameVolume, "Expected a shared Windows volume.");
        Check(statuses["match.txt"] == CoverageStatus.Match && statuses["changed.txt"] == CoverageStatus.DifferentVersion &&
            statuses["new.txt"] == CoverageStatus.NoCopy && statuses["damaged.txt"] == CoverageStatus.BackupUnreadable &&
            statuses["missing.txt"] == CoverageStatus.BackupUnreadable &&
            statuses["locked.txt"] == CoverageStatus.CandidateUnreadable, "Incorrect per-file coverage.");
        Check(Directory.GetFileSystemEntries(storage).Length == 1 && !File.Exists(Path.Combine(data, "new.txt")),
            "Coverage wrote to backup storage.");
        Throws<ArgumentException>(() => BackupCoverage.Check(data, snapshot.Folder));
    });
    Test("A coverage restore test publishes only selected files with verified bytes", () =>
    {
        var source = Folder("drill-source");
        var storage = Folder("drill-storage");
        var destination = Folder("drill-output");
        var paths = new[] { @"nested\selected.txt", "also-selected.txt", "unselected.txt" };
        Directory.CreateDirectory(Path.Combine(source, "nested"));
        foreach (var relative in paths) File.WriteAllText(Path.Combine(source, relative), relative);
        var snapshot = Backups.Create(source, storage);
        var report = BackupCoverage.Check(source, snapshot.Folder);
        var rows = report.Files.ToDictionary(file => file.RelativePath);
        var selected = paths.Take(2).Select(path => rows[path]).ToArray();
        File.Delete(Path.Combine(snapshot.Folder, "data", paths[2]));
        File.WriteAllText(Path.Combine(destination, "sentinel.txt"), "keep");

        var result = BackupCoverage.RestoreSelection(source, snapshot.Folder, destination, selected);
        Check(result.Files == 2 && Directory.GetFiles(result.OutputFolder, "*", System.IO.SearchOption.AllDirectories).Length == 2 &&
            selected.All(row => File.ReadAllText(Path.Combine(result.OutputFolder, row.RelativePath)) == row.RelativePath),
            "Restore test did not publish exactly the selected bytes.");
        Check(File.ReadAllText(Path.Combine(destination, "sentinel.txt")) == "keep" &&
            paths.All(path => File.ReadAllText(Path.Combine(source, path)) == path), "Restore test changed existing files.");
        var failed = Folder("drill-failed-output");
        var secondSaved = Path.Combine(snapshot.Folder, "data", paths[1]);
        FileStream? locked = null;
        try
        {
            Throws<IOException>(() => BackupCoverage.RestoreSelection(source, snapshot.Folder, failed, selected,
                progress: new CallbackProgress(_ => locked = File.Open(secondSaved,
                    FileMode.Open, FileAccess.Read, FileShare.None))));
        }
        finally { locked?.Dispose(); }
        var pending = Directory.GetDirectories(failed).Single();
        Check(pending.EndsWith(".pending", StringComparison.Ordinal) &&
            File.ReadAllText(Path.Combine(pending, paths[0])) == paths[0] &&
            !File.Exists(Path.Combine(pending, paths[1])), "A failed drill published or wrote an unreadable file.");
    });
    Test("Restore receipts bind selected copies and independently detect changes", () =>
    {
        var source = Folder("receipt-source");
        var storage = Folder("receipt-storage");
        var destination = Folder("receipt-output");
        var paths = new[] { "matching.txt", "changed.txt", "missing.txt", "locked.txt", "unselected.txt" };
        foreach (var path in paths) File.WriteAllText(Path.Combine(source, path), "original");
        var snapshot = Backups.Create(source, storage);
        var selection = BackupCoverage.Check(source, snapshot.Folder).Files
            .Where(row => row.RelativePath != "unselected.txt").ToArray();
        var result = BackupCoverage.RestoreSelectionVerified(source, snapshot.Folder, destination, selection);
        var restored = result.Copy.OutputFolder;
        var receipt = Path.Combine(destination, "verification.json");
        result.Receipt.Save(receipt);
        var json = File.ReadAllText(receipt);
        Check(result.Receipt.Files.Count == 4 && result.Receipt.Files.All(file => !Path.IsPathRooted(file.Path)) &&
            !json.Contains("unselected.txt") && !json.Contains("receipt-source") &&
            !json.Contains("receipt-storage") && !json.Contains("receipt-output"), "Receipt disclosed unrelated data or a host path.");
        Check(RestoreReceipt.Verify(receipt, restored) == new RestoreReceiptCheck(4, 0, 0, 0),
            "Receipt failed against a fresh verified restore.");
        Throws<IOException>(() => result.Receipt.Save(receipt));
        Check(File.ReadAllText(receipt) == json && Directory.GetFiles(destination).Length == 1,
            "A refused save changed the receipt or left staging files.");

        File.WriteAllText(Path.Combine(restored, "changed.txt"), "modified");
        File.Delete(Path.Combine(restored, "missing.txt"));
        using var held = File.Open(Path.Combine(restored, "locked.txt"), FileMode.Open, FileAccess.Read, FileShare.None);
        Check(RestoreReceipt.Verify(receipt, restored) == new RestoreReceiptCheck(1, 1, 1, 1),
            "Receipt verification did not distinguish matching, changed, missing and unreadable copies.");

        var invalid = Path.Combine(destination, "invalid.json");
        var entry = result.Receipt.Files[0];
        foreach (var files in new BackupFile[][]
        {
            [entry with { Path = Path.Combine(source, entry.Path) }],
            [entry, entry with { Path = entry.Path.ToUpperInvariant() }],
        })
        {
            File.WriteAllText(invalid, JsonSerializer.Serialize(result.Receipt with { Files = files }));
            Throws<InvalidDataException>(() => RestoreReceipt.Verify(invalid, restored));
        }
    });
    Test("A coverage restore test rejects stale and invalid selections and keeps interrupted output pending", () =>
    {
        var source = Folder("stale-drill-source");
        var storage = Folder("stale-drill-storage");
        var destination = Folder("stale-drill-output");
        var current = Path.Combine(source, "selected.txt");
        File.WriteAllText(current, "original");
        var snapshot = Backups.Create(source, storage);
        var saved = Path.Combine(snapshot.Folder, "data", "selected.txt");
        var manifestPath = Path.Combine(snapshot.Folder, "restoregate.json");
        var row = BackupCoverage.Check(source, snapshot.Folder).Files.Single();
        Throws<ArgumentException>(() => BackupCoverage.RestoreSelection(source, snapshot.Folder, destination, []));
        Throws<ArgumentException>(() => BackupCoverage.RestoreSelection(source, snapshot.Folder, destination, [row, row]));
        Throws<ArgumentException>(() => BackupCoverage.RestoreSelection(source, snapshot.Folder, source, [row]));
        Throws<ArgumentException>(() => BackupCoverage.RestoreSelection(source, snapshot.Folder, destination,
            [new(row.RelativePath, CoverageStatus.NoCopy)]));

        File.WriteAllText(current, "modified");
        Throws<InvalidDataException>(() => BackupCoverage.RestoreSelection(source, snapshot.Folder, destination, [row]));
        File.Copy(current, saved, overwrite: true);
        var replacementHash = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(File.ReadAllBytes(saved)));
        var replacement = snapshot.Manifest.Files.Single() with { Sha256 = replacementHash };
        File.WriteAllText(manifestPath, JsonSerializer.Serialize(snapshot.Manifest with { Files = [replacement] }));
        Throws<InvalidDataException>(() => BackupCoverage.RestoreSelection(source, snapshot.Folder, destination, [row]));

        File.WriteAllText(manifestPath, JsonSerializer.Serialize(snapshot.Manifest));
        File.WriteAllText(current, "original");
        File.Delete(saved);
        Throws<InvalidDataException>(() => BackupCoverage.RestoreSelection(source, snapshot.Folder, destination, [row]));
        Check(Directory.GetFileSystemEntries(destination).Length == 0, "Invalid drill created output.");

        File.WriteAllText(saved, "original");
        using var cancellation = new CancellationTokenSource();
        Throws<OperationCanceledException>(() => BackupCoverage.RestoreSelection(source, snapshot.Folder, destination,
            [row], cancellation.Token, new CallbackProgress(_ => cancellation.Cancel())));
        Check(Directory.GetDirectories(destination).Single().EndsWith(".pending", StringComparison.Ordinal),
            "Cancelled drill published a completed restore.");
    });
    if (new DriveInfo(fixture).DriveFormat is "NTFS" or "ReFS")
    {
        Test("Backup coverage excludes named data streams from verified matches", () =>
        {
            var source = Folder("streams-source");
            var storage = Folder("streams-storage");
            string[] names = ["clean.txt", "candidate-only.txt", "saved-only.txt", "different-stream.txt"];
            foreach (var name in names) File.WriteAllText(Path.Combine(source, name), "same primary bytes");
            var snapshot = Backups.Create(source, storage);
            var data = Path.Combine(snapshot.Folder, "data");

            const string stream = ":restoregate-test:$DATA";
            File.WriteAllText(Path.Combine(source, "candidate-only.txt") + stream, "");
            File.WriteAllText(Path.Combine(data, "saved-only.txt") + stream, "stored");
            File.WriteAllText(Path.Combine(source, "different-stream.txt") + stream, "current");
            File.WriteAllText(Path.Combine(data, "different-stream.txt") + stream, "stored");

            var report = BackupCoverage.Check(source, snapshot.Folder);
            var statuses = report.Files.ToDictionary(file => file.RelativePath, file => file.Status);
            Check(report.Files.Count == names.Length && report.Matched == 1 &&
                statuses["clean.txt"] == CoverageStatus.Match &&
                names.Skip(1).All(name => statuses[name] == CoverageStatus.NamedStreamsUnverified),
                "A file with named stream data was counted as a verified match.");
        });
    }
    else
    {
        Console.WriteLine("SKIP named stream fixture: the temporary drive is neither NTFS nor ReFS.");
    }
    Test("A backup cancelled during copying never publishes a completed snapshot", () =>
    {
        var source = Folder("interrupt-source");
        var storage = Folder("interrupt-storage");
        File.WriteAllText(Path.Combine(source, "first.txt"), "sample");
        using var cancellation = new CancellationTokenSource();
        Throws<OperationCanceledException>(() => Backups.Create(source, storage, cancellation.Token,
            new CallbackProgress(_ => cancellation.Cancel())));
        Check(Backups.List(storage).Snapshots.Count == 0, "An interrupted backup appeared in the completed list.");
        Check(Directory.GetDirectories(storage).Single().EndsWith(".pending", StringComparison.Ordinal),
            "Interrupted work was not isolated.");
    });
    Test("Backup rejects overlap and traversal from a modified manifest", () =>
    {
        var source = Folder("traversal-source");
        var storage = Folder("traversal-storage");
        var output = Folder("traversal-output");
        var nested = Directory.CreateDirectory(Path.Combine(source, "nested")).FullName;
        Throws<ArgumentException>(() => Backups.Create(source, nested));
        File.WriteAllText(Path.Combine(source, "note.txt"), "ok");
        var snapshot = Backups.Create(source, storage);
        var entry = snapshot.Manifest.Files[0] with { Path = @"..\escaped.txt" };
        File.WriteAllText(Path.Combine(snapshot.Folder, "restoregate.json"),
            JsonSerializer.Serialize(snapshot.Manifest with { Files = [entry] }));
        Throws<InvalidDataException>(() => Backups.Restore(snapshot.Folder, output));
        Check(Backups.List(storage).Unreadable == 1, "Invalid manifest was not reported.");
        Check(!Directory.EnumerateFileSystemEntries(output).Any(), "Unsafe manifest wrote a result.");
    });
    Test("An unpublished backup with a complete manifest cannot be opened, restored, or checked", () =>
    {
        var source = Folder("pending-source");
        var storage = Folder("pending-storage");
        var output = Folder("pending-output");
        File.WriteAllText(Path.Combine(source, "note.txt"), "original");
        var snapshot = Backups.Create(source, storage);
        var pending = snapshot.Folder + ".PeNdInG";
        Directory.Move(snapshot.Folder, pending);
        Check(File.Exists(Path.Combine(pending, "restoregate.json")), "The fixture must contain a complete manifest.");
        Throws<InvalidDataException>(() => Backups.Open(pending + Path.DirectorySeparatorChar));
        Throws<InvalidDataException>(() => Backups.Restore(pending, output));
        Throws<InvalidDataException>(() => BackupCoverage.Check(source, pending));
        var listing = Backups.List(storage);
        Check(listing.Snapshots.Count == 0 && listing.Unreadable == 0, "An unpublished backup was included in the listing.");
        Check(!Directory.EnumerateFileSystemEntries(output).Any(), "An unpublished backup wrote restore output.");
    });
    Test("Backup manifests reject a file used as a parent before creating restore output", () =>
    {
        var source = Folder("parent-conflict-source");
        var storage = Folder("parent-conflict-storage");
        var output = Folder("parent-conflict-output");
        var childDirectory = Directory.CreateDirectory(Path.Combine(source, "nested")).FullName;
        Directory.CreateDirectory(Path.Combine(source, "empty"));
        File.WriteAllText(Path.Combine(childDirectory, "note.txt"), "original");
        var snapshot = Backups.Create(source, storage);
        var manifestPath = Path.Combine(snapshot.Folder, "restoregate.json");
        var originalFile = snapshot.Manifest.Files.Single();
        var parentFile = originalFile with { Path = "NESTED" };
        var distinctChild = originalFile with { Path = "nested/deeper\\note.txt" };
        var similarSibling = originalFile with { Path = "nested-archive.txt" };

        void Reject(BackupManifest manifest)
        {
            File.WriteAllText(manifestPath, JsonSerializer.Serialize(manifest));
            Throws<InvalidDataException>(() => Backups.Open(snapshot.Folder));
            Throws<InvalidDataException>(() => Backups.Restore(snapshot.Folder, output));
            var listing = Backups.List(storage);
            Check(listing.Snapshots.Count == 0 && listing.Unreadable == 1, "A conflicting manifest was listed as readable.");
            Check(!Directory.EnumerateFileSystemEntries(output).Any(), "A conflicting manifest wrote restore output.");
        }

        Reject(snapshot.Manifest with { Directories = [], Files = [parentFile, distinctChild] });
        Reject(snapshot.Manifest with { Directories = [], Files = [distinctChild, parentFile, similarSibling] });
        Reject(snapshot.Manifest with { Directories = ["nested/deeper/empty"], Files = [parentFile] });

        File.WriteAllText(manifestPath,
            JsonSerializer.Serialize(snapshot.Manifest with { Directories = [], Files = [parentFile, similarSibling] }));
        Check(Backups.Open(snapshot.Folder).ItemCount == 2, "A shared filename prefix was treated as a parent directory.");

        var implicitParent = snapshot.Manifest with { Directories = ["empty"] };
        File.WriteAllText(manifestPath, JsonSerializer.Serialize(implicitParent));
        var restored = Backups.Restore(snapshot.Folder, output);
        Check(File.ReadAllText(Path.Combine(restored.OutputFolder, originalFile.Path)) == "original" &&
            Directory.Exists(Path.Combine(restored.OutputFolder, "empty")), "A valid v1 tree did not restore.");
    });
    Test("WinFR command keeps filters separate and rejects unsafe selections", () =>
    {
        var command = PermanentRecovery.Build("c:", "E:", ScanMode.Extensive, @"\Users\O'Brien\*.pdf");
        Check(command.Arguments.SequenceEqual(new[] { "C:", "E:", "/extensive", "/n", @"\Users\O'Brien\*.pdf" }),
            "Incorrect WinFR parameters.");
        Check(command.PowerShellCommand.Contains("O''Brien", StringComparison.Ordinal), "PowerShell quoting is unsafe.");
        Throws<ArgumentException>(() => PermanentRecovery.Build("C:", "c:", ScanMode.Regular, "*.pdf"));
        Throws<ArgumentException>(() => PermanentRecovery.Build("C:", "E:", ScanMode.Regular, ""));
        Throws<ArgumentException>(() => PermanentRecovery.Build("C:", "E:", ScanMode.Regular, @"..\protected"));
        Throws<ArgumentException>(() => PermanentRecovery.Build("C:", "E:", ScanMode.Regular, "a\nfile"));
    });
    Test("The emptied-bin filter targets the current account's recycled payload and chosen extension", () =>
    {
        using var identity = WindowsIdentity.GetCurrent();
        var filter = PermanentRecovery.EmptiedBinFilter("*.pdf");
        Check(filter == $@"\$Recycle.Bin\{identity.User!.Value}\$R*.pdf", "Unexpected Recycle Bin recovery filter.");
        var command = PermanentRecovery.Build("C:", "E:", ScanMode.Regular, filter);
        Check(command.Arguments[^1] == filter && command.PowerShellCommand.EndsWith("'" + filter + "'", StringComparison.Ordinal),
            "The filter changed during command construction.");
        Throws<ArgumentException>(() => PermanentRecovery.EmptiedBinFilter("*.*"));
        Throws<ArgumentException>(() => PermanentRecovery.EmptiedBinFilter("no-extension"));
    });
    Test("Recovered-file verification rejects replacement bytes under a matching name and size", () =>
    {
        var path = Path.Combine(Folder("winfr-output"), "document.txt");
        var original = Encoding.UTF8.GetBytes("original");
        var expected = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(original));
        File.WriteAllBytes(path, original);
        var exact = PermanentRecovery.VerifyFile(path, expected.ToLowerInvariant());
        Check(exact.Matches && exact.Sha256 == expected && exact.Bytes == original.Length,
            "The original file did not verify.");
        File.WriteAllBytes(path, Encoding.UTF8.GetBytes("replaced"));
        var overwritten = PermanentRecovery.VerifyFile(path, expected);
        Check(!overwritten.Matches && overwritten.Name == exact.Name && overwritten.Bytes == exact.Bytes,
            "The overwritten file passed based on its name or size.");
        Throws<ArgumentException>(() => PermanentRecovery.VerifyFile(path, "invalid"));
        Check(PermanentRecovery.DescribeExit(unchecked((int)0xC0000005)).Contains("0xC0000005"),
            "WinFR's native exit code was lost.");
        Check(PermanentRecovery.DescribeExit(0).Contains("Verify the contents"),
            "A normal exit was presented as successful file recovery.");
    });

    Test("Image recovery rejects invalid containers before invoking PhotoRec or creating output", () =>
    {
        var input = Folder("image-recovery-input");
        var output = Folder("image-recovery-output");
        var tool = Path.Combine(input, "photorec_win.exe");
        File.WriteAllText(tool, "This fixture must never be started.");
        var image = Path.Combine(input, "image.vhd");
        File.WriteAllBytes(image, new byte[4096]);
        Throws<InvalidDataException>(() => ImageRecovery.Recover(tool, image, output, ImageFileType.Png).GetAwaiter().GetResult());
        File.WriteAllBytes(Path.Combine(input, "image.img"), new byte[512]);
        Throws<InvalidDataException>(() => ImageRecovery.Recover(tool, Path.Combine(input, "image.img"), output, ImageFileType.Png)
            .GetAwaiter().GetResult());
        using var cancelled = new CancellationTokenSource();
        cancelled.Cancel();
        Throws<OperationCanceledException>(() => ImageRecovery.Recover(tool, image, output, ImageFileType.Png, cancelled.Token)
            .GetAwaiter().GetResult());
        Check(!Directory.EnumerateFileSystemEntries(output).Any(), "A rejected image wrote output.");
    });

    if (args.Contains("--windows-bin", StringComparer.Ordinal))
    {
        Test("Real Windows Recycle Bin restores a disposable file", () =>
        {
            var original = Path.Combine(fixture, "bin-" + Guid.NewGuid().ToString("N") + ".txt");
            var sentinel = Guid.NewGuid().ToString("N");
            File.WriteAllText(original, sentinel);
            FileSystem.DeleteFile(original, UIOption.OnlyErrorDialogs, RecycleOption.SendToRecycleBin);
            var item = RecycleBin.ScanCurrentUser().Items.Single(candidate =>
                candidate.OriginalPath.Equals(original, StringComparison.OrdinalIgnoreCase));
            try
            {
                var result = RecycleBin.Restore([item], Folder("windows-bin-copy"));
                var copy = Directory.EnumerateFiles(result.OutputFolder, "*", System.IO.SearchOption.AllDirectories).Single();
                Check(File.ReadAllText(copy) == sentinel, "Real Recycle Bin copy differs from fixture.");
            }
            finally
            {
                using var current = WindowsIdentity.GetCurrent();
                var path = Path.GetFullPath(item.ContentPath);
                var expectedBin = Path.GetFullPath(Path.Combine(Path.GetPathRoot(original)!, "$Recycle.Bin", current.User!.Value));
                var name = Path.GetFileName(path);
                if (string.Equals(Path.GetDirectoryName(path), expectedBin, StringComparison.OrdinalIgnoreCase) &&
                    name.StartsWith("$R", StringComparison.OrdinalIgnoreCase) && File.ReadAllText(path) == sentinel)
                {
                    File.Delete(path);
                    File.Delete(Path.Combine(expectedBin, "$I" + name[2..]));
                }
            }
        });
    }
    Console.WriteLine($"{passed} recovery tests passed.");
}
finally
{
    var exact = Path.GetFullPath(fixture);
    if (string.Equals(Path.TrimEndingDirectorySeparator(parent), Path.GetDirectoryName(exact), StringComparison.OrdinalIgnoreCase)
        && Path.GetFileName(exact).StartsWith("restoregate-tests-", StringComparison.Ordinal))
        Directory.Delete(exact, recursive: true);
}

sealed class CallbackProgress(Action<int> report) : IProgress<int>
{
    public void Report(int value) => report(value);
}
