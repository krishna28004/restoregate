import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import { collectAwsEvidence } from '../src/aws-evidence.mjs';
import { callAwsCli } from '../src/aws-cli.mjs';
import { reviewPlan } from '../src/gate.mjs';
import { signEvidence } from '../src/evidence.mjs';
import { loadScenario } from '../fixtures/scenarios.mjs';

const source = '123456789012';
const recovery = '210987654321';
const region = 'us-east-1';
const db = 'arn:aws:rds:' + region + ':' + source + ':db:orders-prod';
const vault = 'arn:aws:backup:' + region + ':' + recovery + ':backup-vault:recovery';
const restorePlan = 'arn:aws:backup:' + region + ':' + recovery + ':restore-testing-plan:check-orders';
const sourceVault = 'arn:aws:backup:' + region + ':' + source + ':backup-vault:source';
const snapshot = 'arn:aws:rds:' + region + ':' + source + ':snapshot:awsbackup:original';
const copiedPoint = 'arn:aws:rds:' + region + ':' + recovery + ':snapshot:awsbackup:copied';
const key = 'arn:aws:kms:' + region + ':' + recovery + ':key/5830dfee-68ba-49c7-a57c-bec48784ef2f';
const resourceId = 'db-AAAABBBBCCCC111222333';
const asOf = new Date('2026-12-07T12:00:00Z');
const clock = () => asOf;

function fixture() {
  const config = {
    databaseArn: db, vaultArn: vault, restoreTestingPlanArn: restorePlan,
    sourceProfile: 'src', recoveryProfile: 'recovery', copyJobId: 'copy-example', restoreJobId: 'restore-example',
  };
  const responses = {
    'src sts get-caller-identity': { Account: source },
    'recovery sts get-caller-identity': { Account: recovery },
    'src rds describe-db-instances': { DBInstances: [{
      DBInstanceArn: db, Engine: 'postgres', DBInstanceIdentifier: 'orders-prod', DbiResourceId: resourceId,
    }] },
    'src backup describe-copy-job': { CopyJob: {
      CopyJobId: config.copyJobId, State: 'COMPLETED', AccountId: source, ResourceArn: db, ResourceType: 'RDS',
      SourceBackupVaultArn: sourceVault, SourceRecoveryPointArn: snapshot, DestinationBackupVaultArn: vault,
      DestinationRecoveryPointArn: copiedPoint, CompletionDate: '2026-12-07T06:00:00+00:00',
    } },
    'recovery backup describe-restore-job': {
      RestoreJobId: config.restoreJobId, RecoveryPointArn: copiedPoint, SourceResourceArn: db, ResourceType: 'RDS',
      AccountId: recovery, BackupVaultArn: vault, CreatedBy: { RestoreTestingPlanArn: restorePlan },
      Status: 'COMPLETED', ValidationStatus: 'SUCCESSFUL', CreationDate: '2026-12-07T07:00:00Z',
      CompletionDate: Date.parse('2026-12-07T08:00:00Z') / 1000,
    },
    'recovery backup describe-backup-vault': { BackupVaultArn: vault, Locked: true, LockDate: '2026-11-07T08:00:00Z' },
    'src rds describe-db-snapshots': { DBSnapshots: [{
      DBSnapshotArn: snapshot, Engine: 'postgres', DbiResourceId: resourceId, Status: 'available',
      SnapshotDatabaseTime: '2026-12-07T03:00:00Z', OriginalSnapshotCreateTime: '2026-12-07T04:00:00Z',
      SnapshotCreateTime: '2026-12-07T05:00:00Z',
    }] },
    'recovery backup describe-recovery-point': {
      RecoveryPointArn: copiedPoint, BackupVaultArn: vault, ResourceType: 'RDS', Status: 'AVAILABLE',
      IsEncrypted: true, EncryptionKeyArn: key, SourceBackupVaultArn: sourceVault,
      CalculatedLifecycle: { DeleteAt: '2027-01-07T08:00:00Z' },
    },
    'recovery rds describe-db-snapshots': { DBSnapshots: [{
      DBSnapshotArn: copiedPoint, Engine: 'postgres', Status: 'available', Encrypted: true, KmsKeyId: key,
      SourceDBSnapshotIdentifier: snapshot,
    }] },
    'recovery kms describe-key': { KeyMetadata: {
      Arn: key, AWSAccountId: recovery, Enabled: true, KeyState: 'Enabled', KeyUsage: 'ENCRYPT_DECRYPT',
      KeyManager: 'CUSTOMER', Origin: 'AWS_KMS',
    } },
  };
  const commands = [];
  const call = async command => {
    commands.push(command);
    const k = [command.profile, command.service, command.operation].join(' ');
    assert.ok(Object.hasOwn(responses, k), k);
    return responses[k];
  };
  return { config, responses, commands, call };
}

test('collector evidence is accepted by the signed gate and expires after an hour', async () => {
  const { config, call, commands } = fixture();
  const payload = await collectAwsEvidence(config, call, clock);
  assert.equal(commands.length, 10);
  assert.equal(payload.entries[0].resourceId, resourceId);
  assert.equal(payload.entries[0].backupCreatedAt, '2026-12-07T03:00:00.000Z');
  assert.equal(payload.entries[0].observedAt, asOf.toISOString());
  assert.ok(!JSON.stringify(payload).includes(config.restoreJobId));
  const { plan } = loadScenario('healthy');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const input = { planBytes: JSON.stringify(plan), evidence: signEvidence(payload, privateKey), publicKey };
  assert.equal(reviewPlan({ ...input, now: asOf }).decision, 'pass');
  const stale = reviewPlan({ ...input, now: new Date(asOf.getTime() + 3_600_001) });
  assert.deepEqual(stale.findings.map(finding => finding.code), ['AWS_OBSERVATION_STALE']);
});

for (const [label, modify, expected] of [
  ['incorrect AWS profile', (r) => { r['src sts get-caller-identity'].Account = recovery; }, 'ACCOUNT_MISMATCH'],
  ['same database name with an older immutable ID', (r) => { r['src rds describe-db-snapshots'].DBSnapshots[0].DbiResourceId = 'db-OLDER'; }, 'SNAPSHOT_MISMATCH'],
  ['copy into a different vault', (r) => { r['src backup describe-copy-job'].CopyJob.DestinationBackupVaultArn = vault + '-other'; }, 'COPY_MISMATCH'],
  ['restore of a different recovery point', (r) => { r['recovery backup describe-restore-job'].RecoveryPointArn = copiedPoint + '-other'; }, 'RESTORE_MISMATCH'],
  ['restore from a different test plan', (r) => { r['recovery backup describe-restore-job'].CreatedBy.RestoreTestingPlanArn += '-other'; }, 'RESTORE_MISMATCH'],
  ['completed restore with failed validation', (r) => { r['recovery backup describe-restore-job'].ValidationStatus = 'FAILED'; }, 'VALIDATION_NOT_SUCCESSFUL'],
  ['governance-only vault lock', (r) => { delete r['recovery backup describe-backup-vault'].LockDate; }, 'VAULT_NOT_LOCKED'],
  ['vault lock grace period', (r) => { r['recovery backup describe-backup-vault'].LockDate = '2026-12-08T00:00:00Z'; }, 'VAULT_NOT_LOCKED'],
  ['recovery point deletion', (r) => { r['recovery backup describe-recovery-point'].Status = 'DELETING'; }, 'POINT_UNAVAILABLE'],
  ['snapshot and vault evidence disagree about the encryption key', (r) => {
    r['recovery rds describe-db-snapshots'].DBSnapshots[0].KmsKeyId = key + '-other';
  }, 'POINT_UNAVAILABLE'],
  ['KMS key pending deletion', (r) => { r['recovery kms describe-key'].KeyMetadata.KeyState = 'PendingDeletion'; }, 'KEY_UNAVAILABLE'],
  ['recovery point past expiry', (r) => { r['recovery backup describe-recovery-point'].CalculatedLifecycle.DeleteAt = '2026-12-07T11:00:00Z'; }, 'TIMELINE_INVALID'],
  ['restore that started before the copy completed', (r) => { r['recovery backup describe-restore-job'].CreationDate = '2026-12-07T05:30:00Z'; }, 'TIMELINE_INVALID'],
  ['ordinary copy timestamp without source age', (r) => {
    const original = r['src rds describe-db-snapshots'].DBSnapshots[0];
    delete original.OriginalSnapshotCreateTime;
    delete original.SnapshotDatabaseTime;
  }, 'TIMESTAMP_MISSING'],
]) {
  test('collector fails closed for ' + label, async () => {
    const { config, call, responses } = fixture();
    modify(responses);
    await assert.rejects(collectAwsEvidence(config, call, clock), { code: expected });
  });
}

test('collector rejects unsafe configuration before any AWS request', async () => {
  const { config, call, commands } = fixture();
  config.sourceProfile = '--endpoint-url';
  await assert.rejects(collectAwsEvidence(config, call, clock), { code: 'CONFIG_INVALID' });
  assert.equal(commands.length, 0);
});

test('AWS CLI transport applies the region and profile and does not print raw errors', async () => {
  const input = { profile: 'src', region, service: 'sts', operation: 'get-caller-identity', args: [] };
  const ok = await callAwsCli(input, async (file, args, options) => {
    assert.equal(file, 'aws');
    assert.deepEqual(args.slice(0, 6), ['sts', 'get-caller-identity', '--profile', 'src', '--region', region]);
    assert.equal(options.env.AWS_IGNORE_CONFIGURED_ENDPOINT_URLS, 'true');
    return { stdout: '{"Account":"123456789012"}' };
  });
  assert.equal(ok.Account, source);
  await assert.rejects(callAwsCli(input, async () => { throw new Error('raw credential information'); }), error =>
    error.code === 'AWS_READ_FAILED' && !error.message.includes('credential information'));
  await assert.rejects(callAwsCli({ ...input, service: 'rds', operation: 'delete-db-instance' }), { code: 'AWS_OPERATION' });
});

function discoveryFixture() {
  const { config, call, responses, commands } = fixture();
  const named = { ...config };
  delete config.copyJobId;
  delete config.restoreJobId;
  const copy = responses['src backup describe-copy-job'].CopyJob;
  const restore = responses['recovery backup describe-restore-job'];
  responses['src backup list-copy-jobs'] = { CopyJobs: [{ ...copy }] };
  responses['recovery backup list-restore-jobs'] = { RestoreJobs: [{ ...restore }] };
  return { config, named, call, responses, commands, copy, restore };
}

test('automatic discovery joins paginated copy and restore lists on the exact recovery point', async () => {
  const { config, named, call, responses, commands, copy, restore } = discoveryFixture();
  responses['src backup list-copy-jobs'].CopyJobs.push({
    ...copy, CopyJobId: 'newest-but-untested', DestinationRecoveryPointArn: copiedPoint + '-untested',
    CompletionDate: '2026-12-07T08:40:00Z',
  });
  responses['recovery backup list-restore-jobs'] = { RestoreJobs: [{
    ...restore, RestoreJobId: 'unrelated-restore', RecoveryPointArn: copiedPoint + '-other',
  }], NextToken: 'opaque==job-list-token' };
  const payload = await collectAwsEvidence(config, async command => {
    if (command.args.includes('--starting-token=opaque==job-list-token')) {
      commands.push(command);
      return { RestoreJobs: [{ ...restore }] };
    }
    return call(command);
  }, clock);
  assert.equal(payload.entries[0].recoveryPointArn, copiedPoint);
  const copyList = commands.find(command => command.operation === 'list-copy-jobs');
  assert.ok(copyList.args.includes(db) && copyList.args.includes(vault));
  assert.ok(copyList.args.includes('2026-11-23T12:00:00.000Z'));
  const restoreList = commands.find(command => command.operation === 'list-restore-jobs');
  assert.ok(restoreList.args.includes(restorePlan));
  assert.ok(!restoreList.args.includes('--by-status'));
  assert.ok(commands.some(command => command.operation === 'describe-copy-job' && command.args.includes(named.copyJobId)));
  assert.ok(commands.some(command => command.operation === 'describe-restore-job' && command.args.includes(named.restoreJobId)));
});

test('discovery does not hide the latest failed restore behind an earlier success', async () => {
  const { config, call, responses, commands, restore } = discoveryFixture();
  const failure = { ...restore, RestoreJobId: 'more-recent-attempt', CreationDate: '2026-12-07T09:00:00Z', Status: 'FAILED' };
  responses['recovery backup list-restore-jobs'].RestoreJobs.push(failure);
  responses['recovery backup describe-restore-job'] = failure;
  await assert.rejects(collectAwsEvidence(config, call, clock), { code: 'VALIDATION_NOT_SUCCESSFUL' });
  assert.ok(commands.some(command => command.operation === 'describe-restore-job' && command.args.includes(failure.RestoreJobId)));
});

test('discovery refuses ties and never picks by AWS response order', async () => {
  const { config, call, responses, restore } = discoveryFixture();
  responses['recovery backup list-restore-jobs'].RestoreJobs.push({ ...restore, RestoreJobId: 'parallel-attempt' });
  await assert.rejects(collectAwsEvidence(config, call, clock), { code: 'DISCOVERY_AMBIGUOUS' });
});

test('discovery fails when copies and restores cannot be joined', async () => {
  const { config, call, responses, restore } = discoveryFixture();
  responses['recovery backup list-restore-jobs'].RestoreJobs = [{ ...restore, BackupVaultArn: vault + '-other' }];
  await assert.rejects(collectAwsEvidence(config, call, clock), { code: 'DISCOVERY_NO_PAIR' });
});

test('discovery refuses a previously selected copy that now describes another point', async () => {
  const { config, call, responses } = discoveryFixture();
  responses['src backup describe-copy-job'].CopyJob.DestinationRecoveryPointArn = copiedPoint + '-changed';
  await assert.rejects(collectAwsEvidence(config, call, clock), { code: 'COPY_MISMATCH' });
});

test('discovery rejects incomplete or repeating pagination', async () => {
  const { config, call, commands, copy } = discoveryFixture();
  let pages = 0;
  await assert.rejects(collectAwsEvidence(config, async command => {
    if (command.operation === 'list-copy-jobs') {
      pages += 1;
      return { CopyJobs: pages === 1 ? [copy] : [], NextToken: 'token-' + pages };
    }
    return call(command);
  }, clock), { code: 'DISCOVERY_LIMIT' });
  assert.equal(pages, 4);
  assert.ok(!commands.some(command => command.operation === 'describe-copy-job'));
  await assert.rejects(collectAwsEvidence(config, async command => {
    return command.operation === 'list-copy-jobs' ? { CopyJobs: [copy], NextToken: 'repeat' } : call(command);
  }, clock), { code: 'DISCOVERY_RESPONSE_INVALID' });
});

test('one pinned job ID is rejected before any AWS request', async () => {
  const { config, call, commands } = discoveryFixture();
  config.copyJobId = 'copy-example';
  await assert.rejects(collectAwsEvidence(config, call, clock), { code: 'CONFIG_INVALID' });
  assert.equal(commands.length, 0);
});

test('AWS CLI keeps managed pagination enabled for list operations', async () => {
  await callAwsCli({
    profile: 'src', region, service: 'backup', operation: 'list-copy-jobs',
    args: ['--page-size', '100', '--max-items', '100', '--starting-token=opaque=='],
  }, async (file, args) => {
    assert.equal(file, 'aws');
    assert.ok(args.includes('--starting-token=opaque=='));
    assert.ok(!args.includes('--no-paginate'));
    return { stdout: '{"CopyJobs":[]}' };
  });
});
