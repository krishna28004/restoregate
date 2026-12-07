import { parseEvidencePayload } from './evidence.mjs';
import { discoverAwsJobs, isAwsIdentifier } from './aws-discovery.mjs';

const partition = 'aws(?:-[a-z0-9]+)*';
const region = '[a-z]{2,4}(?:-[a-z0-9]+)+-[0-9]+';
const prefix = '^arn:(' + partition + '):';
const scope = ':(' + region + '):([0-9]{12}):';
const expressions = {
  database: new RegExp(prefix + 'rds' + scope + 'db:([a-z][a-z0-9-]{0,62})$'),
  vault: new RegExp(prefix + 'backup' + scope + 'backup-vault:([A-Za-z0-9_-]{2,50})$'),
  restorePlan: new RegExp(prefix + 'backup' + scope + 'restore-testing-plan:([A-Za-z0-9_-]{1,128})$'),
  snapshot: new RegExp(prefix + 'rds' + scope + 'snapshot:(awsbackup:[A-Za-z0-9][A-Za-z0-9._-]{0,255})$'),
  key: new RegExp(prefix + 'kms' + scope + 'key/([a-f0-9-]{36}|mrk-[a-f0-9]{32})$'),
};
const available = new Set(['AVAILABLE', 'COMPLETED']);

function reject(code, message) {
  throw Object.assign(new Error(message), { code });
}

function parseArn(value, kind, errorCode = 'CONFIG_INVALID') {
  const match = typeof value === 'string' && !/[\s\u0000-\u001f]/u.test(value) && expressions[kind].exec(value);
  if (!match) reject(errorCode, 'Expected a valid AWS ' + kind + ' ARN for a supported resource.');
  const [, partition, region, account, name] = match;
  return { arn: value, partition, region, account, name };
}

function sameScope(a, b) {
  return a.account === b.account && a.region === b.region && a.partition === b.partition;
}

function timestamp(value, label) {
  const millis = typeof value === 'number' ? value * 1000 :
    typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/u.test(value)
      ? Date.parse(value) : NaN;
  if (!Number.isFinite(millis) || millis <= 0 || millis > 253402300799999) {
    reject('TIMESTAMP_MISSING', 'AWS did not return a supported timestamp for ' + label + '.');
  }
  return millis;
}

function readOptions(config) {
  const required = ['databaseArn', 'vaultArn', 'restoreTestingPlanArn', 'sourceProfile', 'recoveryProfile'];
  const jobFields = ['copyJobId', 'restoreJobId'];
  if (!config || typeof config !== 'object' || Array.isArray(config) ||
      !required.every(key => Object.hasOwn(config, key)) ||
      Object.keys(config).some(key => !required.includes(key) && !jobFields.includes(key))) {
    reject('CONFIG_INVALID', 'Supply the collector configuration fields shown in the pilot guide.');
  }
  const pinned = jobFields.filter(key => Object.hasOwn(config, key));
  if (pinned.length === 1) reject('CONFIG_INVALID', 'Pin both job IDs, or omit both for automatic discovery.');
  for (const key of ['sourceProfile', 'recoveryProfile', ...pinned]) {
    if (!isAwsIdentifier(config[key])) reject('CONFIG_INVALID', 'Use a valid AWS profile or job ID in ' + key + '.');
  }
  const db = parseArn(config.databaseArn, 'database');
  const vault = parseArn(config.vaultArn, 'vault');
  const plan = parseArn(config.restoreTestingPlanArn, 'restorePlan');
  if (db.account === vault.account || db.partition !== vault.partition || !sameScope(vault, plan)) {
    reject('CONFIG_INVALID', 'Use a separate recovery account in the same partition and a restore plan in the vault’s account and region.');
  }
  return { db, vault, plan };
}

/** Collect one direct RDS copy using an injected read-only AWS command transport. */
export async function collectAwsEvidence(config, call, clock = () => new Date()) {
  const observedAt = clock().getTime();
  if (!Number.isFinite(observedAt)) reject('CONFIG_INVALID', 'The verifier clock is invalid.');
  const { db, vault, plan } = readOptions(config);
  const source = (service, operation, args = []) =>
    call({ profile: config.sourceProfile, region: db.region, service, operation, args });
  const recovery = (service, operation, args = []) =>
    call({ profile: config.recoveryProfile, region: vault.region, service, operation, args });
  const [sourceIdentity, recoveryIdentity] = await Promise.all([
    source('sts', 'get-caller-identity'),
    recovery('sts', 'get-caller-identity'),
  ]);
  if (sourceIdentity?.Account !== db.account || recoveryIdentity?.Account !== vault.account) {
    reject('ACCOUNT_MISMATCH', 'The configured AWS profiles did not resolve to the expected accounts.');
  }

  const jobs = config.copyJobId
    ? { copyJobId: config.copyJobId, restoreJobId: config.restoreJobId }
    : await discoverAwsJobs({ source, recovery, db, vault, plan, observedAt });
  const [instances, copyResponse, restore, vaultMetadata] = await Promise.all([
    source('rds', 'describe-db-instances', ['--db-instance-identifier', db.name]),
    source('backup', 'describe-copy-job', ['--copy-job-id', jobs.copyJobId]),
    recovery('backup', 'describe-restore-job', ['--restore-job-id', jobs.restoreJobId]),
    recovery('backup', 'describe-backup-vault', ['--backup-vault-name', vault.name]),
  ]);

  const instance = instances?.DBInstances?.length === 1 ? instances.DBInstances[0] : null;
  if (instance?.DBInstanceArn !== db.arn || instance.Engine !== 'postgres' ||
      instance.DBInstanceIdentifier !== db.name || instance.DBClusterIdentifier || instance.ReadReplicaSourceDBInstanceIdentifier ||
      instance.ReadReplicaDBInstanceIdentifiers?.length || !/^db-[A-Z0-9]{1,63}$/u.test(instance.DbiResourceId ?? '')) {
    reject('DATABASE_MISMATCH', 'The source is not the expected standalone PostgreSQL instance.');
  }

  const copy = copyResponse?.CopyJob;
  if (copy?.CopyJobId !== jobs.copyJobId || copy.State !== 'COMPLETED' || copy.AccountId !== db.account ||
      copy.ResourceArn !== db.arn || copy.ResourceType !== 'RDS' || copy.DestinationBackupVaultArn !== vault.arn) {
    reject('COPY_MISMATCH', 'The copy job did not establish a completed copy from this database into the configured vault.');
  }
  const sourceSnapshot = parseArn(copy.SourceRecoveryPointArn, 'snapshot', 'COPY_MISMATCH');
  const destination = parseArn(copy.DestinationRecoveryPointArn, 'snapshot', 'COPY_MISMATCH');
  const sourceVault = parseArn(copy.SourceBackupVaultArn, 'vault', 'COPY_MISMATCH');
  if (!sameScope(sourceSnapshot, db) || !sameScope(sourceVault, db) || !sameScope(destination, vault) ||
      (jobs.discoveredPointArn && destination.arn !== jobs.discoveredPointArn)) {
    reject('COPY_MISMATCH', 'The recovery point lineage does not match the configured accounts and regions.');
  }

  if (restore?.RestoreJobId !== jobs.restoreJobId || restore.AccountId !== vault.account ||
      restore.BackupVaultArn !== vault.arn || restore.RecoveryPointArn !== destination.arn ||
      restore.ResourceType !== 'RDS' || restore.CreatedBy?.RestoreTestingPlanArn !== plan.arn ||
      (restore.SourceResourceArn && restore.SourceResourceArn !== db.arn)) {
    reject('RESTORE_MISMATCH', 'The restore did not come from the expected plan, vault and exact copied recovery point.');
  }
  if (restore.Status !== 'COMPLETED' || restore.ValidationStatus !== 'SUCCESSFUL') {
    reject('VALIDATION_NOT_SUCCESSFUL', 'The restore job must finish and report successful validation.');
  }
  if (vaultMetadata?.BackupVaultArn !== vault.arn || vaultMetadata.Locked !== true || vaultMetadata.LockDate == null ||
      timestamp(vaultMetadata.LockDate, 'vault lock') > observedAt) {
    reject('VAULT_NOT_LOCKED', 'The destination vault must have an active compliance lock past its grace period.');
  }

  const [snapshots, point, copies] = await Promise.all([
    source('rds', 'describe-db-snapshots', ['--db-snapshot-identifier', sourceSnapshot.name, '--snapshot-type', 'awsbackup']),
    recovery('backup', 'describe-recovery-point', ['--backup-vault-name', vault.name, '--recovery-point-arn', destination.arn]),
    recovery('rds', 'describe-db-snapshots', ['--db-snapshot-identifier', destination.name, '--snapshot-type', 'awsbackup']),
  ]);
  const snapshot = snapshots?.DBSnapshots?.length === 1 ? snapshots.DBSnapshots[0] : null;
  if (snapshot?.DBSnapshotArn !== sourceSnapshot.arn || snapshot.Engine !== 'postgres' ||
      snapshot.DbiResourceId !== instance.DbiResourceId || snapshot.Status !== 'available') {
    reject('SNAPSHOT_MISMATCH', 'The original snapshot could not be matched to the live immutable database ID.');
  }
  if (point?.RecoveryPointArn !== destination.arn || point.BackupVaultArn !== vault.arn ||
      point.ResourceType !== 'RDS' || !available.has(point.Status) || point.IsEncrypted !== true ||
      (point.SourceBackupVaultArn && point.SourceBackupVaultArn !== sourceVault.arn)) {
    reject('POINT_UNAVAILABLE', 'The copied point is unavailable, unencrypted or inconsistent with the copy job.');
  }

  const destinationSnapshot = copies?.DBSnapshots?.length === 1 ? copies.DBSnapshots[0] : null;
  if (destinationSnapshot?.DBSnapshotArn !== destination.arn || destinationSnapshot.Engine !== 'postgres' ||
      destinationSnapshot.Status !== 'available' || destinationSnapshot.Encrypted !== true ||
      destinationSnapshot.KmsKeyId !== point.EncryptionKeyArn ||
      (destinationSnapshot.SourceDBSnapshotIdentifier && destinationSnapshot.SourceDBSnapshotIdentifier !== sourceSnapshot.arn)) {
    reject('POINT_UNAVAILABLE', 'RDS could not confirm availability, lineage and encryption for the destination snapshot.');
  }

  const key = parseArn(point.EncryptionKeyArn, 'key', 'KEY_UNAVAILABLE');
  if (!sameScope(key, vault)) reject('KEY_UNAVAILABLE', 'The recovery point key is outside the recovery account or region.');
  const { KeyMetadata: metadata } = (await recovery('kms', 'describe-key', ['--key-id', key.arn])) ?? {};
  if (metadata?.Arn !== key.arn || metadata.AWSAccountId !== vault.account || metadata.Enabled !== true ||
      metadata.KeyState !== 'Enabled' || metadata.KeyUsage !== 'ENCRYPT_DECRYPT' || metadata.KeyManager !== 'CUSTOMER' ||
      metadata.Origin !== 'AWS_KMS') {
    reject('KEY_UNAVAILABLE', 'The copy requires an enabled customer-managed AWS KMS encryption key in the recovery account.');
  }

  const dataDates = [snapshot.SnapshotDatabaseTime, snapshot.OriginalSnapshotCreateTime].filter(value => value != null);
  if (!dataDates.length) reject('TIMESTAMP_MISSING', 'The source snapshot must expose its original data time.');
  const backup = Math.min(...dataDates.map(value => timestamp(value, 'original snapshot')));
  const copied = timestamp(copy.CompletionDate, 'copy completion');
  const restoreStarted = timestamp(restore.CreationDate, 'restore start');
  const restored = timestamp(restore.CompletionDate, 'restore completion');
  const expiry = timestamp(point.CalculatedLifecycle?.DeleteAt, 'recovery point expiry');
  if (backup > copied || copied > restoreStarted || restoreStarted > restored || restored > observedAt || expiry <= observedAt) {
    reject('TIMELINE_INVALID', 'The backup, copy, tested restore and expiry have an inconsistent timeline.');
  }

  return parseEvidencePayload({ version: 1, entries: [{
    databaseArn: db.arn, resourceId: instance.DbiResourceId, recoveryPointArn: destination.arn,
    backupCreatedAt: new Date(backup).toISOString(), restoreCompletedAt: new Date(restored).toISOString(),
    backupExpiresAt: new Date(expiry).toISOString(), observedAt: new Date(observedAt).toISOString(),
    restoreStatus: 'COMPLETED', validationStatus: 'SUCCESSFUL', copyStatus: 'INDEPENDENT',
    vaultArn: vault.arn, keyArn: key.arn,
    checks: [{ name: 'Configured AWS Backup restore test reported successful validation', passed: true }],
  }] });
}
