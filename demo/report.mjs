export const maxReportBytes = 2 * 1024 * 1024;
export const maxRehearsalMinutes = 7 * 24 * 60;

const shapeError = () => new Error('Choose a RestoreGate JSON report exported with --format json.');

function object(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw shapeError();
  return value;
}

function text(value, limit = 400) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit ||
      /[\u0000-\u001f\u007f]/u.test(value)) throw shapeError();
  return value;
}

function choice(value, options) {
  if (!options.includes(value)) throw shapeError();
  return value;
}

function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/u.test(value)) throw shapeError();
  const date = new Date(value);
  if (!Number.isFinite(date.valueOf()) || date.toISOString() !== (value.length === 20 ? value.slice(0, -1) + '.000Z' : value)) {
    throw shapeError();
  }
  return value;
}

function digest(value) {
  if (typeof value !== 'string' || value.length !== 64 || !/^[a-f0-9]{64}$/u.test(value)) throw shapeError();
  return value;
}

function list(value, count, normalize) {
  if (!Array.isArray(value) || value.length > count) throw shapeError();
  return value.map(normalize);
}

function dependency(value) {
  const item = object(value);
  return {
    address: text(item.address),
    kind: choice(item.kind, ['snapshot', 'vault', 'key']),
    ...(item.arn !== undefined ? { arn: text(item.arn) } : {}),
  };
}

function check(value) {
  const item = object(value);
  if (typeof item.passed !== 'boolean') throw shapeError();
  return { name: text(item.name, 128), passed: item.passed };
}

function evidence(value) {
  const item = object(value);
  return {
    address: text(item.address), resourceId: text(item.resourceId),
    recoveryPointArn: text(item.recoveryPointArn),
    backupCreatedAt: timestamp(item.backupCreatedAt), restoreCompletedAt: timestamp(item.restoreCompletedAt),
    backupExpiresAt: timestamp(item.backupExpiresAt),
    ...(item.observedAt !== undefined ? { observedAt: timestamp(item.observedAt) } : {}),
    vaultArn: text(item.vaultArn), keyArn: text(item.keyArn),
    checks: list(item.checks, 50, check),
  };
}

function recoveryOption(value) {
  const item = object(value);
  const decision = choice(item.decision, ['pass', 'block']);
  const blockers = list(item.blockers, 64, code => text(code, 80));
  if ((decision === 'pass') !== (blockers.length === 0)) throw shapeError();
  return {
    address: text(item.address), resourceId: text(item.resourceId), decision, blockers,
    recoveryPointArn: text(item.recoveryPointArn), vaultArn: text(item.vaultArn), keyArn: text(item.keyArn),
    expiresAt: timestamp(item.expiresAt),
  };
}

export function normalizeReviewReport(value) {
  const report = object(value);
  if (report.schemaVersion !== 1 || Object.hasOwn(report, 'resource_changes') || Object.hasOwn(report, 'format_version')) {
    throw shapeError();
  }
  return {
    schemaVersion: 1,
    mode: choice(report.mode, ['demo', 'signed']),
    decision: choice(report.decision, ['pass', 'block', 'out_of_scope']),
    planDigest: digest(report.planDigest),
    evaluatedAt: timestamp(report.evaluatedAt),
    ...(report.reviewDigest !== undefined ? { reviewDigest: digest(report.reviewDigest) } : {}),
    ...(report.previousReviewDigest !== undefined ? { previousReviewDigest: digest(report.previousReviewDigest) } : {}),
    targets: list(report.targets, 200, value => {
      const item = object(value);
      return {
        address: text(item.address), operation: choice(item.operation, ['delete', 'replace']),
        arn: text(item.arn), resourceId: text(item.resourceId), accountId: text(item.accountId), region: text(item.region),
      };
    }),
    findings: list(report.findings, 1000, value => {
      const item = object(value);
      return {
        code: text(item.code, 80), message: text(item.message, 600),
        ...(item.address !== undefined ? { address: text(item.address) } : {}),
        ...(item.dependency !== undefined ? { dependency: dependency(item.dependency) } : {}),
        ...(item.targetResourceId !== undefined ? { targetResourceId: text(item.targetResourceId) } : {}),
      };
    }),
    evidence: list(report.evidence, 200, evidence),
    ...(report.recoveryOptions !== undefined ? { recoveryOptions: list(report.recoveryOptions, 512, recoveryOption) } : {}),
    ...(report.recoveryOptionsComplete !== undefined ? {
      recoveryOptionsComplete: choice(report.recoveryOptionsComplete, [true, false]),
    } : {}),
  };
}

/** Parse an exported report in browser memory. No request, storage or signature verification occurs here. */
export async function readReviewFile(file) {
  if (file.size > maxReportBytes) throw new Error('Reports must be 2 MB or smaller.');
  let content;
  try {
    content = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()));
  } catch {
    throw new Error('This file is not valid UTF-8 JSON.');
  }
  return normalizeReviewReport(content);
}

/** Model only additional failures in the options the gate actually evaluated. */
export function projectRecoveryOptions(report, { afterMinutes = 0, failedDependency } = {}) {
  if (!Number.isInteger(afterMinutes) || afterMinutes < 0 || afterMinutes > maxRehearsalMinutes) {
    throw new Error('Choose a whole number of minutes from zero through seven days.');
  }
  if (report.recoveryOptionsComplete !== true || !report.recoveryOptions || !report.targets.length) {
    return { status: 'unavailable', targets: [] };
  }
  const at = Date.parse(report.evaluatedAt) + afterMinutes * 60_000;
  const targets = report.targets.map(({ address, resourceId }) => ({
    address, resourceId,
    options: report.recoveryOptions.filter(option => option.address === address && option.resourceId === resourceId).map(option => {
      const projectedBlockers = [...option.blockers];
      if (failedDependency && [option.recoveryPointArn, option.vaultArn, option.keyArn].includes(failedDependency)) {
        projectedBlockers.push('SIMULATED_DEPENDENCY_FAILURE');
      }
      if (at >= Date.parse(option.expiresAt)) projectedBlockers.push('FRESHNESS_WINDOW_EXPIRED');
      return { ...option, projectedBlockers };
    }),
  }));
  return {
    status: targets.every(target => target.options.some(option => !option.projectedBlockers.length)) ? 'paths_remain' : 'no_path',
    targets,
  };
}
