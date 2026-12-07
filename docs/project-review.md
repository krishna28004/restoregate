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

### Project icon

The [project logo](../demo/brand/logo.png) and [favicon](../demo/brand/icon-64.png) were rendered from an original mark made with the built-in image generation tool. The PNG sizes preserve the transparent background.

Prompt:

> Use case: logo-brand. Generate one original project icon for RestoreGate, a software tool that checks database recovery before a risky cloud change. A dark midnight blue rounded square containing a sharply defined geometric gateway: two offset open square brackets connected by a single upward mint path and one small mint checkpoint. Readable at 16 px. Use flat solid midnight, icy white and mint. Optical balance, simple silhouettes, ample outer padding. Canvas transparent outside the rounded square. No text, initials, gradients, glows, shadows, shield, lock, mockup, or watermark.
## v0.6.0 review

| Reproduced gap | Fix |
| --- | --- |
| New Terraform policy attachments could change access to a recovery key or vault without triggering the gate. | Inspect new policy bindings and both destinations of a reassociation. Preserve uncertainty when Terraform hides an attachment identity. |
| Valid Terraform instance keys containing email or path characters could wrongly block a plan. | Allow valid quoted keys and consistently redact complex identifiers in reports. |
| Changing two dependencies reported only the first. | Include all matched dependency changes on the selected path and capture the blockers of each alternative. |
| Some metadata-only KMS edits blocked a review despite leaving the key untouched. | Allow a positively identified description-only change. Continue flagging mixed, unknown, tag, and access changes. |
| The viewer could pair the wrong recovery record when a current and deposed object shared a Terraform address. | Pair the displayed Terraform address with immutable database ID. |
| Imported trust context and clipboard failures were easy to miss. | Surface recorded decision status and provenance before details, and reveal the complete fingerprint if copying fails. |
| The viewer showed one selected path without a way to see if a fallback survived. | Add bounded recovery rehearsal, including evidence expiry and shared dependency failure. Keep the actual gate decision visible and unchanged. |

See [product direction](product-direction.md) for the adoption benchmark, live AWS validation, and the rationale for keeping the gate deterministic.