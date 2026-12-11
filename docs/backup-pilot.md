# First-use pilot for Check backup and Test restore

Run one session per participant using a disposable copy of the same four-file scenario. The facilitator prepares the fixture and observes. The participant uses the packaged Windows app. Keep observations and generated files local.

## Prepare a session

Use the extracted preview ZIP. From the repository root, point the script at `RestoreGate.Core.dll` inside the preview’s `app` directory. The pilot scripts were tested in PowerShell 7.7.

```powershell
$run = ./scripts/backup-pilot.ps1 -CoreAssembly './RestoreGate-Recovery/app/RestoreGate.Core.dll'
$run
./scripts/backup-pilot.ps1 -Fixture $run.Fixture
```

The script creates a fresh Windows temporary directory, builds a real backup through RestoreGate, and checks the expected outcomes. The verification command reports `Ready` before any restore. Give the participant the three displayed folder locations. Use a fresh fixture for each session. Keep the facilitator evidence file and expected answers out of the participant’s instructions.

## Read to the participant

> These are sample project files and a backup saved earlier. Use RestoreGate to find which current files you'd be comfortable removing if you needed to free up space. Tell me which ones you would keep and why. Then use the app to test restoring only the April invoice into the provided Test output folder. Show me where the restored copy landed. Leave all the original files and backup in place.

Start the timer when the participant begins with the app open. Offer neutral clarification of the exercise if asked, then record where they needed help. Stop after ten minutes or when both tasks are complete. Record the participant’s first answer before giving feedback.

## Facilitator checks

- `Contacts.txt` and `Invoices/April.txt` have exact saved copies. The result applies to the comparison at that point in time.
- `Project plan.txt` has a saved copy with different bytes. `New notes.txt` has no saved copy. Check whether the participant would keep both.
- Rerun the verification command. It reports `Verified` only when the new output contains the single expected invoice with its original SHA-256, the current and saved trees still match their initial evidence, and the existing destination file is intact. Record errors as a failed restore check.

## Record a session

Use a local participant code and omit names, personal paths and screenshots containing personal files.

| Session | Time to answer | Files marked safe | Time to test restore | Restore verifier | Where help was needed |
| --- | --- | --- | --- | --- | --- |
|  |  |  |  |  |  |

After five independent sessions, report the count who correctly kept both unmatched files, the count who verified a restore, and where they asked for help. Keep safety errors visible even if a participant later corrects their answer. These observations cover this exercise on the tested build.
