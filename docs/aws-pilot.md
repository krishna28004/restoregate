# AWS evidence pilot

The collector makes read-only AWS API calls and signs evidence for one standalone RDS PostgreSQL instance. Use an existing AWS Backup copy and completed restore test. Run the collector on a trusted verifier independent of the person or agent proposing the change.

## Prerequisites

- AWS CLI v2, Node 22+, and two AWS profiles. The source profile reads RDS instance and snapshot metadata and the AWS Backup copy job. The recovery profile reads restore, vault, recovery point, RDS snapshot, and KMS key metadata.
- A direct AWS Backup copy to a separate recovery account. The original AWS Backup RDS snapshot must still be available. The destination requires a compliance-locked vault past its grace period, a finite retention date, and an enabled customer-managed KMS key in the recovery account.
- An AWS Backup restore test for that exact copied point. Configure the validation workflow to run a read-only application query. Only trusted validation roles should be able to mark a restore successful. The collector uses the resulting AWS validation status. It does not execute the query itself.
- An Ed25519 private key kept on the verifier. Review jobs receive the public key and signed output only.

[Configure AWS restore validation](https://docs.aws.amazon.com/aws-backup/latest/devguide/restore-testing-validation.html) · [Cross-account copies](https://docs.aws.amazon.com/aws-backup/latest/devguide/create-cross-account-backup.html) · [Vault Lock](https://docs.aws.amazon.com/aws-backup/latest/devguide/vault-lock.html)

## Configure and run

Keep the configuration and trust key in a protected workflow or local directory. Example `aws-pilot.local.json`:

```json
{
  "databaseArn": "arn:aws:rds:us-east-1:123456789012:db:orders-prod",
  "vaultArn": "arn:aws:backup:us-east-1:210987654321:backup-vault:recovery",
  "restoreTestingPlanArn": "arn:aws:backup:us-east-1:210987654321:restore-testing-plan:check_orders-example_id",
  "sourceProfile": "restoregate-source",
  "recoveryProfile": "restoregate-recovery",
  "copyJobId": "replace-with-copy-job-id",
  "restoreJobId": "replace-with-restore-job-id"
}
```

```sh
node scripts/collect-aws-evidence.mjs aws-pilot.local.json verifier-private.pem evidence.local.json
node src/cli.mjs check --plan review.plan.json --evidence evidence.local.json --trust-key verifier-public.pem
```

The collector refuses to overwrite its output. The gate rejects collector observations more than one hour old alongside the existing limits on backup age and restore age. Renew the evidence by rereading AWS metadata. A new restore is only necessary when the relevant restore evidence or recovery point changes.

| AWS profile | Read actions |
| --- | --- |
| Source | `rds:DescribeDBInstances`, `rds:DescribeDBSnapshots`, `backup:DescribeCopyJob` |
| Recovery | `backup:DescribeRestoreJob`, `backup:DescribeBackupVault`, `backup:DescribeRecoveryPoint`, `rds:DescribeDBSnapshots`, `kms:DescribeKey` |

Both profiles are checked with `sts:GetCallerIdentity`. Scope permissions to the intended resources where each action supports resource-level permissions. Use trusted IAM and AWS CLI configuration, including trusted role-credential sources.

## What the collector proves

It matches the live immutable source ID to the original snapshot, follows a completed copy job to its destination, then checks that the approved restore testing plan successfully validated that destination point. It reads the original snapshot data time so copying an old snapshot today cannot make it look fresh. It checks current backup state and retention, confirms the destination snapshot and its key directly through RDS, then checks the active vault lock and key state before signing.

The observation is valid only under the configured trust boundary. An enabled key does not prove every future role can use it. A successful AWS validation status depends on what the validation workflow checks. The source and recovery permission separation must be operated outside pull request control. The implementation is exercised against modeled AWS responses, with real-account compatibility still to verify during a pilot.
