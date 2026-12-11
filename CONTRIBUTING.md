# Contributing to RestoreGate

Use Node.js 22 or newer. The app and tests use Node's standard library.

```sh
npm test
npm run build
npm run demo
```

Keep each change focused on one behavior. When a policy decision changes, include a synthetic plan and evidence case that shows the old and new result. Verify both a supported case and the relevant failure condition. UI changes should keep the sample scenarios, report import, keyboard controls, and narrow-screen layout usable.

Use fixtures with invented resource names and accounts. Keep raw Terraform plans, live AWS metadata, private keys, and signed operational evidence out of commits and issue attachments.

Describe the affected behavior and verification in the pull request. When the change affects adoption, update the README or pilot guide. Significant user-facing changes belong in the changelog.

## Windows desktop development

Use the Windows x64 .NET 10 SDK and Node.js 22+. Run the desktop recovery harness and the package verification on synthetic fixtures:

```powershell
dotnet run --project desktop/Tests/RestoreGate.Tests.csproj
pwsh -NoProfile -File scripts/build-windows.ps1 -Verify
```

The actual Recycle Bin round-trip test is opt-in with `-- --windows-bin`. It creates and removes only a disposable test entry. Keep permanent disk tests on disposable volumes and leave user files out of logs and fixtures.

Use the [backup pilot fixture](docs/backup-pilot.md) to reproduce the first-run backup and restore flow. Keep personal files, real restore receipts, local scheduler configuration and generated test output outside commits. Describe which tests you ran and the evidence they verified.
