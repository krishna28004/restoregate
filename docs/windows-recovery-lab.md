# Local Windows recovery lab

The lab uses Microsoft Windows File Recovery and two new 192 MiB virtual disks on this machine. It validates the disposable disk identity before partitioning, deleting the fixture, and emptying the Recycle Bin for the test source only. The test uses the application core to build and validate the WinFR command. The elevated lab invokes the Microsoft executable directly.

## Run

Build the Windows preview and run this command from an administrator PowerShell 7 with a .NET runtime that can load the built core assembly. Windows File Recovery must already be installed for the account.

```powershell
./scripts/test-winfr-volumes.ps1 -CoreAssembly ./desktop/Core/bin/Release/net10.0-windows/RestoreGate.Core.dll -FixedImages
```

For automated testing of the script-owned volumes, add `-Unattended`. It uses Microsoft's documented WinFR `/a` switch after validating the two test volumes. The application continues to show Microsoft's usual scan prompts. [Microsoft Windows File Recovery](https://support.microsoft.com/en-us/windows/experience/backup-recovery/windows-file-recovery)

To test the desktop button, add `-FromApp` and leave off `-Unattended`. The lab prints each case and writes its input values to `app-fixtures.jsonl` as soon as the fixture is ready. In RestoreGate, open **Deleted from disk**, refresh the drive list, enter the printed settings, and click **Start recovery**. Approve the Windows permission prompt and confirm the scan in WinFR. Close WinFR when it finishes. The lab waits for new recovery output and compares its files with the expected SHA-256 before preparing the next case.

1. The first fixture is deleted directly, exercising the same deletion path as Shift+Delete without an Explorer keypress.
2. The second fixture is sent to the Recycle Bin, is confirmed there, and is removed by emptying the Recycle Bin on the test source volume.
3. WinFR scans each case using Regular mode by default. The first filter targets the original filename. The second targets the signed-in account's Recycle Bin and file extension. Success requires a recovered file with the exact original SHA-256. Verify the `results.jsonl` records in the temporary path printed by the script.

The lab detaches its disk images after the run and keeps them in the temporary lab folder with the results. The button tests qualify a specific NTFS scenario. Physical SSD and TRIM behaviour still need separate checks.

## Observed results

Windows 10 build 19045 with Windows File Recovery 0.1.20151.0. Both tests below used new fixed NTFS images and 97,500-byte fixtures with writes flushed before deletion.

| Case | Observed outcome | Original and recovered SHA-256 |
| --- | --- | --- |
| Permanent deletion, the filesystem operation used by Shift+Delete | Original filename recovered with all 97,500 bytes. | `F4E9FD4CEEE7AEF988FEB6B6AE599644408916C3D104FAC1877BD0B6D11386AC` |
| Recycle Bin emptied only on the disposable source volume | Recovered under Windows' `$R` filename with all 97,500 bytes. | `4F91522E982DB1CD975686531082D06795091066445A724B8918CBA82C018E5A` |

The earlier dynamically allocated image runs produced zero-byte files, despite WinFR reporting recovery. An original-name filter also missed the emptied-bin file, which was recovered by the account-specific file-type filter. The final run changed both disk allocation and the write flush, so the earlier zero-byte output cannot be attributed to one variable. The lab also now formats each new partition before assigning a drive letter, avoiding Windows prompts about unformatted drives.

### Packaged Start recovery button

On December 11, 2026, the extracted 0.7.2 preview launched both scans through the actual **Start recovery** control. The app ran normally, the Microsoft prompts were completed, and the lab used the same Windows machine and new fixed NTFS images. Regular mode recovered both fixtures and the outputs matched their 97,500-byte originals.

| Case | Recovered name | Original and recovered SHA-256 |
| --- | --- | --- |
| Permanent deletion | `restoregate-permanent-delete-20c3713ca245.txt` | `CABD4A7928F0207F7C683ECF9B1CCA3072D853AC5D32630BB5000500D7BF7379` |
| Recycle Bin emptied on the test volume | `$R96F7VA.txt` | `EE221890D4E8CC64E857284AB1442E2120C7C9A7344E39CA03CC673CF0CB3D30` |

### exFAT and overwritten files

```powershell
$core = './desktop/Core/bin/Release/net10.0-windows/RestoreGate.Core.dll'
./scripts/test-winfr-volumes.ps1 -CoreAssembly $core -FixedImages -Unattended -SourceFileSystem exFAT
./scripts/test-winfr-volumes.ps1 -CoreAssembly $core -FixedImages -Unattended -SourceFileSystem exFAT -FixtureFile ./demo/brand/logo.png
./scripts/test-winfr-volumes.ps1 -CoreAssembly $core -FixedImages -Unattended -Cases permanent-delete,overwritten
```

The overwrite control locates one sector-aligned copy of the original fixture in the detached, fixed VHD. It replaces only that byte range, flushes the image and verifies the replacement before remounting. A matching original would fail this negative control.

| Test | Outcome |
| --- | --- |
| exFAT text and PNG, WinFR Extensive | WinFR 0.1.20151.0 stopped with `0xC0000005` and wrote no recovered file on this PC. |
| exFAT PNG, WinFR Signature | WinFR stopped with `0xC0000094` and wrote no recovered file on this PC. Add `-PngSignature` to the PNG command to reproduce the alternate mode. |
| Same detached exFAT PNG image, PhotoRec 7.2 | PhotoRec recovered `f0000568.png`, all 80,150 bytes. Its SHA-256 matched the original `FACAD5F9F612517CC4B959566AB718C5ACEF2E2B146280A952E8BD65417365AC`. PhotoRec runs separately from RestoreGate. |
| NTFS positive control | WinFR recovered all 97,500 bytes. SHA-256 matched `DC25CD85DD993C7961532E0F54C9937E2CB798CBC484DB0273B629F2707455E8`. |
| NTFS overwrite control | WinFR returned the original name and 97,500-byte size with exit code zero. The output hash matched the replacement `600FE50669019BF478636C19F2B0F53651F106B75BC89A4008EE021CC66B05C5`. The original hash was `1B18D69D34E9F7E2CCF11F60A448DEA5EE5805C504461FA38CC4AA642E304887`. |

The PhotoRec result verifies PNG recovery by content on one exFAT image. It does not establish that PhotoRec can recover arbitrary text or preserve original filenames. The command used the detached, MBR-partitioned source VHD with a fresh local output directory. [PhotoRec scripted run guide](https://www.cgsecurity.org/testdisk_doc/scripted_run.html)

```powershell
photorec_win.exe /log /d <output-directory> /cmd <detached-source.vhd> partition_i386,1,fileopt,everything,disable,png,enable,wholespace,search
```

### RestoreGate exFAT image adapter

The local 0.7.4 preview calls the official PhotoRec executable with an explicitly selected image and file type. The lab passes the detached image into the same adapter used by the app and compares the full image hash before and after recovery. The adapter recovered the PNG fixture above (80,150 bytes) and a JPEG fixture (9,043 bytes, SHA-256 `C83A27DA1EE7BBC16CF784BD913CE256C55921753C5E47BAB8A7867FF6C3B7F5`) byte-for-byte. Both source images were unchanged.

```powershell
./scripts/test-winfr-volumes.ps1 -CoreAssembly $core -FixedImages -ImageSizeMiB 48 -SourceFileSystem exFAT -PhotoRecExecutable <photorec_win.exe> -FixtureFile ./demo/brand/logo.png
```

For the backup failure control use `-FixedImages -ImageSizeMiB 48 -BackupCapacityControl` with the same core path. The lab fills only its disposable destination and requires a real Windows disk-full error, unchanged source and destination file hashes, and zero completed snapshots. It then frees the space used by its padding file, retries, and checks that both source files match the new backup.

On December 11, 2026, the capacity control passed on two 48 MiB NTFS virtual drives. RestoreGate attempted to back up a 16 MiB file and a nested text file with 4 MiB free at the destination. Windows returned error `0x80070070` (disk full). RestoreGate published zero snapshots and left one `.pending` directory. Both original SHA-256 hashes and the hash of an existing destination file were unchanged. After freeing the test space, the retry published a backup with both files verified. Both lab drives were detached.

GIF and PDF recovery remain unverified. The preview exposes PNG and JPEG.

## Installer lifecycle

`./scripts/build-windows.ps1 -Output ./dist/local-recovery-test -Verify` extracts the actual ZIP and uses the packaged setup executable. It verifies clean installation, a repeat install, the shortcut target, refusal to remove a directory containing a user file, clean and repeated uninstall, reinstall, and preservation of a file outside the installation. It uses alternate program and Start Menu directories inside the test profile.

On this PC a separate disposable profile also passed a fresh install, normal app launch and close, and uninstall. The full regression run passed 73 cloud and 12 Windows tests. The tested local ZIP has SHA-256 `83401E72F37C80A4E53659919D0329FABB080B92F60DA45888F92ED45421CF07`.

The 0.7.4 package also upgraded an isolated 0.7.3 profile. The shortcut pointed to the new version. Removing 0.7.3 preserved the new app and shortcut, and removing 0.7.4 preserved the separate backup. The final local ZIP has SHA-256 `0DD9B8924158C854CFEB41F6B02ABA40FF8985FC3D2CC4D5FC153B203C84C35E`. Fresh-machine and signed-package validation still require a separate Windows environment and a signing identity.

## First-use pilot

Start with the flagship workflow in the [first-use backup pilot](backup-pilot.md). A local script prepares a fresh fixture through the packaged core and checks the restored output independently after each session. The facilitator records which files the participant would keep and where they needed help. Five independent sessions remain open.

Use a separate session to qualify first-use PhotoRec recovery. Give each participant a disposable image, its known original hash, a separate results folder, and the unpacked PhotoRec tool. Ask them to recover the selected file, check its hash and explain what a mismatch means. Record completion time, verification outcome and requests for help.

#### PhotoRec 7.2 package and standard-user launch

On December 11, 2026, the local 64-bit ZIP matched the publisher's SHA-256, `E97E203CE77B6B1A3A37D01BECCF069DC6C4632B579FFBB82AE739CDDA229F38`. Windows reported a valid Authenticode signature from Christophe Grenier on the freshly extracted executable. Its SHA-256 was `D75B9A6FF60F91479085A578ACA518ABB1CD7405F24506A61AFA2F7E222147BF`. Its embedded manifest requested `highestAvailable`. The archive check covered the accompanying files as distributed. Runtime dependency resolution still needs qualification. [CGSecurity release checksums](https://www.cgsecurity.org/testdisk_sha256.txt) · [Microsoft application manifests](https://learn.microsoft.com/en-us/windows/win32/sbscs/application-manifests)

The documented image-only launch used `RunAsInvoker` in the child environment and a non-admin caller. PhotoRec reached Cygwin startup but failed to create its signal pipe with Win32 error 5 and exited with `0xC0000142` before PNG recovery. The scan used a private copy of a detached exFAT PNG image and the adapter's script arguments and read-only file sharing. The retained JPEG result and original JPEG fixture were available, but the earlier JPEG VHD was missing and no JPEG scan ran. This attempt establishes neither byte recovery nor PhotoRec's compatibility with the held-open image under the standard-user launch. [CGSecurity image and physical media permissions](https://www.cgsecurity.org/testdisk_doc/running.html) · [CGSecurity scripted image launch](https://www.cgsecurity.org/testdisk_doc/scripted_run.html)

A separate file-sharing control allowed a second reader and rejected a competing writer with `ERROR_SHARING_VIOLATION`. The disposable PNG image SHA-256 remained `59A321C877D481C97CD95C74E641888A5CAD7389B6FBC202AE01A4F2CBE8C95A` through that control.

## Start Menu shortcut collision

The extracted automation package was run against a disposable profile with an existing shortcut named RestoreGate Recovery. Its target used the app executable name and a version folder outside the profile's install root. Setup returned exit code 1 before creating the install folder and the shortcut SHA-256 remained unchanged. Setup then installed normally when the fixture shortcut was removed. A shortcut directed at an executable fixture in an earlier version folder under the same install root advanced to the current version. The earlier target file remained present. Six screen renders and the remaining isolated lifecycle checks passed.

## Installer sharing violation

The extracted 0.7.4 ZIP had SHA-256 `DE4238F328C88A69D94F9D6A81467E1DB479301D05F4EFAB3757B0552E5736EA`. In each of two fresh isolated profiles, the probe opened the last file in the same native directory enumeration setup uses, `RestoreGate.Recovery.runtimeconfig.json`, then ran the extracted executable with `--verify-uninstall`.

| Condition | Result in both profiles |
| --- | --- |
| Read handle with no sharing | Exit 1 on the locked file. All six program files, the shortcut and the external backup sentinel retained their hashes. |
| Read handle with read sharing | A separate reader could hash the file. Uninstall exited 1 on that file after deleting the other five, including the app executable. The locked file, shortcut and sentinel retained their hashes. |
| Close the handle and try same-version install | Exit 1 because the existing install differed from the package. |
| Retry uninstall, repeat uninstall, reinstall | Exit 0 for all three. Retry removed the partial version and shortcut, and reinstall restored all six original program file hashes. A final uninstall also passed. The sentinel hash stayed unchanged. |

The disposable fixture and JSON records are under ignored `dist/engineering/uninstall-lock-20261211-2229`. Setup and the package verification script were unchanged for this qualification.


### Sharing violation regression

The corrected 0.7.4 ZIP had SHA-256 `2F169D965F1416135267094838E6D4D2B8570281FD4F7B636AD96B6F237A89C2`. The package fixture held the last enumerated file open with read sharing and then with no sharing in separate attempts. A third attempt set the file read-only to exercise cleanup of earlier deletion marks. Each uninstall exited 1 and preserved the hashes of all six program files, the shortcut, the prior-version fixture executable and the backup sentinel. Same-version install, clean and repeated uninstall, reinstall and final uninstall passed after the lock or read-only attribute was cleared.

### Uninstall with a mapped executable

The extracted 0.7.4 ZIP had SHA-256 `BB60A584B5AC79B1042F3C2B2BF66E17C2B23392F93D0E8DCD99A16C94001B78`. The probe mapped the installed executable with a Windows `SEC_IMAGE` view in the same process as the probe and closed the file and section handles before invoking setup as a separate process. The app was never launched.

Uninstall returned exit code 1 with `Could not mark RestoreGate.Recovery.exe for removal. Access is denied.` The executable was fifth of six in the native enumeration used by setup. The four earlier files, the executable and the final file all retained their hashes, as did the Start Menu shortcut, the prior-version executable and the backup sentinel. After the probe unmapped the image, retry and repeated uninstall exited 0. Reinstall recreated all six original file hashes and the correct shortcut target. Final uninstall removed the current version and shortcut and preserved the prior executable and backup hashes.

The probe and JSON results are in ignored `dist/engineering/uninstall-image-20261211-2335`. The existing package check passed separately. Abrupt process termination during removal remains open.


### Abrupt termination during uninstall

The ordinary 0.7.4 ZIP had SHA-256 `AC32A0133A7DAA78CC23CA521C87960A78099C2C52544A0AA9BE9D3D65653C9E`. A separate setup build published a checkpoint immediately after the selected successful deletion mark and waited while holding all deletion handles. The probe terminated only its own child. It used app bytes from the ordinary ZIP, with a fresh disposable profile per checkpoint. The ordinary packaged setup performed the initial install and all subsequent install and uninstall attempts.

| Checkpoint | Observed footprint |
| --- | --- |
| First accepted mark | CloudReview.html was absent. Five program files retained their hashes. The surviving shortcut still pointed at an existing executable. |
| Final accepted mark | All six program files were absent. The empty version folder and unchanged shortcut remained. The shortcut target was missing. |

Both processes exited with code -1. Same-version install exited 1 in both profiles and preserved the observed footprint. Retrying uninstall exited 0 and cleared the version folder and shortcut. Repeated uninstall, reinstall with all six original hashes and the correct shortcut, and final cleanup passed in both profiles. The prior-version executable and separate backup retained their SHA-256 hashes.

The probe source, package and result JSON are under ignored `dist/engineering/uninstall-interruption-20261212-0001`. The unchanged package and regression scripts passed separately. The two process checkpoints do not qualify power loss.

### Same-version repair after abrupt uninstall

The updated 0.7.4 ZIP had SHA-256 `530F383F2308019690503EAAC4572BC18DF0DF9E99B69304752AEAC40D5A548C`. The process-stop probe used a separately instrumented uninstall build and the ordinary extracted Setup executable to repair each disposable profile.

| Forced stop | Repair result |
| --- | --- |
| First accepted deletion mark | Setup exited 0 and restored the missing CloudReview.html. All six program hashes matched. |
| Final accepted deletion mark | Setup exited 0 and restored all six program files from an empty version folder. All six program hashes matched. |

The shortcut pointed to the restored executable in both profiles. The prior-version executable and separate backup kept their original hashes. The ordinary package uninstalled the repaired version cleanly in both profiles. The package verification additionally exercised foreign-file, changed-file and filename-directory refusal, checked that a surviving file kept its timestamp, and reran lock, read-only, install, repair and uninstall checks. The process probe and its results are under ignored `dist/engineering/installer-repair-20261212`.

### Live first-time backup check and test restore

On December 12, 2026, the extracted preview ZIP with SHA-256 `889825E71C135B3AE86A7A457B766E3E7E5FD4779B954D161D1A67D71B3FFA5E` ran in the actual Windows app. The disposable fixture had four current files, one completed backup and a separate destination containing an existing test file.

| Action in the Windows app | Observed result |
| --- | --- |
| Choose the current folder and backup location | The native pickers returned the disposable directories. The next-step instructions advanced and the single available backup was selected. |
| Run Check backup | Two exact matches, one changed file and one missing saved copy. One match was preselected and focus moved to Test restore. Tab reached the selected row. |
| Extend the file selection with Shift and arrows | After setting the initial row through keyboard navigation, the range contained both matches. Extending it to the changed row disabled the restore test and showed how to fix the selection. |
| Run Test restore to a separate folder | Only the two selected files appeared in the new output directory. Their SHA-256 hashes matched both the original and backup copies. All nine recorded source, backup and sentinel hashes were unchanged. |
| Resize and inspect the result | The minimum window size kept the result, grid and actions accessible. Open result folder opened the exact output in Explorer. Back to backups returned to the original selected backup. |

An earlier build in the same cycle also verified that cancelling the native restore picker kept the selection and wrote no files. Full regression passed 73 Node tests, 18 Windows fixtures and the receipt checks. Package verification passed six views and the isolated setup lifecycle. The local hashes and exact output path are under ignored `dist/engineering/first-use-20261212/verified/results.json`. The independent five-user pilot remains open.

### Whole-backup restore without the original folder

The original folder was moved aside before the disposable WPF test opened the backup view. The test ran the ordinary backup and restore button handlers with supplied folder choices. Selecting a location with two backups required a deliberate choice. Selecting a location with one backup offered **Restore whole backup** immediately.

Cancelling the destination choice wrote nothing. Choosing a path inside the selected backup was refused. A separate destination received two files matching the saved SHA-256 hashes and the original empty directory. The existing destination file and saved inputs retained their hashes. The original path stayed absent. See the local harness and before-and-after result files in `dist/engineering/whole-backup-20261212`.

### Selected restore verification receipts

The Windows regression tests saved a receipt for four selected files and rechecked all four from the restored folder. After a same-size edit, a deletion and an exclusive file lock, the recheck reported one matching, one changed, one missing and one unreadable file. It also rejected an invalid path and a duplicate receipt entry and preserved an existing receipt on a refused save.

A disposable WPF harness exercised the save, cancel and recheck actions with supplied picker paths. The receipt button fit alongside Test restore at minimum content size. An independent check detected a same-size edit to the restored copy while the current file and backup bytes stayed intact.
