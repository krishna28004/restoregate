# Changelog

## Unreleased

- Check current files against a selected backup and see which versions have readable, matching copies before cleanup.
- Guide first-time users through Check backup and Test restore, with a verified file selected and the restore result shown alongside the file list.
- Show when the current folder and its backup share a Windows volume.
- Save an optional local verification receipt after a selected-file restore and use it to check the resulting files later.
- Independently reread restored files before publishing the result. Check cancellation before creating partial output directories.
- Clear backup selections when switching storage, and make backup actions available as their inputs are supplied.
- Added the Windows benchmark harness, engineering audit and ranked product strategy.
- Added uninstall to the Windows setup and tested the extracted package through a complete install and uninstall cycle in an isolated profile.
- Repair an interrupted uninstall from the same Windows setup package while preserving the files that passed verification.
- Added a file-type scan for the emptied Recycle Bin and a disposable virtual-drive lab that compares recovered files with their original hashes.
- Show Windows File Recovery exit errors, including crashes, and check recovered files against a known SHA-256 hash. Document the verified PhotoRec workaround for an exFAT PNG.
- Recover supported file types from a detached exFAT image through an explicitly selected PhotoRec installation, with the output isolated from the source.

## 0.7.0

- Added a native Windows recovery app with per-user setup, Recycle Bin copying, checksum-verified folder backups, and guided Windows File Recovery.
- Bundled the existing Terraform review and recovery rehearsal workbench inside the desktop application.
- Added Windows recovery, packaging, and preview verification to CI.

## 0.6.0

- Evaluate and export alternate tested recovery options. Rehearse a dependency failure or elapsed time in the local viewer.
- Report all matched changes affecting a selected recovery path. Detect new policies attached to existing recovery resources, while allowing known description-only KMS edits.
- Improve report trust labels, keyboard and copy behavior, and evidence pairing for separate databases that share a Terraform address.

## 0.5.0

- Added an option to require a recent AWS observation and generated fingerprints for all review outcomes.
- Added optional JSON report output to the CLI and GitHub Action. CI checks that both a passing review and a blocked review produce the intended result.
- Revised the browser viewer hierarchy, recovery path, and project icon. Added repository contribution and security guidance.

## 0.4.0

- Added browser-only report import and highlighted the matching recovery dependency in the plan.

## 0.3.0

- Added automatic AWS copy and restore job discovery, bounded pagination, and a preflight that skips signing.

## 0.2.0

- Added the read-only AWS evidence collector and a separate freshness limit for cloud observations.

## 0.1.0

- Shipped Terraform plan inspection, signed evidence verification, a GitHub Action, an interactive demo, and a disposable PostgreSQL restore drill.
