# Windows recovery pivot

## Initial plan

Make RestoreGate an installable Windows application that finds deleted files, restores them to a chosen folder, and keeps backups for future accidents. Preserve the existing Terraform and AWS recovery review as the **Cloud recovery review** feature.

## Plan review

A single recovery promise hides three different operations. Files still in the Recycle Bin have accessible contents and can be copied. Files deleted with Shift+Delete or removed from the bin may only be recoverable while the storage still holds their data. Backups only protect files the user captured before losing them.

Writing recovered data to the disk being scanned can reduce recovery chances. A permanent recovery workflow needs an explicit source, a different destination, and a narrowly scoped search. SSD behavior, overwritten contents, filesystem support, and administrative access limit what any scanner can return. [Microsoft Windows File Recovery](https://support.microsoft.com/en-us/windows/experience/backup-recovery/windows-file-recovery)

A custom raw disk scanner would require broad filesystem and hardware validation before distribution. The first version will use Microsoft's installed WinFR engine for that operation and keep restore, backup, and safety checks in RestoreGate.

## Revised plan

1. **Recycle Bin.** List readable entries belonging to the signed-in Windows user across local drives. Show original name, location, and deletion date. Copy selected files and directories to a fresh folder without emptying the bin or overwriting files. Support documented v1/v2 Recycle Bin metadata and skip unsupported entries with a count. [Recycle Bin format research](https://github.com/danielmarschall/recyclebinunit/blob/master/FORMAT.md)
2. **PC backups.** Let the user pick a folder and a backup location. Create a new snapshot containing files and SHA-256 checksums, publish it only after copying finishes, and validate saved bytes when restoring. A restore goes to a fresh folder. Initial backups are full, manual copies, with no automatic scheduling or application-consistent snapshots.
3. **Permanent deletion.** Guide the user through WinFR Regular or Extensive mode. Require a different local destination, provide a focused path or filename filter, and let the user explicitly launch the Microsoft engine. Keep Windows confirmation and results visible. The app exposes the command and official guidance if WinFR is missing or Windows blocks direct launch.
4. **Cloud recovery review.** Keep the existing Action, CLI, signed evidence path, and local viewer intact. Surface them as a secondary feature from the desktop application and move their getting-started instructions to a dedicated guide.
5. **Windows packaging.** Build a native WPF app with .NET 10, an x64 portable folder, and a per-user install package with a Start Menu shortcut. Keep test payloads and build outputs out of the source repository.

## Release checks

- Test valid and corrupt Recycle Bin records, missing content, and copying without overwrite.
- Test a real local backup and byte-for-byte restore, corrupted backup data, and unsafe paths.
- Verify permanent recovery command generation, source/destination validation, and missing prerequisites. A full WinFR recovery test needs the Microsoft tool and a disposable second volume.
- Launch the Windows app, verify the four screens, build the install bundle, and test installation into an isolated destination.
- Run the existing cloud checks and keep the transition, install directions, and limits explicit.
