using System.Diagnostics;
using System.Security.Principal;

namespace RestoreGate.Core;

public enum ScanMode { Regular, Extensive }

public sealed record RecoveryCommand
{
    public string Source { get; }
    public string Destination { get; }
    public ScanMode Mode { get; }
    public string Filter { get; }
    internal RecoveryCommand(string source, string destination, ScanMode mode, string filter) =>
        (Source, Destination, Mode, Filter) = (source, destination, mode, filter);
    public IReadOnlyList<string> Arguments => [Source, Destination, Mode == ScanMode.Regular ? "/regular" : "/extensive", "/n", Filter];
    public string PowerShellCommand => "& winfr.exe " + string.Join(' ', Arguments.Select(arg => "'" + arg.Replace("'", "''") + "'"));
}

public sealed record LocalDrive(string Letter, string Format, string Label)
{
    public string DisplayName => string.IsNullOrWhiteSpace(Label)
        ? $"{Letter}  ·  {Format}" : $"{Letter}  ·  {Label}  ·  {Format}";
}

public sealed record RecoveredFileCheck(string Name, long Bytes, string Sha256, bool Matches);

public static class PermanentRecovery
{
    public const string HelpUrl = "https://support.microsoft.com/en-us/windows/experience/backup-recovery/windows-file-recovery";

    private static string Alias => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "Microsoft", "WindowsApps", "winfr.exe");
    public static bool IsInstalled => File.Exists(Alias);

    public static IReadOnlyList<LocalDrive> Drives()
    {
        List<LocalDrive> results = [];
        foreach (var drive in DriveInfo.GetDrives())
        {
            if (drive.DriveType is not (DriveType.Fixed or DriveType.Removable)) continue;
            try
            {
                if (drive.IsReady && drive.Name.Length == 3)
                    results.Add(new(DriveLetter(drive.Name[..2]), drive.DriveFormat, drive.VolumeLabel));
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
        return results;
    }

    private static string DriveLetter(string drive)
    {
        if (drive.Length != 2 || drive[1] != ':' || !char.IsAsciiLetter(drive[0]))
            throw new ArgumentException("Select a local drive letter.");
        return drive.ToUpperInvariant();
    }

    public static RecoveryCommand Build(string source, string destination, ScanMode mode, string filter)
    {
        var from = DriveLetter(source);
        var to = DriveLetter(destination);
        if (from == to) throw new ArgumentException("Use a different drive for recovered files.");
        if (!Enum.IsDefined(mode)) throw new ArgumentException("Select a supported scan mode.");
        var expression = filter.Trim().Replace('/', '\\');
        if (expression.Length is 0 or > 240 || expression.StartsWith('-') || expression.StartsWith(@"\\") ||
            expression.Any(c => char.IsControl(c) || c is '"' or '<' or '>' or '|' or ':') ||
            expression.Split('\\').Any(part => part is "." or "..") ||
            !expression.Any(c => char.IsLetterOrDigit(c)))
            throw new ArgumentException("Enter a specific filename, extension such as *.pdf, or drive-relative folder.");
        return new(from, to, mode, expression);
    }

    public static string EmptiedBinFilter(string fileType)
    {
        var extension = Path.GetExtension(fileType.Trim());
        if (extension.Length is < 2 or > 17 || !extension[1..].All(char.IsAsciiLetterOrDigit))
            throw new ArgumentException("Enter a file type such as *.pdf for an emptied Recycle Bin scan.");
        using var identity = WindowsIdentity.GetCurrent();
        var sid = identity.User?.Value ?? throw new InvalidOperationException("Windows account details are unavailable.");
        return $@"\$Recycle.Bin\{sid}\$R*{extension}";
    }

    public static void CheckDrives(RecoveryCommand command)
    {
        var drives = Drives();
        var source = drives.SingleOrDefault(drive => drive.Letter == command.Source);
        if (source is null || !drives.Any(drive => drive.Letter == command.Destination))
            throw new InvalidOperationException("Both selected local drives must be connected.");
        if (command.Mode == ScanMode.Regular && !source.Format.Equals("NTFS", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Use Extensive mode for a source drive that is not NTFS.");
        var fromVolume = WindowsVolumes.ForMountPoint(command.Source + @"\");
        var toVolume = WindowsVolumes.ForMountPoint(command.Destination + @"\");
        if (fromVolume is null || toVolume is null)
            throw new InvalidOperationException("Windows could not confirm both storage volumes. Select a different destination drive.");
        if (string.Equals(fromVolume, toVolume, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Both letters point to the same volume. Use another drive.");
    }

    public static Process Start(RecoveryCommand command)
    {
        CheckDrives(command);
        if (!IsInstalled) throw new InvalidOperationException("Install Windows File Recovery from the Microsoft Store first.");
        var launch = new ProcessStartInfo(Alias)
        {
            UseShellExecute = true,
            Verb = "runas",
            WorkingDirectory = command.Destination + @"\",
        };
        foreach (var argument in command.Arguments) launch.ArgumentList.Add(argument);
        return Process.Start(launch) ?? throw new InvalidOperationException("Windows did not return a recovery process.");
    }

    public static RecoveredFileCheck VerifyFile(string path, string expectedSha256, CancellationToken token = default)
    {
        var expected = expectedSha256.Trim();
        if (expected.Length != 64 || !expected.All(char.IsAsciiHexDigit))
            throw new ArgumentException("Enter the original file's 64-character SHA-256 hash.");
        var local = SafePaths.Local(path);
        var (bytes, hash) = SafePaths.Fingerprint(local, token);
        return new(Path.GetFileName(local), bytes, hash, hash.Equals(expected, StringComparison.OrdinalIgnoreCase));
    }

    public static string DescribeExit(int exitCode)
    {
        var code = unchecked((uint)exitCode);
        return code switch
        {
            0 => "Windows File Recovery exited. Verify the contents of any recovered files.",
            0xC0000005 or 0xC0000094 => $"Windows File Recovery crashed (0x{code:X8}). Check its output before retrying.",
            _ => $"Windows File Recovery exited with error 0x{code:X8}. Check its output before retrying.",
        };
    }
}
