# RestoreGate project review

## Findings and changes

| Finding | Correction | Verified by |
| --- | --- | --- |
| Some blocked and out-of-scope decisions had no review fingerprint. | Fingerprint every report and include the evaluated outcome, policy, and reported details. | Gate regression tests. |
| A trusted manually signed envelope could pass a pilot that intended to require a fresh AWS observation. | Add an explicit strict observation policy to the CLI and GitHub Action. | Signed evidence tests and end-to-end Action cases. |
| The Action had no supported path for a viewer report, and the example envelope filename could be committed accidentally. | Add exclusive JSON report output and ignore standard generated evidence and report names. | CLI smoke check, Action integration job, and Git ignore checks. |
| Passing and blocking outcomes were covered in library tests, but the reusable Action itself was not exercised. | Pin CI actions and run RestoreGate locally as a GitHub Action with synthetic passing and blocked examples. | CI action integration job. |
| The viewer spread decision context across several sections. | Put the outcome and first blocking explanation together, standardize recovery path tiles, and keep detailed fingerprints and evidence available. | Browser checks at desktop and phone widths. |
| Release and contribution information was scattered. | Add a changelog, contribution and security guidance, an issue form, a pull request template, and a maintenance workflow for actions. | Repository and documentation review. |

The largest remaining validation gap is the first real cross-account AWS pilot. CI uses modeled AWS responses and a real local PostgreSQL restore. Confirm actual IAM, restore metadata, and application validation in a disposable cloud pilot before relying on the gate in production.

## Design references

[Pinterest's dashboard tile guide](https://guide.pinterest.com/design/dashboard-with-tiles/) suggested giving each tile a single question. Its [system status guide](https://guide.pinterest.com/design/examples-of-visibility-of-system-status/) reinforced using concrete status labels and a visible sequence. RestoreGate applies those ideas to database, snapshot, vault, and key. The interface uses original styling and a purpose-built project icon.
