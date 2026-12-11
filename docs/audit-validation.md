# Audit validation

This report records the local 0.7.1 benchmark and audit baseline. See the [Windows recovery lab](windows-recovery-lab.md) for later installer and recovery checks.

## Reproduce the checks

```powershell
npm test
dotnet run --project desktop/Tests/RestoreGate.Tests.csproj -p:NuGetAudit=false -- --windows-bin
./scripts/build-windows.ps1 -Output ./dist/audit-preview -Verify
./scripts/measure-windows-backups.ps1 -CoreAssembly <path-to-built-RestoreGate.Core.dll>
```

Run a new PowerShell process for each assembly when comparing versions. The measurement script creates its own temporary folder and uses generated files. No cloud account or network storage is required.

| Check | Outcome |
| --- | --- |
| Cloud regression | 73 Node tests passed on Windows. |
| Desktop regression | 11 tests passed. They include a disposable round trip through the real Windows Recycle Bin, restoring after source deletion, corrupted or traversing manifests, and WinFR argument validation. |
| Interruption | A pre-cancelled backup created one empty pending directory in the baseline. The candidate tests require zero output for pre-cancelled create, restore and Recycle Bin copy. Cancellation during a copy leaves only an incomplete directory and no completed snapshot. |
| Coverage | The fixture checks exact matches, a same-size edit, a new file, same-size damage to saved data, a missing saved file and an exclusive lock on the current file. The source and saved data are read only. |
| Install and launch | Verified isolated fresh install, repeat install, five screen renders, and normal app launch and close. One final launch took 1.02 s to a main window and input idle, with a 101.8 MiB working set. Inspected the backup workspace in the running app. The packaged coverage check uses real files and renders the app's results view. The full folder-picker workflow was only inspected up to opening its dialog. |
| Windows compatibility | Tested on this Windows PC with .NET 10. Other Windows versions, fresh machines without the runtime, and screen reader behavior require separate validation. |
| WinFR | Microsoft Store alias was installed. The second visible drive was System Reserved. A permanent deletion scan still requires disposable source and destination media and elevation. |
| Uninstall | The existing setup has no uninstall entry. The user guide describes how to remove this per-user setup manually. A complete Windows install and uninstall cycle on a clean machine remains open. |

## Local performance comparison

One run per version on the same PC. Each operation used a fresh local folder with 2,000 generated files of 4,096 bytes. Timings include per-file durability flushes for output writes. Managed allocation counts are from the executing thread and are cumulative, not peak memory. Disk cache and background activity can affect elapsed time.

| Operation | v0.7.0 elapsed | Candidate elapsed | v0.7.0 allocation | Candidate allocation |
| --- | ---: | ---: | ---: | ---: |
| Create backup | 14.11 s | 11.89 s | 259.5 MiB | 9.5 MiB |
| Restore | 11.62 s | 16.85 s | 265.5 MiB | 18.8 MiB |
| Check coverage | — | 3.48 s | — | 15.2 MiB |

Allocation fell by about 96% for create and 93% for restore in this workload. Restore took about 45% longer in the measured run. It now independently rereads the destination and checks every written file before publishing the output. Coverage matched all 2,000 entries and wrote no backup or restore output.

The final local ZIP has SHA-256 `DEBA10984D26DD399CC05DCE1732EF636267321A09B062C4EC7018564CD860C4`.

## Remaining release gates

1. Run Shift+Delete and empty-bin recovery on disposable Windows volumes and compare returned file hashes with known originals. Include NTFS, exFAT and an overwritten control.
2. Test actual drive disconnects, nearly full storage and access control changes. Validate path containment under competing writers before making a hardened isolation claim.
3. Exercise clean-machine installation, upgrade and uninstall. Verify keyboard, screen reader and high-DPI behavior. Sign release packages once distribution credentials are available.
4. Run a five-user pilot for the cleanup coverage workflow. Production adoption and deletion frequency remain unmeasured.
