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