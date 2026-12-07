# RestoreGate

RestoreGate reviews a Terraform plan that removes or replaces an AWS RDS PostgreSQL instance. It checks whether signed evidence covers that exact database, whether the recovery point was restored and validated, and whether the plan also changes a known recovery dependency.

**Try it locally with Node.js 22 or newer.** No package install, AWS account, or model API is needed for the demo.

```sh
npm run demo
```

Open [localhost:4175](http://127.0.0.1:4175). The built-in scenarios use synthetic evidence. Try **AWS evidence expired** to see why a past restore does not replace a fresh AWS observation. In **Recovery key removed**, a previously healthy restore is blocked because the same plan changes the KMS key.

To inspect one of your own checks, export it with `--format json` and choose **Open report**. The viewer reads the file locally and displays the recorded outcome, evaluation time, and recovery path. It accepts RestoreGate report JSON up to 2 MB. Keep raw Terraform plans and evidence envelopes out of the viewer.

## Review a plan

Generate the review JSON from the saved plan in a trusted workspace. Keep it out of artifacts and pull request comments, because Terraform can expose sensitive values in plaintext. Use a Terraform version that emits the explicit `complete` flag. [HashiCorp JSON format](https://developer.hashicorp.com/terraform/internals/json-format) · [terraform show](https://developer.hashicorp.com/terraform/cli/commands/show)

```sh
terraform show -json change.tfplan > review.plan.json
node src/cli.mjs check --plan review.plan.json --format json > review.local.json
```

For a destructive change, the CLI requires an evidence envelope signed by a separately trusted verifier. Point it at a public key that the proposal author cannot replace.

```sh
node src/cli.mjs check --plan review.plan.json \
  --evidence recovery.signed.json --trust-key verifier.pem \
  --max-backup-hours 24 --max-restore-hours 168
```

| Exit | Meaning |
| --- | --- |
| 0 | Policy passed or the plan contained no supported destructive database changes. Read `decision` to distinguish these cases. |
| 1 | The check could not run because its inputs or configuration were invalid. |
| 2 | The check blocked the plan, or it could not establish coverage for a relevant change. |

Pass a previously recorded plan SHA-256 through `--expect-plan-digest` to detect changed inputs. A trusted verifier can package its claims with `node scripts/sign-evidence.mjs payload.json verifier-private.pem recovery.signed.json`. Keep that key on the verifier.

The repo includes a composite GitHub Action. Pin it to a reviewed commit, set up Node 22+, and pass file paths from a trusted workflow. The workflow should run even when a plan has no relevant changes. Restrict who can modify the workflow, public key, and policy. Keep cloud credentials and the private signing key away from pull request code. [GitHub security guidance](https://docs.github.com/en/actions/reference/security/secure-use)

## AWS pilot

The read-only collector verifies the live database, cross-account copy, restore test, and destination recovery settings before signing. It uses two AWS CLI profiles and an existing restore testing plan. It can match the copy and restore jobs automatically and run a preflight without a signing key. [AWS pilot setup](docs/aws-pilot.md)

## What a decision covers

- RestoreGate compares AWS account, region, database ARN, and immutable RDS ID. It uses the object being retired, including either order of Terraform replacement.
- The signed evidence identifies the recovery point, backup and drill times, expiry, application checks, backup vault, and encryption key. A completed provider restore still needs successful application validation. A signature authenticates the issuer's claim.
- Dependency inspection is bounded to Terraform changes that touch known RDS snapshots, supported backup vaults and vault settings, and supported KMS keys or key policies. It cannot establish every dependency on AWS. Approved or successful output should be interpreted under that scope and evidence freshness.
- The CLI only reads files. It does not run Terraform, contact AWS, perform approvals, or authorize execution. Its review fingerprint correlates the exact JSON bytes, evidence, and policy. Deployments should independently validate the saved binary plan they apply.

See the [master plan](docs/master-plan.md) for the market research, threat model, evidence format, and rollout criteria.

## Development

```sh
npm test
npm run build
```

The static demo builds into `dist/`. The live local server binds to loopback. The optional [PostgreSQL restore drill](docs/master-plan.md#restore-drill) uses a separate disposable database.
