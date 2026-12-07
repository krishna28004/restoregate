# RestoreGate for Windows

Use this guide for the desktop application. The Terraform and AWS feature has a [separate guide](cloud-review.md).

## Install or run portably

Download and extract the Windows x64 ZIP from [GitHub Releases](https://github.com/krishna28004/restoregate/releases). Install the [.NET 10 Desktop Runtime for Windows x64](https://dotnet.microsoft.com/download/dotnet/10.0) if needed. Run `RestoreGate.Setup.exe` to install for your Windows account and create a Start Menu shortcut. For portable use, open `app/RestoreGate.Recovery.exe` and keep the other files in its folder.

Setup installs program files under `%LOCALAPPDATA%\RestoreGate\Recovery` in a versioned directory. To remove it, close the app and remove that program folder and the **RestoreGate Recovery** shortcut under the Start Menu Programs folder. Backups live wherever you chose to store them. The preview package is unsigned.

## Recycle Bin

1. Open **Recycle Bin** and click **Scan Recycle Bin**.
2. Filter by filename or original path if needed. Select items, using Ctrl or Shift for multiple selections.
3. Click **Recover selected** and choose an existing destination folder.

RestoreGate copies each selected file or folder into a new `Recovered-…` folder. The Recycle Bin entry remains where it was. The app reads your Windows account’s accessible Recycle Bin entries only. An unreadable entry, missing content, or unsupported metadata is skipped and counted.

## Shift+Delete or emptied Recycle Bin

Install [Windows File Recovery](https://support.microsoft.com/en-us/windows/experience/backup-recovery/windows-file-recovery) separately from the Microsoft Store. Connect a USB or external drive for the results. Select the source and destination in **Deleted from disk**, enter a focused name such as `*.pdf`, and choose a mode. Use Regular for recently deleted NTFS data and Extensive for older files or FAT and exFAT. RestoreGate can open the Microsoft scanner, or you can copy its prepared command into administrator PowerShell if direct launch fails. Confirm the scan in the Microsoft window and check the `Recovery_…` folder on the destination drive.

Minimize writes to the source drive. A scanner cannot recover bytes that the drive no longer has. This workflow supports local drives. Microsoft’s engine controls what can be read and recovered, including filesystem and SSD limitations. RestoreGate supplies the validated inputs and does not implement a second raw-disk scanner.

## Backups

Choose an existing source folder and a separate storage folder, then click **Create backup**. An external drive can also help protect against failure of the source drive. Backups contain normal files and a manifest of checksum values. Use **Restore selected** to copy a saved version and verify its contents as it is written. Each restore goes to a new folder. Completed snapshots appear in the list; `.pending` folders are incomplete copies.

This version makes full manual copies. It skips links and junctions and fails safely on unreadable files. Backups contain ordinary readable files. Use encrypted storage if that is needed. Database or application-consistent backups, incremental snapshots, built-in encryption, and scheduled jobs are beyond this version.

## Verification

The desktop verification includes a real round trip with a disposable Recycle Bin file, timestamped backup and checksum tests, an isolated installer run, and rendering of the four Windows screens. WinFR inputs are tested. A live scan after permanent deletion still requires the Microsoft tool and a disposable destination drive.
