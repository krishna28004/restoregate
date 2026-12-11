using System.Runtime.InteropServices;

namespace RestoreGate.Core;

internal enum StreamInspection { PrimaryOnly, Named, Unknown }

internal static class FileDataStreams
{
    private const int ErrorHandleEof = 38;
    private const int ErrorInvalidParameter = 87;

    public static StreamInspection Inspect(string path, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        // SafePaths callers supply a normalized absolute drive path. Use extended syntax for long paths.
        var handle = FindFirstStream(@"\\?\" + path, 0, out var first, 0);
        if (handle == -1)
        {
            // FindFirstStreamW documents this result for filesystems without stream support.
            return Marshal.GetLastPInvokeError() == ErrorInvalidParameter
                ? StreamInspection.PrimaryOnly : StreamInspection.Unknown;
        }

        try
        {
            if (first.Name != "::$DATA")
                return StreamInspection.Unknown;
            if (FindNextStream(handle, out _))
                return StreamInspection.Named;
            return Marshal.GetLastPInvokeError() == ErrorHandleEof
                ? StreamInspection.PrimaryOnly : StreamInspection.Unknown;
        }
        finally
        {
            FindClose(handle);
        }
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct FindStreamData
    {
        public long Size;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 296)]
        public string Name;
    }

    [DllImport("kernel32.dll", EntryPoint = "FindFirstStreamW", CharSet = CharSet.Unicode,
        ExactSpelling = true, SetLastError = true)]
    private static extern nint FindFirstStream(string path, int infoLevel, out FindStreamData data, int flags);

    [DllImport("kernel32.dll", EntryPoint = "FindNextStreamW", ExactSpelling = true, SetLastError = true)]
    private static extern bool FindNextStream(nint handle, out FindStreamData data);

    [DllImport("kernel32.dll", ExactSpelling = true)]
    private static extern bool FindClose(nint handle);
}
