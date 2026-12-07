import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import { getScenarioReport } from '../demo/scenarios.mjs';
import { signEvidence } from '../src/evidence.mjs';
import { demoClock, loadScenario, scenarios } from '../fixtures/scenarios.mjs';
import { reviewPlan } from '../src/gate.mjs';

const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
const serialize = plan => Buffer.from(JSON.stringify(plan));
const codes = report => report.findings.map(finding => finding.code);

test('all public demo scenarios have consistent decisions, fixtures are labeled', () => {
  const outcomes = ['pass', 'block', 'block', 'block', 'block', 'block', 'pass'];
  const expected = ['RECOVERY_VERIFIED', 'VALIDATION_NOT_SUCCESSFUL', 'IDENTITY_MISMATCH',
    'RECOVERY_DEPENDENCY_CHANGED', 'PLAN_CHANGED', 'AWS_OBSERVATION_STALE', 'RECOVERY_VERIFIED'];
  for (const [index, scenario] of scenarios.entries()) {
    const report = getScenarioReport(scenario.id);
    assert.equal(report.mode, 'demo');
    assert.equal(report.decision, outcomes[index]);
    assert.ok(codes(report).includes(expected[index]), scenario.id);
  }
  const changed = getScenarioReport('changed-plan');
  assert.notEqual(changed.reviewDigest, changed.previousReviewDigest);
});

test('signed mode requires a trusted key and accepts the matching signed payload', () => {
  const { plan, payload } = loadScenario('healthy');
  const options = { planBytes: serialize(plan), now: demoClock };
  const envelope = signEvidence(payload, privateKey);
  assert.deepEqual(codes(reviewPlan(options)), ['EVIDENCE_REQUIRED']);
  assert.equal(reviewPlan({ ...options, evidence: payload, publicKey }).decision, 'block');
  const report = reviewPlan({ ...options, evidence: envelope, publicKey });
  assert.equal(report.decision, 'pass');
  assert.equal(report.mode, 'signed');
  assert.match(report.reviewDigest, /^[0-9a-f]{64}$/u);
});

test('reports separate backup freshness and restore freshness', () => {
  const { plan, payload } = loadScenario('healthy');
  const options = { planBytes: serialize(plan), now: demoClock, demo: true, evidence: payload };
  assert.ok(codes(reviewPlan({ ...options, maxBackupAgeHours: 6 })).includes('BACKUP_STALE'));
  assert.ok(codes(reviewPlan({ ...options, maxRestoreAgeHours: 5 })).includes('RESTORE_STALE'));
  assert.ok(codes(reviewPlan({ ...options, now: new Date('2027-01-06T05:00:00Z') })).includes('RECOVERY_POINT_EXPIRED'));
});

test('a same-account recovery key blocks an independent-copy claim', () => {
  const { plan, payload } = loadScenario('healthy');
  payload.entries[0].keyArn = payload.entries[0].keyArn.replace('210987654321', '123456789012');
  const report = reviewPlan({ planBytes: serialize(plan), evidence: signEvidence(payload, privateKey), publicKey, now: demoClock });
  assert.equal(report.decision, 'block');
  assert.ok(codes(report).includes('COPY_NOT_INDEPENDENT'));
});

test('invalid plans block and out-of-scope plans have a separate decision', () => {
  assert.equal(reviewPlan({ planBytes: Buffer.from('invalid'), now: demoClock }).decision, 'block');
  assert.equal(reviewPlan({
    planBytes: serialize({ format_version: '1.2', complete: true, applyable: false, errored: false }),
    now: demoClock,
  }).decision, 'out_of_scope');
});

test('output excludes unselected raw Terraform values', () => {
  const { plan, payload } = loadScenario('healthy');
  plan.resource_changes[0].change.before.password = 'private-database-password';
  const report = reviewPlan({ planBytes: serialize(plan), evidence: payload, demo: true, now: demoClock });
  assert.ok(!JSON.stringify(report).includes('private-database-password'));
});

test('a previously validated recovery point in the source account does not qualify', () => {
  const { plan, payload } = loadScenario('healthy');
  const entry = payload.entries[0];
  entry.recoveryPointArn = entry.recoveryPointArn.replace('210987654321', '123456789012');
  const report = reviewPlan({ planBytes: serialize(plan), evidence: payload, demo: true, now: demoClock });
  assert.equal(report.decision, 'block');
  assert.ok(codes(report).includes('COPY_NOT_INDEPENDENT'));
});

test('deleting the verified recovery snapshot in the same plan blocks review', () => {
  const { plan, payload } = loadScenario('healthy');
  const entry = payload.entries[0];
  plan.resource_changes.push({
    address: 'aws_db_snapshot.recovery',
    mode: 'managed',
    type: 'aws_db_snapshot',
    provider_name: 'registry.terraform.io/hashicorp/aws',
    change: { actions: ['delete'], before: { db_snapshot_arn: entry.recoveryPointArn }, after: null },
  });
  const report = reviewPlan({ planBytes: serialize(plan), evidence: payload, demo: true, now: demoClock });
  assert.equal(report.decision, 'block');
  const finding = report.findings.find(item => item.code === 'RECOVERY_DEPENDENCY_CHANGED');
  assert.deepEqual(finding.dependency, {
    address: 'aws_db_snapshot.recovery', kind: 'snapshot', arn: entry.recoveryPointArn,
  });
});

test('a vault change with only a matching name is attributed but remains uncertain', () => {
  const { plan, payload } = loadScenario('healthy');
  plan.resource_changes.push({
    address: 'aws_backup_vault_policy.recovery',
    mode: 'managed',
    type: 'aws_backup_vault_policy',
    provider_name: 'registry.terraform.io/hashicorp/aws',
    change: { actions: ['update'], before: { backup_vault_name: 'recovery' }, after: {} },
  });
  const report = reviewPlan({ planBytes: serialize(plan), evidence: payload, demo: true, now: demoClock });
  assert.equal(report.decision, 'block');
  const finding = report.findings.find(item => item.code === 'RECOVERY_DEPENDENCY_UNKNOWN');
  assert.deepEqual(finding.dependency, { address: 'aws_backup_vault_policy.recovery', kind: 'vault' });
});

test('review fingerprints distinguish an earlier pass from a later block', () => {
  const { plan, payload } = loadScenario('healthy');
  const options = { planBytes: serialize(plan), evidence: payload, demo: true };
  const earlier = reviewPlan({ ...options, now: demoClock });
  const later = reviewPlan({ ...options, now: new Date('2026-12-09T12:00:00Z') });
  assert.equal(earlier.planDigest, later.planDigest);
  assert.equal(earlier.decision, 'pass');
  assert.equal(later.decision, 'block');
  assert.notEqual(earlier.reviewDigest, later.reviewDigest);
});

test('a live observation policy blocks otherwise valid signed evidence with no current AWS observation', () => {
  const { plan, payload } = loadScenario('healthy');
  const options = { planBytes: serialize(plan), publicKey, now: demoClock, requireAwsObservation: true };
  const unobserved = reviewPlan({ ...options, evidence: signEvidence(payload, privateKey) });
  assert.equal(unobserved.decision, 'block');
  assert.ok(codes(unobserved).includes('AWS_OBSERVATION_REQUIRED'));
  payload.entries[0].observedAt = '2026-12-07T11:55:00Z';
  const observed = reviewPlan({ ...options, evidence: signEvidence(payload, privateKey) });
  assert.equal(observed.decision, 'pass');
  assert.equal(observed.policy.requireAwsObservation, true);
});

test('early decisions have fingerprints that cover outcome, policy, and reported details', () => {
  const { plan } = loadScenario('healthy');
  const options = { planBytes: serialize(plan), now: demoClock };
  const blocked = reviewPlan(options);
  const explicit = reviewPlan({ ...options, requireAwsObservation: true });
  const invalid = reviewPlan({ ...options, planBytes: Buffer.from('invalid') });
  const other = reviewPlan({ ...options, planBytes: serialize({ format_version: '1.2', complete: true, applyable: false }) });
  for (const report of [blocked, explicit, invalid, other]) assert.match(report.reviewDigest, /^[0-9a-f]{64}$/u);
  assert.equal(blocked.reviewDigest, reviewPlan(options).reviewDigest);
  assert.notEqual(blocked.reviewDigest, explicit.reviewDigest);
  assert.equal(other.decision, 'out_of_scope');
});

function dependencyChange(type, before, action = 'update', after = before) {
  return {
    address: type + '.audit', mode: 'managed', type,
    provider_name: 'registry.terraform.io/hashicorp/aws',
    change: { actions: [action], before, after },
  };
}

test('changing more than one recovery dependency reports each matched change', () => {
  const { plan, payload } = loadScenario('recovery-key-removed');
  plan.resource_changes.push(dependencyChange('aws_backup_vault', { arn: payload.entries[0].vaultArn }));
  const report = reviewPlan({ planBytes: serialize(plan), evidence: payload, demo: true, now: demoClock });
  assert.equal(report.decision, 'block');
  const affected = report.findings.filter(item => item.code === 'RECOVERY_DEPENDENCY_CHANGED');
  assert.deepEqual(affected.map(item => item.dependency.kind).sort(), ['key', 'vault']);
  assert.ok(affected.every(item => item.targetResourceId === payload.entries[0].resourceId));
});

test('standalone recovery key or vault policy creation cannot bypass the dependency gate', () => {
  for (const [type, attribute, field] of [
    ['aws_kms_key_policy', 'key_id', 'keyArn'],
    ['aws_backup_vault_policy', 'backup_vault_name', 'vaultArn'],
  ]) {
    const { plan, payload } = loadScenario('healthy');
    const value = payload.entries[0][field];
    const after = attribute === 'backup_vault_name'
      ? { backup_vault_arn: value, [attribute]: value.split(':').at(-1), policy: '{}' }
      : { [attribute]: value, policy: '{}' };
    plan.resource_changes.push(dependencyChange(type, null, 'create', after));
    const report = reviewPlan({ planBytes: serialize(plan), evidence: payload, demo: true, now: demoClock });
    assert.equal(report.decision, 'block', type);
    assert.ok(report.findings.some(item => item.code.startsWith('RECOVERY_DEPENDENCY_') &&
      item.dependency.address === type + '.audit'));
  }
});

test('records the tested fallback and its earlier freshness deadline', () => {
  const report = getScenarioReport('fallback-recovery');
  assert.equal(report.decision, 'pass');
  assert.equal(report.recoveryOptionsComplete, true);
  const [fallback, primary] = report.recoveryOptions;
  assert.equal(fallback.decision, 'pass');
  assert.match(fallback.recoveryPointArn, /restoregate-fallback$/u);
  assert.equal(fallback.expiresAt, '2026-12-07T12:30:00.001Z');
  assert.equal(primary.decision, 'block');
  assert.deepEqual(primary.blockers, ['RECOVERY_DEPENDENCY_CHANGED']);
});
