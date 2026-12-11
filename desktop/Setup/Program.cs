using Microsoft.Win32.SafeHandles;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;

namespace RestoreGate.Setup;

internal static class Program
{
    private const string AppName = "RestoreGate.Recovery.exe";
    private const string ShortcutName = "RestoreGate Recovery.lnk";

    [STAThread]
    private static int Main(string[] args)
    {
        var test = args is ["--verify-install" or "--verify-uninstall", _];
        var uninstall = args is ["--uninstall"] or ["--verify-uninstall", _];
        try
        {
            if (args.Length > 0 && !test && !uninstall)
                throw new ArgumentException("Run RestoreGate.Setup.exe from the extracted package. Pass --uninstall to remove this version.");
            var testRoot = test ? Path.GetFullPath(args[1]) : null;
            var basePath = testRoot is not null ? Path.Combine(testRoot, "Recovery") :
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RestoreGate", "Recovery");
            var programs = testRoot is not null ? Path.Combine(testRoot, "Programs") :
                Environment.GetFolderPath(Environment.SpecialFolder.Programs);
            if (string.IsNullOrEmpty(programs)) throw new IOException("Windows could not locate the Start Menu.");
            if (uninstall || !test && !Console.IsInputRedirected && ChooseUninstall())
            {
                Uninstall(basePath, programs);
                Console.WriteLine("This version of RestoreGate Recovery has been removed.");
                return 0;
            }
            CheckShortcutOwnership(programs, basePath);
            Directory.CreateDirectory(basePath);
            var installed = Install(basePath);
            Shortcut(programs, basePath, installed);
            Console.WriteLine("RestoreGate Recovery installed:");
            Console.WriteLine(installed);
            if (!test) Console.WriteLine("Open RestoreGate Recovery from the Start menu.");
            return 0;
        }
        catch (OperationCanceledException)
        {
            Console.WriteLine("Setup cancelled.");
            return 0;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or ArgumentException or COMException)
        {
            Console.Error.WriteLine("Setup could not finish: " + error.Message);
            return 1;
        }
        finally
        {
            if (!test && !Console.IsInputRedirected)
            {
                Console.WriteLine("Press Enter to close setup.");
                Console.ReadLine();
            }
        }
    }

    private static bool ChooseUninstall()
    {
        Console.WriteLine("Press Enter to install, U to uninstall this version, or Q to quit.");
        return Console.ReadLine()?.Trim().ToUpperInvariant() switch
        {
            "" => false,
            "U" => true,
            _ => throw new OperationCanceledException("Setup cancelled."),
        };
    }

    private static (string[] Files, string Version) Package()
    {
        var source = Path.Combine(AppContext.BaseDirectory, "app");
        var executable = Path.Combine(source, AppName);
        CheckOrdinary(source);
        var files = Directory.GetFiles(source, "*", SearchOption.TopDirectoryOnly)
            .Where(file => !Path.GetExtension(file).Equals(".pdb", StringComparison.OrdinalIgnoreCase)).ToArray();
        foreach (var file in files) CheckOrdinary(file);
        if (!File.Exists(executable) || !File.Exists(Path.Combine(source, "CloudReview.html")))
            throw new IOException("Extract the full ZIP before running setup.");
        if (!Version.TryParse(FileVersionInfo.GetVersionInfo(executable).FileVersion, out var version) || version is null)
            throw new IOException("The recovery app version could not be identified.");
        return (files, version.ToString(3));
    }

    private static string VersionFolder(string root, string version)
    {
        var target = Path.GetFullPath(Path.Combine(root, version));
        if (!SameDirectory(Path.GetDirectoryName(target), root))
            throw new IOException("The installer destination is invalid.");
        return target;
    }

    private static string Install(string root)
    {
        var (files, version) = Package();
        var target = VersionFolder(root, version);
        CheckOrdinary(root);
        var repairing = Directory.Exists(target);
        var missing = repairing ? MissingPackageFiles(target, files) : files;
        if (missing.Length == 0) return target;

        var pending = Path.GetFullPath(Path.Combine(root, "install-pending-" + Guid.NewGuid().ToString("N")));
        if (!SameDirectory(Path.GetDirectoryName(pending), root))
            throw new IOException("The installer destination is invalid.");
        Directory.CreateDirectory(pending);
        CheckOrdinary(pending);
        try
        {
            foreach (var file in missing)
                File.Copy(file, Path.Combine(pending, Path.GetFileName(file)), overwrite: false);

            if (!repairing)
                Directory.Move(pending, target);
            else
            {
                CheckOrdinary(target);
                // Each move leaves a verified subset that a later repair can resume.
                foreach (var file in missing)
                {
                    var name = Path.GetFileName(file);
                    File.Move(Path.Combine(pending, name), Path.Combine(target, name), overwrite: false);
                }
                if (MissingPackageFiles(target, files).Length != 0)
                    throw new IOException("The installed files changed during repair. Close other setup instances and try again.");
            }
        }
        finally
        {
            if (Directory.Exists(pending))
            {
                try
                {
                    CheckOrdinary(pending);
                    foreach (var file in missing) File.Delete(Path.Combine(pending, Path.GetFileName(file)));
                    Directory.Delete(pending);
                }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException)
                {
                    Console.Error.WriteLine("Setup could not clean its staging folder: " + error.Message);
                }
            }
        }
        return target;
    }

    private static string[] MissingPackageFiles(string target, string[] files)
    {
        CheckOrdinary(target);
        var missing = files.ToDictionary(file => Path.GetFileName(file), StringComparer.OrdinalIgnoreCase);
        foreach (var path in Directory.EnumerateFileSystemEntries(target))
        {
            var attributes = File.GetAttributes(path);
            if ((attributes & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != 0 ||
                !missing.Remove(Path.GetFileName(path), out var original) ||
                !FileHash(original).SequenceEqual(FileHash(path)))
                throw new IOException("An existing install contains extra or changed files. Move that version folder aside before reinstalling.");
        }
        return missing.Values.ToArray();
    }

    private static void Uninstall(string root, string programs)
    {
        var (files, version) = Package();
        var target = VersionFolder(root, version);
        if (Directory.Exists(target))
        {
            CheckOrdinary(target);
            var expected = files.ToDictionary(file => Path.GetFileName(file), StringComparer.OrdinalIgnoreCase);
            var installed = Directory.GetFileSystemEntries(target);
            var opened = new List<(string Path, SafeFileHandle Handle)>();
            try
            {
                foreach (var path in installed)
                {
                    CheckOrdinary(path);
                    if (!expected.TryGetValue(Path.GetFileName(path), out var original) ||
                        (File.GetAttributes(path) & FileAttributes.Directory) != 0)
                        throw new IOException("This installation contains extra or changed files. Move those files out before uninstalling.");

                    var handle = OpenForRemoval(path);
                    opened.Add((path, handle));
                    if ((File.GetAttributes(handle) & FileAttributes.ReparsePoint) != 0)
                        throw new IOException("The installer needs files without symbolic links.");
                    using var stream = new FileStream(new SafeFileHandle(handle.DangerousGetHandle(), ownsHandle: false), FileAccess.Read);
                    if (!FileHash(original).SequenceEqual(SHA256.HashData(stream)))
                        throw new IOException("This installation contains extra or changed files. Move those files out before uninstalling.");
                }

                MarkForRemoval(opened);
            }
            finally
            {
                foreach (var (_, handle) in opened) handle.Dispose();
            }
            Directory.Delete(target);
        }
        RemoveShortcut(programs, target);
    }

    private static SafeFileHandle OpenForRemoval(string path)
    {
        const uint genericRead = 0x80000000;
        const uint deleteAccess = 0x00010000;
        const uint openExisting = 3;
        const uint openReparsePoint = 0x00200000;

        // A sharing violation must happen before any file is marked for deletion.
        var handle = CreateFileW(path, genericRead | deleteAccess, FileShare.None, IntPtr.Zero,
            openExisting, openReparsePoint, IntPtr.Zero);
        if (!handle.IsInvalid) return handle;
        var error = new Win32Exception(Marshal.GetLastWin32Error());
        handle.Dispose();
        throw new IOException($"Could not open {Path.GetFileName(path)} for uninstall. Close applications using it and retry. {error.Message}", error);
    }

    private static void MarkForRemoval(List<(string Path, SafeFileHandle Handle)> files)
    {
        const int fileDispositionInfo = 4;
        var marked = 0;
        for (; marked < files.Count; marked++)
        {
            var (path, handle) = files[marked];
            if (SetFileInformationByHandle(handle, fileDispositionInfo, 1, sizeof(byte))) continue;

            var error = new Win32Exception(Marshal.GetLastWin32Error());
            var rollbackFailures = new List<string>();
            for (var i = marked - 1; i >= 0; i--)
            {
                var previous = files[i];
                if (!SetFileInformationByHandle(previous.Handle, fileDispositionInfo, 0, sizeof(byte)))
                    rollbackFailures.Add(Path.GetFileName(previous.Path));
            }
            var rollback = rollbackFailures.Count == 0 ? "" :
                $" Could not clear pending deletion for {string.Join(", ", rollbackFailures)}.";
            throw new IOException($"Could not mark {Path.GetFileName(path)} for removal. {error.Message}{rollback}", error);
        }
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern SafeFileHandle CreateFileW(string path, uint access, FileShare share, IntPtr securityAttributes,
        uint creationDisposition, uint flags, IntPtr template);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetFileInformationByHandle(SafeFileHandle handle, int informationClass,
        in byte information, uint size);

    private static byte[] FileHash(string path)
    {
        using var stream = File.OpenRead(path);
        return SHA256.HashData(stream);
    }

    private static bool SameDirectory(string? left, string right) =>
        string.Equals(left, Path.TrimEndingDirectorySeparator(right), StringComparison.OrdinalIgnoreCase);

    private static void CheckOrdinary(string path)
    {
        for (string? current = path; current is not null; current = Path.GetDirectoryName(current))
            if ((File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0)
                throw new IOException("The installer needs a folder without symbolic links or junctions.");
    }

    private static dynamic ShortcutObject(string path)
    {
        var type = Type.GetTypeFromProgID("WScript.Shell");
        if (type is null) throw new IOException("Windows could not create the Start Menu shortcut.");
        dynamic shell = Activator.CreateInstance(type)!;
        return shell.CreateShortcut(path);
    }

    private static void CheckShortcutOwnership(string programs, string root)
    {
        if (!Directory.Exists(programs)) return;
        CheckOrdinary(programs);
        var path = Path.Combine(programs, ShortcutName);
        if (!Path.Exists(path)) return;
        CheckOrdinary(path);
        if (File.Exists(path))
        {
            string actual = ShortcutObject(path).TargetPath;
            var versionFolder = Path.GetDirectoryName(actual);
            if (versionFolder is not null && Version.TryParse(Path.GetFileName(versionFolder), out var version) &&
                version.Build >= 0 &&
                string.Equals(actual, Path.Combine(root, version.ToString(3), AppName), StringComparison.OrdinalIgnoreCase))
                return;
        }
        throw new IOException("The Start Menu shortcut belongs to another program or cannot be identified. Move it before installing.");
    }

    private static void Shortcut(string programs, string root, string target)
    {
        Directory.CreateDirectory(programs);
        var path = Path.Combine(programs, ShortcutName);
        CheckShortcutOwnership(programs, root);
        dynamic shortcut = ShortcutObject(path);
        shortcut.TargetPath = Path.Combine(target, AppName);
        shortcut.WorkingDirectory = target;
        shortcut.Description = "Find deleted files and restore backups.";
        shortcut.Save();
    }

    private static void RemoveShortcut(string programs, string target)
    {
        var path = Path.Combine(programs, ShortcutName);
        if (!File.Exists(path)) return;
        CheckOrdinary(path);
        string actual = ShortcutObject(path).TargetPath;
        if (string.Equals(actual, Path.Combine(target, AppName), StringComparison.OrdinalIgnoreCase))
            File.Delete(path);
    }
}
