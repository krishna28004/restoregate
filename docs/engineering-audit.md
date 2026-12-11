# RestoreGate engineering audit

Baseline: Windows preview v0.7.0, commit `501211c`, audited December 11, 2026. Original product: review whether a Terraform change threatens the recovery path of an AWS PostgreSQL database. Current product: help Windows users recover from accidental deletion and check whether backups can protect a folder before cleanup. Target users are developers, creators, and independent operators who keep important local files and control their own external backup drive.

## Architecture and trust boundaries

- **Windows desktop.** WPF views call synchronous filesystem services on a worker thread. The core reads the signed-in user's Recycle Bin and copies data to new directories. Backups are ordinary files plus a versioned JSON manifest. The manifest is input from disk and must be validated before reading paths. Hashes detect damage and compare bytes. They provide no authenticity if someone can modify the manifest and its data together.
- **Disk recovery.** The app checks drive letters and distinct volume identities, validates filter arguments, and opens the separately installed Microsoft recovery engine. The Microsoft console owns elevation, scanning, and results. Volume separation does not establish that drives use separate physical media.
- **Cloud review.** The Node CLI parses machine-readable Terraform plans, validates signed observations, and emits a deterministic verdict and report. AWS collection is read-only and signs observations using a separately supplied key. The Action wraps the CLI. The web viewer reads a bounded report projection and rehearses changes to recorded recovery dependencies. A build script embeds the viewer and fictional examples offline.
- **Distribution.** The package contains a portable WPF app and framework-dependent installer. Setup stages files into a versioned per-user directory, then creates a Start Menu shortcut. The source checkout and CI contain no declared npm or NuGet package dependencies. GitHub Actions are pinned and the desktop requires a supported .NET runtime. A filename-only scan for common credential patterns returned no matches in the checkout. That check does not certify secret absence in history.

## Baseline observed on this PC

| Check | Result |
| --- | --- |
| `npm test` | 73 passed, 0 failed. Node reported 0.74 s. |
| `dotnet run --project desktop/Tests/RestoreGate.Tests.csproj -p:NuGetAudit=false -- --windows-bin` | Eight passed, including a disposable live Recycle Bin round trip. Build and run took 14.63 s. |
| `scripts/build-windows.ps1 -Output <temporary directory> -Verify` | Fresh isolated install, same-version reinstall, and four screen renders passed. |
| Normal installed executable launch and graceful close | 1.63 s to a main window and input idle, 101.8 MiB working set. Single observation. |
| Local SSD workload with 2,000 files of 4 KiB | Create 11.48 s and restore 11.79 s. Single observation including filesystem writes and flushes. |
| Pre-cancelled backup | Threw cancellation and still created one empty partial backup directory. |
| Microsoft engine check | WinFR alias and C: and D: were present. No live scan performed during the baseline. |

## Findings

File and line references refer to the baseline revision. The last column includes the change size, risk of regression, and observable completion condition. Evidence marked **source** follows directly from the implementation. Evidence marked **risk** needs a dedicated reproducer or environment before assigning a confirmed defect.

| ID / Severity | Baseline reference and evidence | Root cause and user impact | Solution, complexity, regression risk, acceptance |
| --- | --- | --- | --- |
| RG-01 / Medium | `desktop/Core/Backups.cs:29`, `desktop/Core/RecycleBin.cs:129`. Backup reproduced above, equivalent restore paths visible in source. | Output staging precedes the first cancellation check. A cancelled job can create confusing partial directories. | Check cancellation before staging across the three copy paths and before publish. Low complexity and risk. A pre-cancelled call writes nothing, including Recycle Bin recovery and backup restore. |
| RG-02 / High | `desktop/App/MainWindow.xaml.cs:199–213`, source. | Changing backup storage changes the path before a new listing succeeds. On failure, the UI still offers entries from the previous drive. A user can restore the wrong backup. | Clear previous rows when storage changes and make actions depend on selection. Low complexity and risk. Failed or cancelled listing on a second path cannot expose first-path entries. |
| RG-03 / Medium | `desktop/Core/Backups.cs:62–110`, `desktop/App/MainWindow.xaml:70–84`, source. | A well-formed manifest appears as a completed backup even if the bytes are missing or stale. Users must attempt restoration to discover damaged content. | Add a separate read-only coverage check with per-file outcomes. Medium complexity and regression risk. Same-size edits, missing files, damaged backups, and inaccessible files never report a match. |
| RG-04 / Medium | `desktop/Core/SafePaths.cs:78–100`, source. | One 128 KiB array per file creates avoidable large-object allocations. Every output is also flushed to disk for durability. | Pool and clear sequential file buffers. Low complexity and regression risk. Compare equivalent 2,000-file runs, recording elapsed time and allocation. Keep flushes. |
| RG-05 / Medium | `desktop/Core/SafePaths.cs:55–79`, `desktop/Core/Backups.cs:120–138`, risk. | Path and reparse checks are separate from later opens. A process with write access to those folders can change the tree between checks. | Use trusted user-controlled storage, then design Windows handle-based containment for directories that may be writable by other identities. High complexity and regression risk. Windows-specific qualification required before a race-resistance claim. |
| RG-06 / Medium | `desktop/App/MainWindow.xaml:24–38,69–85`, source. | Backup actions lack context-aware availability. The first-time empty table offers little guidance and status is easy to miss. | Keep a visible explanation and disable actions with missing requirements. Low complexity and risk. Verify at minimum window size with keyboard navigation and a screen reader in follow-up. |
| RG-07 / High | `desktop/Core/PermanentRecovery.cs:90–103`, source. | Direct WinFR launch depends on the Windows Store alias and elevation. No executed Shift+Delete or emptied-bin round trip qualifies it. | Exercise both cases on disposable volumes with Microsoft WinFR, elevation, separate destination, and known original hashes. Medium complexity. User approval required for privileged testing. |
| RG-08 / Medium | `desktop/Setup/Program.cs:69–80,101–113`, source. | Custom unsigned installer requires runtime setup and has no uninstall entry. Interrupted copies can leave staging folders. | Add a signed installer and a documented ownership and uninstall contract before a stable release. Medium complexity and risk. Verify fresh OS install, upgrade, interrupted setup, and uninstall without touching backups. |
| RG-09 / High | `src/cli.mjs:73–83`, `action.yml:29`, `docs/cloud-review.md:68–72`, source. | The cloud verdict binds the exported JSON and scope, while an apply job can use a different binary plan. An out-of-scope result exits successfully. | Keep the existing tool as a review feature. Expose explicit decision output and bind admission to a specific saved artifact, commit, and environment before promising deployment enforcement. High complexity and risk. Requires a disposable AWS pilot. |
| RG-10 / Medium | `scripts/collect-aws-evidence.mjs:18–24`, `src/aws-discovery.mjs:68–90`, source. | The collector signs one result and ranks by copy completion while the gate supports multiple candidates. Older database data copied later can shadow a fresher point. | Collect bounded candidates and show source age and distinct provenance. Medium complexity and risk. Verify exact joining, stale/fresh ordering and honest partial outcomes. |
| RG-11 / Medium | `src/cli.mjs:69–80`, `demo/report.mjs:1,94–111`, source. | A valid large CLI report can exceed viewer import count or size limits. | Define a bounded viewer report contract and add packaged and served browser checks. Medium complexity, low regression risk. Large reports get an explicit outcome without dropping gate findings. |
| RG-12 / Medium | `desktop/Core/Backups.cs:18–56`, source. | Backups copy one file at a time, skip reparse points, and carry ordinary content. A live application can change related files between copies. | Explain snapshot scope in UI and documentation. Investigate VSS or app-native exports only for a validated user segment. High complexity for consistent snapshots. Accept on application-specific consistency tests. |

## Baseline feature status

| Capability | Classification and evidence |
| --- | --- |
| Recycle Bin reading, search, selection and copy | Core copy fully functional and tested, including a live round trip. UI search and multi-selection functional but insufficiently tested. |
| Manual folder backup and restore | Fully functional and tested for ordinary local files, empty folders, corrupted data, path validation and existing-output safety. Partial scope for live application data, links, Windows metadata, and snapshots above the documented limits. |
| Exact file coverage before cleanup | Missing at baseline. |
| Permanently deleted file recovery | Partially implemented as guided WinFR integration. Command construction tested, live disk recovery unverified. |
| Scheduled and incremental backups, encryption, selective restore, installer-managed uninstall | Missing. |
| Portable app and per-user setup | Functional but insufficiently tested across clean machines and Windows versions. Isolated repeated install and app launch passed. |
| Terraform plan parsing, signed evidence, CLI decision, report import and rehearsal | Fully functional and tested within fixture scope. Synthetic demo data are simulations. Offline bundle sanity checked in the prior release. |
| AWS evidence collector and GitHub Action | Functional in fixture and historical CI tests, insufficiently tested on a live cross-account AWS deployment. Deployment enforcement and multi-candidate collection are partial. |

## Reviewed execution plan

| Phase | Dependencies, steps and affected components | Risks and measurable gate |
| --- | --- | --- |
| P0 | Desktop baseline first. Add pre-stage and pre-publish cancellation in core; clear obsolete selection on folder changes in WPF. | Avoid deleting staged data automatically. Pre-cancelled calls leave empty destinations and previous storage rows cannot be selected after a change. |
| P1 | Reuse checked paths and streaming SHA-256. Pool buffers and centralize read-only fingerprinting. | Preserve v1 manifest compatibility and flush-on-write. Corruption and traversal tests stay green. Compare allocations and actual timing against the same fixture. |
| P2 | Implement exact file coverage for one candidate folder and one backup. Read candidate bytes and matching backup content. Present an outcome for each regular file. | This releases a point-in-time check. No deletion, guarantee, or attestation. Mismatched or unreadable evidence fails closed. |
| P3 | Embed coverage in the PC backups workflow. Add action availability, scope, matched/failed counts, and a back path. | Keep the existing recovery flows and show non-color status. Inspect packaged desktop render and exercise real backup data. |
| P4 | Run regression, corruption, cancellation, scale, installation and desktop smoke checks. Record limitations. | Gate any future stable release on WinFR live fixtures, packaging and compatibility gaps. No external publishing as part of this audit. |

The main review decision was to let users check a proposed cleanup before changing their source files. Keep the read-only check separate from an actual restore, since checking backup bytes does not exercise a restore destination. Defer auto-delete, raw-disk scanning, new backup formats, and scheduled copies until this workflow has user evidence.

The preview implements RG-01 through RG-04 and the backup action changes in RG-06. The restore now rereads the written files and compares them with the saved checksums. The remaining findings continue to apply. See the [validation results](audit-validation.md) and the [ranked product strategy](recovery-product-strategy.md).

## Automation branch findings

| ID / Priority | Evidence | Resolution |
| --- | --- | --- |
| RG-13 / P1 | `Backups.Open` accepted a parseable staged snapshot or a manifest that assigned children to an ordinary file. `List` filtered staged names, while direct restore and coverage could reach the previous validator. | The shared reader rejects both conditions before writing. Version 1 fixtures with implicit directories still pass. |
| RG-14 / P1 | `SafePaths.CopyFile` and coverage compare primary stream bytes. NTFS file data can also live in named streams. | Coverage reports named data streams and inspection failures as unverified. A disposable NTFS fixture verified that equal primary bytes with different named stream data do not count as a match. [Microsoft file streams](https://learn.microsoft.com/en-us/windows/win32/fileio/file-streams) |

## Selected-file restore evidence

Disposable fixtures verified the restored bytes and output scope for two selected files, including a nested file. The preflight rejected an equal-size candidate edit, coordinated changes to the saved data and manifest, missing saved data, duplicate and non-matching selections, and a destination inside the source. A cancellation and an exclusive handle opened on the second saved file during copying each left only pending output. The packaged coverage screen rendered. Keyboard selection and folder-picker behavior still need interactive qualification.

### Coverage restore UI qualification

The initial WPF harness used supplied folder choices to verify mixed selections, cancellation, a rejected nested destination, exact selected output and selection reset. A subsequent run exercised keyboard navigation, native pickers and the minimum-size window in the packaged app. See the [Windows recovery lab](windows-recovery-lab.md#live-first-time-backup-check-and-test-restore).

## Confirmed installer sharing violation

The 0.7.4 automation package can delete program files before a later sharing violation aborts uninstall. Setup validates all hashes, deletes files individually, and handles the shortcut after program removal. Two disposable profiles reproduced partial deletion and a dangling shortcut. See the [lab evidence](windows-recovery-lab.md).


The automation branch resolved the reproduced sharing failure. All file access and hash checks precede deletion scheduling. The package fixture verified intact files and shortcut after read-compatible and exclusive locks and after a read-only file blocked disposition. The checks cover recoverable failures, with crash atomicity outside the verified behavior.


## Confirmed interrupted uninstall footprint

Forcibly terminating setup after an accepted deletion mark bypasses its managed rollback and shortcut cleanup. The first checkpoint left five files and a shortcut to the surviving executable. The final checkpoint left an empty version folder and a dangling shortcut. The version folder blocked direct reinstall in both cases. The ordinary packaged uninstaller removed both incomplete footprints on retry and a subsequent install restored the original program hashes. See the [Windows recovery lab](windows-recovery-lab.md).

## Stale verification displayed after a failed restore test

| ID / Severity | Evidence | User impact and resolution |
| --- | --- | --- |
| RG-15 / Medium | `desktop/App/MainWindow.xaml.cs:424`, restore-test error path. A disposable WPF run changed a checked file without changing its byte length. The restore refused to publish, while the older version still appeared as a verified match and the action remained enabled. | The earlier label could inform a wrong cleanup decision. A data validation failure now clears the old grid and returns to Check backup with a refresh instruction. The original failure details remain in the status bar. Destination errors keep the selection available for retry. |

## Stale and misleading results from backup discovery

| ID / Severity | Evidence | User impact and resolution |
| --- | --- | --- |
| RG-16 / Medium | `desktop/App/MainWindow.xaml.cs:307`. A damaged-only folder produced a first-backup prompt alongside an unreadable count. On refresh of an unavailable location, a previously listed backup remained selected and Restore whole backup was still enabled. | The UI now resets the list before refresh and distinguishes an empty location, unreadable backups and a failed search. A valid entry stays available in a mixed location. A disposable WPF test verified all states and restoration of the list after reconnecting. |

## Backup version identity hidden during coverage review

| ID / Severity | Evidence | User impact and resolution |
| --- | --- | --- |
| RG-17 / Medium | `desktop/App/MainWindow.xaml:117` and `desktop/App/MainWindow.xaml.cs:408`. A disposable WPF test reproduced two list rows with the same source name, timestamp and file count. Check backup hid the source path and the selected version. | The list now shows the actual saved folder and UTC seconds. Coverage keeps the checked source and version in view, including full paths in tooltips. The test verified that the two displayed snapshots produced different outcomes and that only the selected version supplied restored bytes. |
