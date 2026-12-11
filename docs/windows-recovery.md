# RestoreGate for Windows

Use this guide for the desktop application. The Terraform and AWS feature has a [separate guide](cloud-review.md).

## Install or run portably

Download and extract the Windows x64 ZIP from [GitHub Releases](https://github.com/krishna28004/restoregate/releases). Install the [.NET 10 Desktop Runtime for Windows x64](https://dotnet.microsoft.com/download/dotnet/10.0) if needed. Run `RestoreGate.Setup.exe` to install for your Windows account and create a Start Menu shortcut. For portable use, open `app/RestoreGate.Recovery.exe` and keep the other files in its folder.

Setup installs program files under `%LOCALAPPDATA%\RestoreGate\Recovery` in a versioned directory. To uninstall, close the app, run the same version's extracted `RestoreGate.Setup.exe`, and enter `U`. The command line option is `--uninstall`. Setup removes verified package files and the shortcut if it targets that version. It refuses to remove a folder containing extra or modified files. Backups live wherever you chose to store them. The preview package is unsigned.

In the local 0.7.4 preview, rerun the same package and choose install to repair an interrupted uninstall. Setup verifies the remaining program files, fills in missing files, and restores the shortcut. Extra or modified files cause setup to stop so you can inspect the version folder first.

## Recycle Bin

1. Open **Recycle Bin** and click **Scan Recycle Bin**.
2. Filter by filename or original path if needed. Select items, using Ctrl or Shift for multiple selections.
3. Click **Recover selected** and choose an existing destination folder.

RestoreGate copies each selected file or folder into a new `Recovered-…` folder. The Recycle Bin entry remains where it was. The app reads your Windows account’s accessible Recycle Bin entries only. An unreadable entry, missing content, or unsupported metadata is skipped and counted.

## Shift+Delete or emptied Recycle Bin

Install [Windows File Recovery](https://support.microsoft.com/en-us/windows/experience/backup-recovery/windows-file-recovery) separately from the Microsoft Store. Connect a USB or external drive for the results. Select the source and destination in **Deleted from disk**, enter a focused name such as `*.pdf`, and choose a mode. Use Regular for recently deleted NTFS data and Extensive for older files or FAT and exFAT. In the 0.7.2 preview, select **Search the emptied Recycle Bin by file type** to look for your account's recycled files. Windows may have renamed them to names starting with `$R`. RestoreGate can open the Microsoft scanner, or you can copy its prepared command into administrator PowerShell if direct launch fails. Confirm the scan in the Microsoft window and check the `Recovery_…` folder on the destination drive.

Minimize writes to the source drive. Microsoft’s engine controls what can be recovered, including filesystem and SSD limitations. Open recovered files to verify their contents before relying on them. WinFR can report a filename even when the output is empty. This workflow supports local drives.

In the local 0.7.3 preview, enter an original SHA-256 and select **Check recovered file** to compare the recovered bytes. A matching filename and size can hide overwritten contents. If WinFR exits with an error on exFAT, RestoreGate also offers the PhotoRec guide. PhotoRec is separate and was verified on one deleted PNG in the [disposable-drive lab](windows-recovery-lab.md).

### Recover from an exFAT disk image

In the local 0.7.4 preview, open **Deleted from disk** and expand **Recover from an exFAT disk image**. Choose PNG or JPEG and click **Scan exFAT image**, then select the image, the official `photorec_win.exe`, and a folder for the results. Windows asks for permission to start PhotoRec. RestoreGate opens the source image read-only and puts results in a fresh folder. [PhotoRec download and documentation](https://www.cgsecurity.org/wiki/TestDisk_Download)

Use a detached raw `.img` or `.dd` file, or a fixed `.vhd`. The image must contain an exFAT partition or a disk with one exFAT partition in a standard MBR. Create the image in a separate imaging tool and save it away from the original device. PhotoRec can assign new filenames and recover files that already exist in the image. If you know the original hash, use **Check recovered file** to confirm the contents.

## Backups

To create a backup, choose an existing current folder and a separate backup location, then click **Create backup**. An external drive can also help protect against failure of the source drive. Backups contain ordinary files and a manifest of checksum values. Completed snapshots appear in the list. Folders ending in `.pending` contain incomplete copies.

To restore files when the original folder is missing, start with **Choose backup location**. Select the saved version you want and choose **Restore whole backup**. Pick a destination outside that backup. RestoreGate verifies the copies and puts them in a new `Restored-…` folder. Choose **Open result folder** to view them.

## Check a backup before cleanup

In builds from the current source, open **PC backups**. Choose the folder you work in and the location where your backups are kept. RestoreGate selects the backup automatically when there is exactly one. If there are several, choose the one you want in the list. Click **Check backup**. Each row compares a regular file at the same relative path with the selected backup. A **Verified match** confirms that both files matched the manifest for primary data and neither file had a detected named data stream at the time of the check. A file is marked **Unverified** if either copy has a named data stream or Windows cannot complete the stream check. The backup and restore workflows copy primary file data. Review unverified files, new files, edits, unreadable entries and skipped links before making any changes.

Use **Saved backup folder** to distinguish versions that have the same original name or creation time. The results show both the current folder and the checked backup folder. Hover over a clipped label to see its full path.

**Check backup** reads the current files and saved copies. It also reports if both folders are on the same Windows volume. Different volumes can still share physical storage. If Windows cannot identify both volumes, the app shows that the relationship is unknown.

To verify that you can restore a copy, choose **Test restore**. The app starts with one verified match selected if available. You can select other verified matches to test those files together. Pick a destination outside the current folder and the backup. RestoreGate rechecks the selected files and rereads the copies before publishing the restored folder. Use **Open result folder** to inspect the test copies or **Back to backups** to restore a whole backup. Verification covers the selected files at test time.

After a successful test, **Save verification receipt** records the selected relative filenames, byte counts, SHA-256 hashes and verification time in a new local JSON file. You can save it outside the restored folder. To check the copies later, open **PC backups**, choose **Check restore receipt**, and select the saved JSON and the folder containing the restored copies. The app counts matching, changed, missing and unreadable copies. The receipt covers primary file data and is unsigned. Store it somewhere you trust and treat its filenames as private.

If the backup location contains unreadable backups, RestoreGate shows a warning beside any usable entries. If the location itself cannot be opened, the prior list clears. Make the location available and choose **Refresh list**, or choose a different backup location.

If the test finds that a file changed or backup data is invalid, RestoreGate clears the previous results. Choose **Check backup** again to see the current file status. An invalid destination leaves the checked results and file selection available so you can try a different folder.

This version makes full manual copies. It skips links and junctions and fails safely on unreadable files. Backups contain ordinary readable files. Use encrypted storage if that is needed. Database or application-consistent backups, incremental snapshots, built-in encryption, and scheduled jobs are beyond this version.

## Verification

The desktop verification includes a real round trip with a disposable Recycle Bin file, timestamped backup and checksum tests, an isolated installer lifecycle, and five rendered views.

The [local recovery lab](windows-recovery-lab.md) tests permanent deletion and a volume-specific Recycle Bin empty on new virtual disks. It compares recovered bytes against the original SHA-256 hashes.
