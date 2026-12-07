# Product direction

RestoreGate helps a reviewer answer one question before a destructive Terraform change: **which tested recovery paths would still be eligible under this plan?** The strongest demo shows a passing restore path become blocked when its key changes, while a separately tested path either survives or fails for its own reason.

## Where the product fits

| Existing capability | RestoreGate's focus |
| --- | --- |
| [Atlantis Conftest policy checks](https://www.runatlantis.io/docs/policy-checking) can flag unintentional deletions in Terraform output. | Connect the proposal to signed restore tests for the exact PostgreSQL database and identify dependencies affected by that plan. |
| [AWS Backup restore testing](https://docs.aws.amazon.com/aws-backup/latest/devguide/restore-testing.html) schedules restores, records duration, and supports validation. [AWS Backup Audit Manager](https://docs.aws.amazon.com/aws-backup/latest/devguide/controls-and-remediation.html) evaluates recovery objectives and backup controls. | Use restore evidence during change review, when a plan may alter a dependency that previously worked. |
| [Terracotta AI](https://tryterracotta.com/docs/getting-started/step-3-enable-terracotta-ai-prompts) offers Terraform pull request explanations and blast radius analysis. | Explain a specific outcome with reproducible inputs, observed restore results, and the affected recovery dependency. |

## Recovery rehearsal

Evaluate every applicable signed recovery point against the same plan and policy. Show the recovery point, vault, and key for each candidate, then explain its eligibility, blockers, and evidence timing. Keep candidates that share a key or vault recognizable as sharing a dependency. Two passing candidates alone do not establish isolation from the same failure.

Use synthetic scenarios to compare a healthy proposal, a proposal with a changed dependency, and a proposal that leaves another tested path eligible. Keep the simulation status visible. An imported report records a previous decision. A what-if result is a preview of its inputs. A real change requires a newly generated plan, current trusted evidence, and a fresh gate run. Coverage is limited to supported resources and the dependencies present in the plan and evidence.

## Production proof

1. **Run a disposable AWS pilot.** Test the original RDS backup, cross-account copy, restore, and application validation with real AWS metadata. Exercise a passing check, a changed dependency, stale evidence, and missing metadata. Record observed restore duration and age of restored data against the pilot's recovery objectives. [AWS database disaster recovery testing](https://docs.aws.amazon.com/prescriptive-guidance/latest/strategy-database-disaster-recovery/testing.html)
2. **Bind review to execution in a trusted workflow.** Hash the saved Terraform plan and associate the digest with the repository commit, workspace, policy, and decision. Recheck the same artifact and current evidence before an independent deployment job can apply it. Keep raw plans on trusted infrastructure because they can contain sensitive values. [Terraform saved plans](https://developer.hashicorp.com/terraform/cli/commands/plan) · [Terraform saved-plan apply](https://developer.hashicorp.com/terraform/cli/commands/apply)
3. **Start with advisory checks on real repos.** Collect reviewer feedback and calibrate false blocks before making the gate required.

## How to measure strength

| Dimension | Proposed validation |
| --- | --- |
| Usability | Ask five engineers to locate the affected dependency and name a valid next action without help. Initial target: five complete the task in 60 seconds or less. |
| Decision quality | Publish the number of evaluated cases and known false passes and false blocks against a labeled fixture set and a set of pilot plans. Release target: zero known false passes within verified coverage. |
| Recovery quality | Report observed restore duration, age of restored data, missing evidence, and time to a useful gate decision. Compare recovery measurements with the pilot's own objectives. |
| Adoption | Measure first useful review time, actionable blocks, and pilot teams still using the check after four weeks. Initial target: two of three teams keep it enabled. |

These are acceptance targets. Record observed results, sample size, and coverage alongside any product rating.

## When AI earns its place

The gate should remain deterministic so a reviewer can reproduce every decision. Start with finding codes, documented actions, and a visible evidence trail. Consider an opt-in explainer only if usability testing shows a persistent gap and a comparison against that baseline demonstrates faster, accurate answers. Use existing models with allowlisted finding codes and public documentation. Keep real Terraform, reports with production identifiers, data, and credentials outside the model boundary. Require cited explanations and keep the model entirely outside approval, command execution, and deployment. [NIST Generative AI Profile](https://www.nist.gov/publications/artificial-intelligence-risk-management-framework-generative-artificial-intelligence)

Training a model would need a specific prediction task, an appropriate labeled dataset, and evaluation against simpler methods. The current project has a stronger path through real AWS verification and measurable usability.
