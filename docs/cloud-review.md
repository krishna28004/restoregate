<img src="../demo/brand/logo.png" width="76" height="76" alt="RestoreGate logo" align="right">

# Cloud recovery review

[![CI](https://github.com/krishna28004/restoregate/actions/workflows/ci.yml/badge.svg)](https://github.com/krishna28004/restoregate/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/krishna28004/restoregate?include_prereleases)](https://github.com/krishna28004/restoregate/releases)
[![MIT license](https://img.shields.io/badge/license-MIT-blue)](../LICENSE)

RestoreGate reviews Terraform plans that delete or replace an AWS RDS PostgreSQL instance. It matches the exact database to signed restore evidence and checks whether the same change modifies its recovery point, vault, or encryption key.

## Try the viewer

With Node.js 22 or newer, run the following from the repository folder.

```sh
npm run demo
```

Open [localhost:4175](http://127.0.0.1:4175) and select **One tested fallback survives**. The plan blocks the first tested path, while a fallback remains eligible. Use **Recovery rehearsal** to simulate losing the fallback key or waiting until its evidence expires. To inspect a real check, choose **Open report** and select an exported RestoreGate JSON report up to 2 MB. The viewer keeps the selected report in memory and displays its recorded result. Rehearsal only models additional failure and time effects on the options recorded by the gate. It keeps the original plan verdict and never promotes a recorded blocked path.

![RestoreGate rehearsing a surviving fallback after a planned key change](restoregate-preview.png)

## Review a plan

Generate the JSON on a trusted runner from a Terraform saved plan. Use a Terraform version that emits the explicit `complete` flag. Terraform JSON can contain credentials and private resource data. Keep it off public issue threads and artifact uploads. [Terraform JSON format](https://developer.hashicorp.com/terraform/internals/json-format) · [terraform show](https://developer.hashicorp.com/terraform/cli/commands/show)

Use Bash or PowerShell 7.4+ for the redirection below. Older Windows PowerShell can write UTF-16 instead of the UTF-8 JSON that RestoreGate expects. Preserve the exported bytes when using `--expect-plan-digest`; do not reformat or re-encode the plan before checking it. [PowerShell redirection](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_redirection)

```sh
terraform show -json change.tfplan > review.plan.json
node src/cli.mjs check --plan review.plan.json --report-file result.report.json
```

To pass a destructive review, provide signed evidence and its trusted Ed25519 public key. Add `--require-aws-observation` when you require the evidence to include a cloud observation from the last hour.

```sh
node src/cli.mjs check --plan review.plan.json --evidence recovery.signed.json --trust-key verifier.pem --require-aws-observation --report-file verified.report.json
```

| Exit | Meaning |
| --- | --- |
| 0 | The covered change passed, or the plan had no covered destructive database changes. Read `decision` to distinguish the two. |
| 1 | The command could not run or save its report. Check paths and options, and use a new report filename. |
| 2 | RestoreGate blocked the plan. The report includes the findings. |

`--report-file` saves either outcome and refuses to overwrite an existing file. `--expect-plan-digest SHA256` detects changed plan JSON bytes. Review fingerprints identify a recorded evaluation and do not authorize Terraform execution.

### GitHub Actions

Run on a trusted job that controls the saved plan, action version, verifier key, and evidence paths. Restrict who can edit that job and keep AWS credentials and private keys away from pull request code. Start in advisory mode and make the check required after validating coverage on your own repo. [GitHub Actions security](https://docs.github.com/en/actions/reference/security/secure-use)

```yaml
- uses: krishna28004/restoregate@v0.7.0
  with:
    plan: ${{ runner.temp }}/review.plan.json
    evidence: ${{ runner.temp }}/recovery.signed.json
    trust-key: ${{ runner.temp }}/verifier.pem
    require-aws-observation: 'true'
    report-file: ${{ runner.temp }}/review.report.json
```

Set up Node 22+ first. Pin the action to the reviewed commit when you enforce the check. The Action writes a step summary and can retain a blocked report on the runner. Export that report only through an access appropriate to the organization, since it includes resource identities.

## AWS pilot

The read-only collector selects matching copy and restore jobs or accepts a pinned pair. Run its preflight before configuring signing. See the [AWS pilot guide](aws-pilot.md) for the two profiles, restore requirements, and permissions.

## Scope and maintenance

- Coverage includes standalone RDS PostgreSQL deletion and replacement, plus recognized changes to its snapshot, backup vault, and KMS key. RestoreGate cannot establish safety for changes outside that scope.
- Review JSON is derived from a trusted runner’s saved plan. The gate evaluates the evidence signature and policy. The local viewer displays an existing result. Use the CLI for a fresh decision.
- The AWS collector has simulated API test coverage. Live AWS pilot verification remains open. CI includes a real PostgreSQL dump and restore drill with synthetic data.

[Architecture and roadmap](master-plan.md) · [Product direction and validation goals](product-direction.md) · [Project review](project-review.md) · [Changelog](../CHANGELOG.md) · [Contributing](../CONTRIBUTING.md) · [Security](../SECURITY.md)
