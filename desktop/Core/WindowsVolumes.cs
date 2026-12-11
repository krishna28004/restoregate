using System.Runtime.InteropServices;
using System.Text;

namespace RestoreGate.Core;

internal static class WindowsVolumes
{
    public static string? ForMountPoint(string root)
    {
        var volume = new StringBuilder(128);
        return GetVolumeNameForVolumeMountPoint(root, volume, (uint)volume.Capacity)
            ? volume.ToString() : null;
    }

    public static string? ForFolder(string folder)
    {
        var root = new StringBuilder(Math.Max(260, folder.Length + 2));
        return GetVolumePathName(folder, root, (uint)root.Capacity) ? ForMountPoint(root.ToString()) : null;
    }

    [DllImport("kernel32.dll", EntryPoint = "GetVolumePathNameW", CharSet = CharSet.Unicode, ExactSpelling = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetVolumePathName(string path, StringBuilder root, uint capacity);

    [DllImport("kernel32.dll", EntryPoint = "GetVolumeNameForVolumeMountPointW", CharSet = CharSet.Unicode, ExactSpelling = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetVolumeNameForVolumeMountPoint(string root, StringBuilder volume, uint capacity);
}
