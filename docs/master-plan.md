# RestoreGate master plan

## Product direction

The question RestoreGate puts in a pull request is **will we still have a tested way back after this exact change?** Start with teams already managing standalone RDS PostgreSQL instances through Terraform. The first installation is a GitHub job or CLI invocation using their existing saved plan. Read-only review creates a low-friction adoption path.

## Research and decisions

| Evidence | What it means for RestoreGate |
| --- | --- |
| [Railway's April 2026 incident response](https://blog.railway.com/p/your-ai-wants-to-nuke-your-database) describes a local token used to delete a production volume and subsequent recovery controls. | Keep cloud write access and private signing material outside the agent workspace. Native deletion protection remains a separate layer. |
| [DataTalks.Club's postmortem](https://alexeyondata.substack.com/p/how-i-dropped-our-production-database) reports losing a database and automated snapshots in a Terraform operation. | Require explicit evidence of a separate surviving recovery path. |
| The [UK Ministry of Justice RDS runbook](https://developer-portal.service.justice.gov.uk/docs/cloud-platform/other-topics/rds-snapshots) describes snapshots disappearing during replacement and application problems after a restore. | Bind a restore to the exact usable recovery point and check a database-level application invariant. |
| [AWS Blue/Green considerations](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/blue-green-deployments-considerations.html) distinguish names from immutable resource IDs. | Block evidence for an old database that reused the same production name. |
| [Atlantis](https://www.runatlantis.io/docs/policy-checking.html) and [Spacelift](https://docs.spacelift.io/self-hosted/latest/concepts/policy/terraform-plan-policy) offer Terraform policy gates. [AWS Backup](https://docs.aws.amazon.com/aws-backup/latest/devguide/restore-testing-validation.html) runs restore testing and validation. [Backenly](https://backenly.com/guides/safe-ai-database-changes) gates SQL schema changes on recovery checks. [Actenon](https://github.com/Actenon/actenon-permit) provides exact-action approvals and credential brokering. | The distinction to validate is a ready-to-install check that ties tested recovery evidence and known recovery dependencies to a particular destructive infrastructure plan. The components already exist. |

## First release and review criteria

1. Parse and classify complete Terraform JSON plans without running Terraform. Require immutable AWS identity for each supported retiring database. Represent unsupported or ambiguous RDS changes explicitly.
2. Verify bounded Ed25519 evidence from an independent signer. Require a completed restore, successful application checks, a fresh recovery point, a fresh restore drill, and an unexpired independent copy. The initial independence rule requires the recovery point, vault, and key to have the same recovery account and region, separate from the database account, alongside the verifier's explicit attestation.
3. Inspect the same plan for supported changes to the recovery point, vault, and key. Block a direct hit or an ambiguous relevant dependency where the inspected fields cannot establish a match or safe exclusion.
4. Show reproducible examples of a valid path, missing validation, an old immutable ID, a changed key, and an outdated review fingerprint.
5. Ship the CLI and composite action with no AWS writes, zero package dependencies, isolated fixtures, and tested input bounds. Record a disposable PostgreSQL restore drill separately. Run tests and review the release for data exposure and misleading passes.

The first release uses Node.js 22+ because a built-in HTTP server, testing, and Ed25519 support are enough for this scope. That keeps setup small. Plain browser JavaScript makes the demo static and portable.

## Trust boundary

Trusted components are the workflow definition and runner, the tool version, the chosen public key, and the system that collected and signed the evidence. Treat the Terraform JSON and evidence files as untrusted inputs. GitHub summaries emit fixed messages, any matched dependency address, and a plan fingerprint. The JSON report includes allowlisted IDs, timestamps and check labels, which may still be private to an organization.

The public key protects against evidence modification and spoofing by parties that do not hold the private key. It cannot prove an issuer's operational claims independently. A recovery point can change between a drill and deploy. AWS Backup, IAM, external resources, KMS grants, separate plans, lifecycle changes, and a compromised issuer are outside the guarantee. An ordinary database name or a recent timestamp alone is insufficient.

Keep the first version advisory until a team has evaluated its false blocks and trust setup. Enforcement belongs in an independently operated job, whose input is a review projection of a trusted saved plan. The human approval and execution service are separate future work.

## Evidence contract

`src/evidence.mjs` defines the versioned payload and exports `signEvidence(payload, privateKeyPem)` for a trusted verifier. The envelope contains `payload` and `signature` as unpadded base64url. Ed25519 signs the decoded payload bytes. Consumers verify against a pinned SPKI PEM public key before parsing the payload. Private keys stay with the verifier.

For each database, the payload includes the database ARN and immutable resource ID, exact recovery point ARN, backup time, restore completion time, expiry, restore state, validation state, named boolean checks, independence attestation, recovery vault ARN, and KMS key ARN. The read-only collector links the restore job to the live recovery point, checks retention, confirms source-to-copy lineage, and checks the destination snapshot and key using the recovery account profile. Pilot onboarding discovers matching copy and restore jobs or accepts an explicitly pinned pair. A read-only preflight runs the same AWS checks without a signing key. A live deployment must also verify that recovery operators can actually restore and decrypt the copy. [Describe restore job](https://docs.aws.amazon.com/cli/latest/reference/backup/describe-restore-job.html) · [Describe recovery point](https://docs.aws.amazon.com/aws-backup/latest/APIReference/API_DescribeRecoveryPoint.html) · [AWS copy job](https://docs.aws.amazon.com/aws-backup/latest/APIReference/API_CopyJob.html)

## Restore drill

With PostgreSQL tools on PATH and a disposable PostgreSQL server listening locally, run `node scripts/restore-drill.mjs`. Set the database credentials through standard PostgreSQL connection environment variables. The script uses a separate source and restore database and checks representative orders after restoration. This drill shows the recovery mechanism with sample data. It does not issue AWS evidence.

## Iterations and release gates

| Stage | Deliverable | Evidence to continue |
| --- | --- | --- |
| Prototype | Local analyzer and scenario review | A changed key blocks a restore that otherwise passes. An old DB ID blocks even when the name matches. |
| First release | CLI, action, docs, restore drill, CI and static demo | Tests pass and a reviewer can explain a decision using the PR output. |
| Pilot | Read-only AWS collector in a separate trusted workflow, followed by live-account verification | Three pilot teams, two keep it enabled, and the first useful output takes under ten minutes after prerequisites. |
| Enforced beta | Current AWS evidence, protected required check and revocable approvals | Validate capability boundaries, concurrency, stale plans, state drift and ambiguous provider outcomes in disposable infrastructure. |
| Expansion | More adapters and optional shared dashboard | Demand and repeat use justify each adapter. Keep the CLI useful without a hosted account. |

Use restore latency, evidence age, actionable block rates, false blocks, and pilot retention as metrics. Report measured values alongside the test environment. Backup and restore drills can incur cloud charges, so schedule and reuse evidence within its policy window.
