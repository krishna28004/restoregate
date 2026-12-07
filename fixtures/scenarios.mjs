const source = '123456789012';
const recovery = '210987654321';
const region = 'us-east-1';
const databaseArn = 'arn:aws:rds:' + region + ':' + source + ':db:orders-prod';
const vaultArn = 'arn:aws:backup:' + region + ':' + recovery + ':backup-vault:recovery';
const keyId = '5830dfee-68ba-49c7-a57c-bec48784ef2f';
const keyArn = 'arn:aws:kms:' + region + ':' + recovery + ':key/' + keyId;

export const demoClock = new Date('2026-12-07T12:00:00Z');
export const scenarios = [
  { id: 'healthy', label: 'Verified recovery', description: 'The exact target has a recent restore drill and an independent copy.' },
  { id: 'no-validation', label: 'Backup only', description: 'The restore completed but no application check was attested.' },
  { id: 'identity-swapped', label: 'Same name, different database', description: 'A replacement reused orders-prod. Previous evidence covers the old database.' },
  { id: 'recovery-key-removed', label: 'Recovery key removed', description: 'The same plan schedules removal of the key used by the recovery copy.' },
  { id: 'changed-plan', label: 'Plan changed', description: 'A prior review fingerprint cannot be reused after plan bytes change.' },
  { id: 'stale-aws-observation', label: 'AWS evidence expired', description: 'The restore passed, but AWS has not been checked recently enough.' },
  { id: 'fallback-recovery', label: 'One tested fallback survives', description: 'The plan changes the primary key. Rehearse losing the alternate key or waiting until the evidence expires.' },
];

export function loadScenario(id) {
  if (!scenarios.some(scenario => scenario.id === id)) throw new Error('Unknown demo scenario.');
  const plan = {
    format_version: '1.2', terraform_version: '1.13.0', complete: true, applyable: true, errored: false,
    resource_changes: [{
      address: 'aws_db_instance.orders', mode: 'managed', type: 'aws_db_instance',
      provider_name: 'registry.terraform.io/hashicorp/aws',
      change: {
        actions: ['delete'],
        before: {
          identifier: 'orders-prod', engine: 'postgres', arn: databaseArn,
          resource_id: id === 'identity-swapped' ? 'db-CCCCCDDDEEE111222333' : 'db-AAAABBBBCCCC111222333',
        },
        after: null,
      },
    }],
  };
  if (id === 'recovery-key-removed' || id === 'fallback-recovery') {
    plan.resource_changes.push({
      address: 'aws_kms_key.recovery', mode: 'managed', type: 'aws_kms_key',
      provider_name: 'registry.terraform.io/hashicorp/aws',
      change: { actions: ['delete'], before: { arn: keyArn, key_id: keyId }, after: null },
    });
  }
  if (id === 'changed-plan') {
    plan.resource_changes.push({
      address: 'aws_cloudwatch_log_group.retired_app', mode: 'managed', type: 'aws_cloudwatch_log_group',
      provider_name: 'registry.terraform.io/hashicorp/aws',
      change: { actions: ['delete'], before: {}, after: null },
    });
  }
  const entry = {
    databaseArn, resourceId: 'db-AAAABBBBCCCC111222333',
    recoveryPointArn: 'arn:aws:rds:' + region + ':' + recovery + ':snapshot:restoregate-demo',
    backupCreatedAt: '2026-12-07T05:00:00Z', restoreCompletedAt: '2026-12-07T06:10:00Z',
    backupExpiresAt: '2027-01-06T05:00:00Z', restoreStatus: 'COMPLETED',
    validationStatus: id === 'no-validation' ? 'NOT_VALIDATED' : 'SUCCESSFUL',
    copyStatus: 'INDEPENDENT', vaultArn, keyArn,
    ...(id === 'stale-aws-observation' ? { observedAt: '2026-12-07T10:45:00Z' } : {}),
    checks: id === 'no-validation' ? [] : [
      { name: 'PostgreSQL accepted connections', passed: true },
      { name: 'Sample orders were available', passed: true },
    ],
  };
  const entries = [entry];
  if (id === 'fallback-recovery') {
    entries.push({
      ...entry,
      recoveryPointArn: 'arn:aws:rds:' + region + ':' + recovery + ':snapshot:restoregate-fallback',
      vaultArn: 'arn:aws:backup:' + region + ':' + recovery + ':backup-vault:alternate',
      keyArn: 'arn:aws:kms:' + region + ':' + recovery + ':key/5f378baf-9fa7-4d2e-b76e-784d3ecfc60f',
      backupCreatedAt: '2026-12-07T10:00:00Z', restoreCompletedAt: '2026-12-07T11:20:00Z',
      observedAt: '2026-12-07T11:30:00Z',
    });
  }
  return { plan, payload: { version: 1, entries } };
}
