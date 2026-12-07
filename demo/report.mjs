export const maxReportBytes = 2 * 1024 * 1024;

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
      };
    }),
    evidence: list(report.evidence, 200, evidence),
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
