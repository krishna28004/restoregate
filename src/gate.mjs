import { createHash } from 'node:crypto';
import { inspectPlan } from './plan.mjs';
import { parseEvidencePayload, verifyEvidence } from './evidence.mjs';

const HOUR = 3_600_000;
const MAX_REPORTED_OPTIONS = 512;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

const messages = {
  INVALID_PLAN: 'Supply valid Terraform plan JSON.',
  PLAN_CHANGED: 'The plan no longer matches the reviewed fingerprint. Inspect the new plan.' ,
  UNSUPPORTED_PLAN_FORMAT: 'The Terraform plan format is unsupported.',
  INCOMPLETE_PLAN: 'A complete, successful Terraform plan is required.',
  UNSUPPORTED_ACTION_INVOCATION: 'The plan invokes an action whose effect is unknown.',
  MALFORMED_RESOURCE_CHANGE: 'The plan contains a malformed resource change.',
  UNSUPPORTED_RESOURCE_ACTION: 'The plan contains an action whose effect is unknown.',
  UNSUPPORTED_DATABASE_CHANGE: 'The database change is outside this check’s supported coverage.',
  INVALID_TARGET_IDENTITY: 'The exact AWS database identity could not be determined.',
  EVIDENCE_REQUIRED: 'Provide signed restore evidence and a trusted public key.',
  EVIDENCE_FORMAT: 'The signed evidence envelope is malformed.',
  EVIDENCE_KEY: 'The verifier key must be a valid Ed25519 public key.',
  EVIDENCE_SIGNATURE: 'The evidence signature did not verify against the trusted key.',
  EVIDENCE_SCHEMA: 'The evidence payload does not match the supported schema.',
  NO_RECOVERY_POINT: 'No recovery point was supplied for this database.',
  IDENTITY_MISMATCH: 'Evidence refers to a different immutable database ID.',
  RECOVERY_CLOCK_INVALID: 'Recovery evidence has inconsistent or future timestamps.',
  RECOVERY_POINT_EXPIRED: 'The tested recovery point has expired.',
  BACKUP_STALE: 'The tested recovery point exceeds the allowed backup age.',
  RESTORE_STALE: 'The restore drill exceeds the allowed verification age.',
  AWS_OBSERVATION_REQUIRED: 'This review requires a recent AWS recovery observation.',
  AWS_OBSERVATION_STALE: 'The AWS recovery observation is more than one hour old. Collect fresh evidence.',
  RESTORE_NOT_COMPLETED: 'The recovery point has no completed restore drill.',
  VALIDATION_NOT_SUCCESSFUL: 'The restored database has no successful application validation.',
  COPY_NOT_INDEPENDENT: 'Independent recovery storage has not been attested.',
  RECOVERY_DEPENDENCY_CHANGED: 'This plan changes a dependency of the tested recovery path.',
  RECOVERY_DEPENDENCY_UNKNOWN: 'A changed recovery dependency could not be ruled out.',
  RECOVERY_VERIFIED: 'A tested recovery point meets this policy for this database.',
  NO_DATABASE_RETIREMENT: 'No supported destructive database change was found.',
};

function finding(code, address, dependency, targetResourceId) {
  return { code, ...(address ? { address } : {}), message: messages[code] ?? 'Coverage could not be verified.',
    ...(dependency ? { dependency } : {}), ...(targetResourceId ? { targetResourceId } : {}) };
}

function dependencyFindings(changes, entry) {
  const results = new Map();
  for (const change of changes) {
    const isKey = change.type.startsWith('aws_kms_');
    const isPoint = change.type.startsWith('aws_db_snapshot') || change.type === 'aws_backup_recovery_point';
    const expected = isKey ? entry.keyArn : isPoint ? entry.recoveryPointArn : entry.vaultArn;
    const dependency = { address: change.address, kind: isKey ? 'key' : isPoint ? 'snapshot' : 'vault' };
    const key = dependency.kind + ':' + change.address;
    if (change.arn) {
      if (change.arn === expected) {
        results.set(key, { code: 'RECOVERY_DEPENDENCY_CHANGED', dependency: { ...dependency, arn: change.arn } });
      }
      continue;
    }
    const alias = isKey ? change.keyId : change.name;
    const expectedAlias = expected.split(isKey ? '/' : ':').at(-1);
    if ((!alias || alias === expectedAlias) && !results.has(key)) {
      results.set(key, { code: 'RECOVERY_DEPENDENCY_UNKNOWN', dependency });
    }
  }
  return [...results.values()];
}

function checkEntry(entry, dependencies, policy, now) {
  const backup = Date.parse(entry.backupCreatedAt);
  const drill = Date.parse(entry.restoreCompletedAt);
  const expiry = Date.parse(entry.backupExpiresAt);
  const codes = [];
  if (backup > drill || backup >= expiry || drill >= expiry || backup > now || drill > now) {
    codes.push('RECOVERY_CLOCK_INVALID');
  }
  if (policy.requireAwsObservation && entry.observedAt === undefined) codes.push('AWS_OBSERVATION_REQUIRED');
  if (entry.observedAt !== undefined) {
    const observation = Date.parse(entry.observedAt);
    if (observation < drill || observation > now || observation >= expiry) {
      if (!codes.includes('RECOVERY_CLOCK_INVALID')) codes.push('RECOVERY_CLOCK_INVALID');
    } else if (now - observation > HOUR) {
      codes.push('AWS_OBSERVATION_STALE');
    }
  }
  if (expiry <= now) codes.push('RECOVERY_POINT_EXPIRED');
  if (now - backup > HOUR * policy.maxBackupAgeHours) codes.push('BACKUP_STALE');
  if (now - drill > HOUR * policy.maxRestoreAgeHours) codes.push('RESTORE_STALE');
  if (entry.restoreStatus !== 'COMPLETED') codes.push('RESTORE_NOT_COMPLETED');
  if (entry.validationStatus !== 'SUCCESSFUL' || !entry.checks.length || entry.checks.some(check => !check.passed)) {
    codes.push('VALIDATION_NOT_SUCCESSFUL');
  }
  const [, partition, , , sourceAccount] = entry.databaseArn.split(':');
  const [, vaultPartition, , vaultRegion, vaultAccount] = entry.vaultArn.split(':');
  const independent = vaultPartition === partition && vaultAccount !== sourceAccount &&
    [entry.keyArn, entry.recoveryPointArn].every(arn => {
      const [, candidatePartition, , region, account] = arn.split(':');
      return candidatePartition === partition && region === vaultRegion && account === vaultAccount;
    });
  if (entry.copyStatus !== 'INDEPENDENT' || !independent) codes.push('COPY_NOT_INDEPENDENT');
  const dependencyIssues = dependencyFindings(dependencies, entry);
  return { codes, dependencyIssues };
}

function firstExpiry(entry, policy) {
  const edge = Math.min(
    Date.parse(entry.backupExpiresAt),
    Math.floor(Date.parse(entry.backupCreatedAt) + HOUR * policy.maxBackupAgeHours) + 1,
    Math.floor(Date.parse(entry.restoreCompletedAt) + HOUR * policy.maxRestoreAgeHours) + 1,
    ...(entry.observedAt ? [Date.parse(entry.observedAt) + HOUR + 1] : []),
  );
  return new Date(edge).toISOString();
}

export function reviewPlan({
  planBytes, evidence, publicKey, demo = false, now = new Date(),
  maxBackupAgeHours = 24, maxRestoreAgeHours = 168, requireAwsObservation = false, expectedPlanDigest,
}) {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime()) ||
      ![maxBackupAgeHours, maxRestoreAgeHours].every(age => Number.isFinite(age) && age > 0) ||
      typeof requireAwsObservation !== 'boolean') {
    throw new Error('Invalid review clock or freshness policy.');
  }
  if (expectedPlanDigest !== undefined && !/^[a-f0-9]{64}$/u.test(expectedPlanDigest)) {
    throw new Error('Invalid expected plan fingerprint.');
  }
  const policy = { maxBackupAgeHours, maxRestoreAgeHours, requireAwsObservation };
  const report = {
    schemaVersion: 1, mode: demo ? 'demo' : 'signed', decision: 'block',
    planDigest: sha256(planBytes), evaluatedAt: now.toISOString(),
    policy, findings: [], targets: [], evidence: [],
  };
  function finish() {
    report.reviewDigest = sha256(JSON.stringify({ report, expectedPlanDigest }));
    return report;
  }
  const planChanged = expectedPlanDigest !== undefined && report.planDigest !== expectedPlanDigest;
  if (planChanged) report.findings.push(finding('PLAN_CHANGED'));
  let document;
  try {
    document = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(
      typeof planBytes === 'string' ? Buffer.from(planBytes) : planBytes,
    ));
  } catch {
    report.findings.push(finding('INVALID_PLAN'));
    return finish();
  }
  const plan = inspectPlan(document);
  report.targets = plan.targets;
  for (const issue of plan.issues) report.findings.push(finding(issue.code, issue.address));
  if (!plan.targets.length) {
    if (!plan.issues.length && !planChanged) {
      report.decision = 'out_of_scope';
      report.findings.push(finding('NO_DATABASE_RETIREMENT'));
    }
    return finish();
  }
  if (!evidence || (!demo && !publicKey)) {
    report.findings.push(finding('EVIDENCE_REQUIRED'));
    return finish();
  }
  let payload;
  try {
    payload = demo ? parseEvidencePayload(evidence) : verifyEvidence(evidence, publicKey);
  } catch (error) {
    report.findings.push(finding(error.code ?? 'EVIDENCE_SCHEMA'));
    return finish();
  }
  report.evidenceDigest = demo ? sha256(JSON.stringify(evidence)) : sha256(
    JSON.stringify({ payload: evidence.payload, signature: evidence.signature }),
  );
  let blocked = plan.issues.length > 0 || planChanged;
  report.recoveryOptions = [];
  report.recoveryOptionsComplete = plan.issues.length === 0;
  for (const target of plan.targets) {
    const candidates = payload.entries.filter(entry => entry.databaseArn === target.arn);
    const exact = candidates.filter(entry => entry.resourceId === target.resourceId);
    if (!exact.length) {
      report.findings.push(finding(candidates.length ? 'IDENTITY_MISMATCH' : 'NO_RECOVERY_POINT', target.address, undefined, target.resourceId));
      blocked = true;
      continue;
    }
    const ranked = exact.map(entry => ({
      entry, ...checkEntry(entry, plan.dependencyChanges, policy, now.getTime()),
    })).sort((a, b) => (a.codes.length + a.dependencyIssues.length) - (b.codes.length + b.dependencyIssues.length) ||
      Date.parse(b.entry.backupCreatedAt) - Date.parse(a.entry.backupCreatedAt) ||
      Date.parse(b.entry.restoreCompletedAt) - Date.parse(a.entry.restoreCompletedAt));
    for (const option of ranked) {
      if (report.recoveryOptions.length >= MAX_REPORTED_OPTIONS) {
        report.recoveryOptionsComplete = false;
        break;
      }
      const { recoveryPointArn, vaultArn, keyArn } = option.entry;
      const blockers = [...new Set([...option.codes, ...option.dependencyIssues.map(issue => issue.code)])];
      report.recoveryOptions.push({
        address: target.address, resourceId: target.resourceId,
        recoveryPointArn, vaultArn, keyArn, blockers,
        decision: blockers.length ? 'block' : 'pass', expiresAt: firstExpiry(option.entry, policy),
      });
    }
    const { entry, codes, dependencyIssues } = ranked[0];
    const { resourceId, recoveryPointArn, backupCreatedAt, restoreCompletedAt, backupExpiresAt, vaultArn, keyArn, checks } = entry;
    report.evidence.push({ address: target.address, resourceId, recoveryPointArn, backupCreatedAt, restoreCompletedAt,
      backupExpiresAt, vaultArn, keyArn, checks, ...(entry.observedAt ? { observedAt: entry.observedAt } : {}) });
    if (codes.length || dependencyIssues.length) blocked = true;
    else report.findings.push(finding('RECOVERY_VERIFIED', target.address, undefined, target.resourceId));
    for (const code of codes) report.findings.push(finding(code, target.address, undefined, target.resourceId));
    for (const issue of dependencyIssues) {
      report.findings.push(finding(issue.code, target.address, issue.dependency, target.resourceId));
    }
  }
  if (!blocked) report.decision = 'pass';
  return finish();
}
