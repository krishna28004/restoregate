<img src="demo/brand/logo.png" width="76" height="76" alt="RestoreGate logo" align="right">

# RestoreGate

[![CI](https://github.com/krishna28004/restoregate/actions/workflows/ci.yml/badge.svg)](https://github.com/krishna28004/restoregate/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/krishna28004/restoregate)](https://github.com/krishna28004/restoregate/releases)
[![MIT license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

RestoreGate is a Windows app for finding deleted files, restoring folder backups, and trying disk recovery when a file is gone from the Recycle Bin.

**[Download the Windows x64 installer ZIP](https://github.com/krishna28004/restoregate/releases/latest)** · [Windows user guide](docs/windows-recovery.md) · [Cloud recovery review](docs/cloud-review.md)

| If this happened | Use this screen |
| --- | --- |
| The file is still in the Recycle Bin | **Recycle Bin** shows your deleted items and saves copies of your selection. |
| You emptied the bin or used Shift+Delete | **Deleted from disk** prepares a focused scan with Microsoft Windows File Recovery. Use a second drive as the destination. |
| You previously backed up the folder | **PC backups** restores the saved version and checks its contents. Use the same screen to make a backup now. |
| A cloud deployment could break an AWS database’s recovery path | **Cloud review** opens the existing Terraform report viewer and rehearsal. |

![RestoreGate Windows Recycle Bin view with sample files](docs/windows-preview.png)

## Install

1. Install the [x64 .NET 10 Desktop Runtime](https://dotnet.microsoft.com/download/dotnet/10.0) if it is missing.
2. Extract the release ZIP and run `RestoreGate.Setup.exe`. It installs for your Windows user and adds a Start Menu shortcut. The extracted `app` folder can also run portably.
3. For **Deleted from disk**, install [Microsoft Windows File Recovery](https://support.microsoft.com/en-us/windows/experience/backup-recovery/windows-file-recovery) and connect a separate destination drive. Windows will show its own confirmation and results.

**When a file is already missing, minimize writes to its source drive.** Installing a tool or saving recovered files on that same drive can overwrite data you want back. Permanent recovery depends on what remains on the drive. [Microsoft recovery guidance](https://support.microsoft.com/en-us/windows/experience/backup-recovery/windows-file-recovery)

## Build and test

The desktop app uses WPF and .NET 10. Node.js 22+ builds the embedded cloud viewer. On Windows, with both SDKs installed:

```powershell
dotnet run --project desktop/Tests/RestoreGate.Tests.csproj
pwsh -NoProfile -File scripts/build-windows.ps1 -Verify
```

The installer ZIP is written to `dist/windows`. Use `npm test` for the cloud suite or `npm run demo` to run the cloud viewer on localhost.

[Reviewed Windows plan](docs/windows-pivot.md) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)
