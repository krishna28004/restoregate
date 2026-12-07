import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getScenarioReport } from '../demo/scenarios.mjs';
import { scenarios } from '../fixtures/scenarios.mjs';
import { maxReportBytes, normalizeReviewReport, projectRecoveryOptions, readReviewFile } from '../demo/report.mjs';

const fileOf = value => new Blob([JSON.stringify(value)]);

test('local report files accept every built-in report and an older v1 dependency finding', async () => {
  for (const { id } of scenarios) {
    const original = getScenarioReport(id);
    const report = await readReviewFile(fileOf(original));
    assert.equal(report.decision, original.decision, id);
    assert.equal(report.planDigest, original.planDigest, id);
  }
  const { findings, ...review } = getScenarioReport('recovery-key-removed');
  const legacy = findings.map(({ dependency, ...item }) => item);
  const report = await readReviewFile(fileOf({ ...review, findings: legacy }));
  assert.equal(report.decision, 'block');
  assert.equal(report.findings[0].dependency, undefined);
});

test('import preserves the recovery dependency used to explain a blocked review', async () => {
  const result = await readReviewFile(fileOf(getScenarioReport('recovery-key-removed')));
  const dependency = result.findings.find(item => item.code === 'RECOVERY_DEPENDENCY_CHANGED').dependency;
  assert.equal(dependency.kind, 'key');
  assert.equal(dependency.address, 'aws_kms_key.recovery');
  assert.equal(dependency.arn, result.evidence[0].keyArn);
});

test('local file import rejects plans, evidence envelopes, malformed reports and invalid UTF-8', async () => {
  const viable = getScenarioReport('healthy');
  for (const data of [
    { format_version: '1.2', resource_changes: [] },
    { payload: 'base64', signature: 'base64' },
    { ...viable, format_version: '1.2' },
    { ...viable, schemaVersion: 2 },
    { ...viable, decision: '__proto__' },
    { ...viable, findings: [{ code: 'BAD', message: 'first\nsecond' }] },
    { ...viable, evaluatedAt: '2026-11-31T12:00:00Z' },
    { ...viable, targets: Array.from({ length: 201 }, () => viable.targets[0]) },
  ]) {
    await assert.rejects(readReviewFile(fileOf(data)), /RestoreGate JSON report/u);
  }
  await assert.rejects(readReviewFile(new Blob(['{'])), /UTF-8 JSON/u);
  await assert.rejects(readReviewFile(new Blob([Uint8Array.of(0xff)])), /UTF-8 JSON/u);
});

test('oversized files are rejected before reading bytes', async () => {
  await assert.rejects(readReviewFile({
    size: maxReportBytes + 1,
    arrayBuffer() { assert.fail('Large input should not be read.'); },
  }), /2 MB/u);
});

test('normalization keeps only viewer fields from an imported file', () => {
  const initial = getScenarioReport('healthy');
  initial.privateNote = 'not a report field';
  initial.targets[0].password = 'not report data';
  initial.evidence[0].checks[0].logs = 'not a check field';
  const report = normalizeReviewReport(initial);
  assert.ok(!JSON.stringify(report).includes('not report data'));
  assert.ok(!JSON.stringify(report).includes('not a report field'));
  assert.ok(!JSON.stringify(report).includes('not a check field'));
});

test('rehearsal shows a remaining alternate until its own key fails or proof expires', async () => {
  const report = await readReviewFile(fileOf(getScenarioReport('fallback-recovery')));
  const [fallback, primary] = report.recoveryOptions;
  assert.equal(projectRecoveryOptions(report).status, 'paths_remain');
  assert.equal(projectRecoveryOptions(report, { failedDependency: primary.keyArn }).status, 'paths_remain');
  const simulated = projectRecoveryOptions(report, { failedDependency: fallback.keyArn });
  assert.equal(simulated.status, 'no_path');
  assert.deepEqual(simulated.targets[0].options[0].projectedBlockers, ['SIMULATED_DEPENDENCY_FAILURE']);
  assert.equal(projectRecoveryOptions(report, { afterMinutes: 30 }).status, 'paths_remain');
  assert.equal(projectRecoveryOptions(report, { afterMinutes: 31 }).status, 'no_path');
  assert.equal(report.decision, 'pass');
});

test('rehearsal accounts for shared dependencies and same-address distinct database IDs', () => {
  const report = normalizeReviewReport(getScenarioReport('fallback-recovery'));
  const [first, second] = report.recoveryOptions;
  second.vaultArn = first.vaultArn;
  second.blockers = [];
  second.decision = 'pass';
  assert.equal(projectRecoveryOptions(report, { failedDependency: first.vaultArn }).status, 'no_path');
  report.targets.push({ ...report.targets[0], resourceId: 'db-OTHER' });
  const perTarget = projectRecoveryOptions(report);
  assert.equal(perTarget.status, 'no_path');
  assert.deepEqual(perTarget.targets[1].options, []);
});

test('incomplete reports and legacy reports cannot be used to rehearse', () => {
  const report = normalizeReviewReport(getScenarioReport('fallback-recovery'));
  assert.equal(projectRecoveryOptions({ ...report, recoveryOptionsComplete: false }).status, 'unavailable');
  assert.equal(projectRecoveryOptions({ ...report, recoveryOptions: undefined }).status, 'unavailable');
  assert.throws(() => projectRecoveryOptions(report, { afterMinutes: -1 }), /whole number/u);
});
