using System.Buffers.Binary;
using System.Diagnostics;

namespace RestoreGate.Core;

public enum ImageFileType { Png, Jpeg }

public sealed record ImageRecoveryResult(string OutputFolder, int Candidates);

public static class ImageRecovery
{
    public const string DownloadUrl = "https://www.cgsecurity.org/wiki/TestDisk_Download";

    public static async Task<ImageRecoveryResult> Recover(string executable, string imagePath, string destination,
        ImageFileType type, CancellationToken token = default)
    {
        token.ThrowIfCancellationRequested();
        var tool = SafePaths.Local(executable);
        if (!Path.GetFileName(tool).Equals("photorec_win.exe", StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("Choose photorec_win.exe from your extracted PhotoRec package.");
        SafePaths.ExistingOrdinary(tool);
        var image = SafePaths.Local(imagePath);
        SafePaths.ExistingOrdinary(image);
        var format = type switch
        {
            ImageFileType.Png => "png",
            ImageFileType.Jpeg => "jpg",
            _ => throw new ArgumentException("Choose a supported file type."),
        };

        using var imageHandle = new FileStream(image, FileMode.Open, FileAccess.Read, FileShare.Read);
        var partition = ReadLayout(imageHandle, Path.GetExtension(image));
        token.ThrowIfCancellationRequested();
        var output = SafePaths.NewOutput(destination, "PhotoRec");
        var launch = new ProcessStartInfo(tool)
        {
            UseShellExecute = true,
            Verb = "runas",
            WorkingDirectory = output.Pending,
        };
        foreach (var argument in new[]
        {
            "/log", "/d", Path.Combine(output.Pending, "files"), "/cmd", image,
            $"{partition},fileopt,everything,disable,{format},enable,wholespace,search",
        })
            launch.ArgumentList.Add(argument);

        Process started;
        try { started = Process.Start(launch) ?? throw new IOException("Windows did not start PhotoRec."); }
        catch (System.ComponentModel.Win32Exception error) when (error.NativeErrorCode == 1223)
        {
            throw new OperationCanceledException("The PhotoRec launch was cancelled.", error);
        }
        catch (System.ComponentModel.Win32Exception error)
        {
            throw new IOException("Windows could not start PhotoRec. Check the extracted PhotoRec package.", error);
        }
        using var process = started;
        await process.WaitForExitAsync().ConfigureAwait(false);
        token.ThrowIfCancellationRequested();
        if (process.ExitCode != 0)
            throw new IOException($"PhotoRec exited with error {process.ExitCode}. Any partial output is in {output.Pending}.");

        var candidates = 0;
        foreach (var folder in Directory.EnumerateDirectories(output.Pending, "files.*", SearchOption.TopDirectoryOnly))
        {
            SafePaths.VisitTree(folder, (path, directory) =>
            {
                if (!directory && new FileInfo(path).Length > 0 &&
                    Path.GetExtension(path).Equals("." + format, StringComparison.OrdinalIgnoreCase))
                    candidates++;
            }, () => { }, token);
        }
        token.ThrowIfCancellationRequested();
        return new(SafePaths.Finish(output), candidates);
    }

    private static string ReadLayout(FileStream stream, string extension)
    {
        if (stream.Length < 512) throw new InvalidDataException("The image is too small to contain an exFAT volume.");
        var dataLength = stream.Length;
        Span<byte> sector = stackalloc byte[512];
        if (extension.Equals(".vhd", StringComparison.OrdinalIgnoreCase))
        {
            stream.Position = stream.Length - sector.Length;
            stream.ReadExactly(sector);
            if (!sector[..8].SequenceEqual("conectix"u8) || BinaryPrimitives.ReadUInt32BigEndian(sector[60..]) != 2 ||
                BinaryPrimitives.ReadUInt64BigEndian(sector[48..]) != (ulong)(stream.Length - sector.Length))
                throw new InvalidDataException("Choose a fixed VHD. Dynamic VHDs and VHDX images need conversion to raw format first.");
            dataLength -= sector.Length;
        }
        else if (!extension.Equals(".dd", StringComparison.OrdinalIgnoreCase) &&
                 !extension.Equals(".img", StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("Choose a raw .img or .dd file, or a fixed .vhd file.");

        stream.Position = 0;
        stream.ReadExactly(sector);
        if (IsExFat(sector) && dataLength >= sector.Length) return "partition_none";
        if (!HasBootMarker(sector)) throw new InvalidDataException("The file does not contain a supported exFAT image.");

        // PhotoRec uses partition number 1 for a simple MBR with one occupied entry.
        if (sector[450] != 7 || sector[462..510].IndexOfAnyExcept((byte)0) >= 0)
            throw new InvalidDataException("Choose an exFAT partition image or a single-partition MBR exFAT disk image.");
        var offset = (long)BinaryPrimitives.ReadUInt32LittleEndian(sector[454..]) * sector.Length;
        var length = (long)BinaryPrimitives.ReadUInt32LittleEndian(sector[458..]) * sector.Length;
        if (offset < sector.Length || length < sector.Length || offset + length > dataLength)
            throw new InvalidDataException("The exFAT partition extends outside the image.");
        stream.Position = offset;
        stream.ReadExactly(sector);
        if (!IsExFat(sector)) throw new InvalidDataException("The image partition is not exFAT.");
        return "partition_i386,1";
    }

    private static bool HasBootMarker(ReadOnlySpan<byte> sector) => sector[510] == 0x55 && sector[511] == 0xAA;

    private static bool IsExFat(ReadOnlySpan<byte> sector) =>
        HasBootMarker(sector) && sector.Slice(3, 8).SequenceEqual("EXFAT   "u8);
}
