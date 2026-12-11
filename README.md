<img src="demo/brand/logo.png" width="76" height="76" alt="RestoreGate logo" align="right">

# RestoreGate

[![CI](https://github.com/krishna28004/restoregate/actions/workflows/ci.yml/badge.svg)](https://github.com/krishna28004/restoregate/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/krishna28004/restoregate)](https://github.com/krishna28004/restoregate/releases)
[![MIT license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

RestoreGate is a Windows app for recovering deleted files and checking whether you can restore an exact copy before you clean up a folder. It compares current files with a saved backup, explains which copies are missing or different, and lets you rehearse a restore in a separate folder.

**[Download the Windows x64 installer ZIP](https://github.com/krishna28004/restoregate/releases/latest)** · [Windows user guide](docs/windows-recovery.md) · [Cloud recovery review](docs/cloud-review.md)

The coverage check, restore test, verification receipts and exFAT image recovery are available in development builds. [Try the backup workflow with disposable files](docs/backup-pilot.md).

| If this happened | Use this screen |
| --- | --- |
| The file is still in the Recycle Bin | **Recycle Bin** shows your deleted items and saves copies of your selection. |
| You emptied the bin or used Shift+Delete | **Deleted from disk** prepares a focused scan with Microsoft Windows File Recovery. Use a second drive as the destination. |
| WinFR fails on an exFAT drive | The 0.7.4 local preview can scan a detached exFAT image through PhotoRec and write candidates to a fresh results folder. |
| You previously backed up the folder | **PC backups** restores the saved version and checks its contents. Use the same screen to make a backup now. |
| You're about to clean up a folder | **Check backup** shows exact saved copies and flags shared storage. **Test restore** verifies selected copies and can save a receipt for a later check. |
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

Run `pwsh -NoProfile -File scripts/check-local.ps1 -Mode Regression` or `-Mode Package` from the repository to check a disposable copy. The regression check runs the Node and Windows fixture tests. The package check exercises the isolated Windows installer lifecycle. Run the elevated [disposable-drive recovery lab](docs/windows-recovery-lab.md) separately.

## Repository layout

| Area | Responsibility |
| --- | --- |
| [desktop/App](desktop/App) | Windows screens, file selection and operation feedback |
| [desktop/Core](desktop/Core) | Backup manifests, coverage checks, verified copies and Windows recovery adapters |
| [desktop/Setup](desktop/Setup) | Versioned per-user installation, repair and uninstall |
| [desktop/Tests](desktop/Tests) | Disposable Windows filesystem tests |
| [src](src) and [demo](demo) | Terraform recovery review and the embedded cloud viewer |
| [scripts](scripts) and [docs](docs) | Build, verification and reproducible validation guides |

[Windows validation](docs/windows-recovery-lab.md) · [Engineering audit](docs/engineering-audit.md) · [Product strategy](docs/recovery-product-strategy.md) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)
