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
        var test = args is ["--verify-install", _];
        try
        {
            if (args.Length > 0 && !test)
                throw new ArgumentException("Run RestoreGate.Setup.exe from the extracted package.");
            var basePath = test ? Path.GetFullPath(args[1]) :
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RestoreGate", "Recovery");
            Directory.CreateDirectory(basePath);
            var installed = Install(basePath);
            if (!test) Shortcut(installed);
            Console.WriteLine("RestoreGate Recovery installed:");
            Console.WriteLine(installed);
            if (!test) Console.WriteLine("Open RestoreGate Recovery from the Start menu.");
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

    private static string Install(string root)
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
        var target = Path.GetFullPath(Path.Combine(root, version.ToString(3)));
        var pending = Path.GetFullPath(Path.Combine(root, "install-pending-" + Guid.NewGuid().ToString("N")));
        if (!SameDirectory(Path.GetDirectoryName(target), root) || !SameDirectory(Path.GetDirectoryName(pending), root))
            throw new IOException("The installer destination is invalid.");
        CheckOrdinary(root);
        if (Directory.Exists(target))
        {
            CheckOrdinary(target);
            foreach (var file in files)
            {
                var existing = Path.Combine(target, Path.GetFileName(file));
                if (!File.Exists(existing) || (File.GetAttributes(existing) & FileAttributes.ReparsePoint) != 0 ||
                    !FileHash(file).SequenceEqual(FileHash(existing)))
                    throw new IOException("An existing install differs from this package. Move that version folder aside before reinstalling.");
            }
            return target;
        }

        Directory.CreateDirectory(pending);
        CheckOrdinary(pending);
        foreach (var file in files)
        {
            File.Copy(file, Path.Combine(pending, Path.GetFileName(file)), overwrite: false);
        }
        Directory.Move(pending, target);
        return target;
    }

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

    private static void Shortcut(string target)
    {
        var programs = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
        if (string.IsNullOrEmpty(programs)) throw new IOException("Windows could not locate the Start Menu.");
        Directory.CreateDirectory(programs);
        var type = Type.GetTypeFromProgID("WScript.Shell");
        if (type is null) throw new IOException("Windows could not create the Start Menu shortcut.");
        dynamic shell = Activator.CreateInstance(type)!;
        dynamic shortcut = shell.CreateShortcut(Path.Combine(programs, ShortcutName));
        shortcut.TargetPath = Path.Combine(target, AppName);
        shortcut.WorkingDirectory = target;
        shortcut.Description = "Find deleted files and restore backups.";
        shortcut.Save();
    }
}