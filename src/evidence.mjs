import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';

const maxPayloadBytes = 1024 * 1024;
const maxPayloadEncodedLength = Math.ceil((maxPayloadBytes * 4) / 3);
const arnPrefix = 'arn:aws(?:-[a-z0-9]+)*:';
const regionAccount = ':[a-z0-9-]+:[0-9]{12}:';
const resourceName = '[A-Za-z0-9][A-Za-z0-9._-]{0,255}';
const databaseArnPattern = new RegExp(`^${arnPrefix}rds${regionAccount}db:[a-z][a-z0-9-]{0,62}$`);
const recoveryPointArnPattern = new RegExp(
  `^${arnPrefix}(?:backup${regionAccount}recovery-point:${resourceName}|rds${regionAccount}snapshot:(?:awsbackup:|rds:)?${resourceName})$`,
);
const vaultArnPattern = new RegExp(`^${arnPrefix}backup${regionAccount}backup-vault:${resourceName}$`);
const keyArnPattern = new RegExp(`^${arnPrefix}kms${regionAccount}key/[a-z0-9][a-z0-9-]{0,127}$`);
const resourceIdPattern = /^db-[A-Z0-9]{1,63}$/;
const utcPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const base64urlPattern = /^[A-Za-z0-9_-]+$/;

const restoreStatuses = new Set(['COMPLETED', 'FAILED', 'PENDING']);
const validationStatuses = new Set(['SUCCESSFUL', 'FAILED', 'NOT_VALIDATED']);
const copyStatuses = new Set(['INDEPENDENT', 'UNVERIFIED']);

function problem(code, message) {
  return Object.assign(new Error(message), { code });
}

function malformedPayload() {
  return problem('EVIDENCE_SCHEMA', 'Recovery evidence does not match the v1 payload schema.');
}

function malformedEnvelope() {
  return problem('EVIDENCE_FORMAT', 'Recovery evidence does not match the signed envelope format.');
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function matches(value, pattern) {
  return typeof value === 'string' && pattern.test(value) && !/[\r\n]/.test(value);
}

function isTimestamp(value) {
  if (!matches(value, utcPattern)) return false;
  const timestamp = new Date(value);
  if (!Number.isFinite(timestamp.getTime())) return false;
  const expected = value.length === 20 ? `${value.slice(0, -1)}.000Z` : value;
  return timestamp.toISOString() === expected;
}

function parseCheck(check) {
  if (
    !isObject(check) ||
    typeof check.name !== 'string' ||
    check.name.length > 128 ||
    check.name.trim() === '' ||
    /[\u0000-\u001f\u007f]/.test(check.name) ||
    typeof check.passed !== 'boolean'
  ) {
    throw malformedPayload();
  }
  return { name: check.name, passed: check.passed };
}

function parseEntry(entry) {
  if (
    !isObject(entry) ||
    !matches(entry.databaseArn, databaseArnPattern) ||
    !matches(entry.resourceId, resourceIdPattern) ||
    !matches(entry.recoveryPointArn, recoveryPointArnPattern) ||
    !matches(entry.vaultArn, vaultArnPattern) ||
    !matches(entry.keyArn, keyArnPattern) ||
    !isTimestamp(entry.backupCreatedAt) ||
    !isTimestamp(entry.restoreCompletedAt) ||
    !isTimestamp(entry.backupExpiresAt) ||
    (entry.observedAt !== undefined && !isTimestamp(entry.observedAt)) ||
    !restoreStatuses.has(entry.restoreStatus) ||
    !validationStatuses.has(entry.validationStatus) ||
    !copyStatuses.has(entry.copyStatus) ||
    !Array.isArray(entry.checks) ||
    entry.checks.length > 50
  ) {
    throw malformedPayload();
  }

  return {
    databaseArn: entry.databaseArn,
    resourceId: entry.resourceId,
    recoveryPointArn: entry.recoveryPointArn,
    backupCreatedAt: entry.backupCreatedAt,
    restoreCompletedAt: entry.restoreCompletedAt,
    backupExpiresAt: entry.backupExpiresAt,
    ...(entry.observedAt !== undefined ? { observedAt: entry.observedAt } : {}),
    restoreStatus: entry.restoreStatus,
    validationStatus: entry.validationStatus,
    copyStatus: entry.copyStatus,
    vaultArn: entry.vaultArn,
    keyArn: entry.keyArn,
    checks: Array.from(entry.checks, parseCheck),
  };
}

export function parseEvidencePayload(payload) {
  if (
    !isObject(payload) ||
    payload.version !== 1 ||
    !Array.isArray(payload.entries) ||
    payload.entries.length > 1000
  ) {
    throw malformedPayload();
  }
  return { version: 1, entries: Array.from(payload.entries, parseEntry) };
}

function decodeField(value, maxLength) {
  if (typeof value !== 'string' || value.length > maxLength || !matches(value, base64urlPattern)) {
    throw malformedEnvelope();
  }
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.toString('base64url') !== value) throw malformedEnvelope();
  return bytes;
}

function loadKey(pem, type) {
  try {
    if (typeof pem !== 'string' && !Buffer.isBuffer(pem)) throw new Error();
    const text = pem.toString().trim();
    const marker = type === 'public' ? 'PUBLIC KEY' : 'PRIVATE KEY';
    if (!text.startsWith(`-----BEGIN ${marker}-----`)) throw new Error();
    const key = type === 'public' ? createPublicKey(text) : createPrivateKey(text);
    if (key.asymmetricKeyType !== 'ed25519') throw new Error();
    return key;
  } catch {
    throw problem('EVIDENCE_KEY', `Recovery evidence requires an Ed25519 ${type} key in PEM format.`);
  }
}

export function signEvidence(payload, privateKeyPem) {
  const bytes = Buffer.from(JSON.stringify(parseEvidencePayload(payload)));
  if (bytes.length > maxPayloadBytes) throw malformedPayload();
  const privateKey = loadKey(privateKeyPem, 'private');
  return { payload: bytes.toString('base64url'), signature: sign(null, bytes, privateKey).toString('base64url') };
}

export function verifyEvidence(envelope, publicKeyPem) {
  if (!isObject(envelope) || Object.keys(envelope).length !== 2) throw malformedEnvelope();
  const bytes = decodeField(envelope.payload, maxPayloadEncodedLength);
  const signature = decodeField(envelope.signature, 86);
  if (bytes.length > maxPayloadBytes || signature.length !== 64) throw malformedEnvelope();

  const publicKey = loadKey(publicKeyPem, 'public');
  if (!verify(null, bytes, publicKey, signature)) {
    throw problem('EVIDENCE_SIGNATURE', 'Recovery evidence signature could not be verified.');
  }

  let payload;
  try {
    payload = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
  } catch {
    throw malformedEnvelope();
  }
  return parseEvidencePayload(payload);
}
