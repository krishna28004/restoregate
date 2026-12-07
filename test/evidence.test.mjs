import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import { parseEvidencePayload, signEvidence, verifyEvidence } from '../src/evidence.mjs';

const key = generateKeyPairSync('ed25519');
const privateKeyPem = key.privateKey.export({ format: 'pem', type: 'pkcs8' });
const publicKeyPem = key.publicKey.export({ format: 'pem', type: 'spki' });

function samplePayload() {
  return {
    version: 1,
    entries: [{
      databaseArn: 'arn:aws:rds:us-east-1:111122223333:db:orders-production',
      resourceId: 'db-QQ6NC2RWHAWVDZ3BNLTU3OBGB4',
      recoveryPointArn: 'arn:aws:backup:us-east-1:444455556666:recovery-point:ab5c6b13-a3fb-4746-af19-437b3eda349a',
      backupCreatedAt: '2026-12-01T18:50:00Z',
      restoreCompletedAt: '2026-12-01T20:55:00.152Z',
      backupExpiresAt: '2027-01-01T00:00:00Z',
      restoreStatus: 'COMPLETED',
      validationStatus: 'SUCCESSFUL',
      copyStatus: 'INDEPENDENT',
      vaultArn: 'arn:aws:backup:us-east-1:444455556666:backup-vault:DurableBackups',
      keyArn: 'arn:aws:kms:us-east-1:444455556666:key/ed7e9448-616c-4a6b-8120-2dc51ad6ca2a',
      checks: [{ name: 'Orders fixture exists', passed: true }],
    }],
  };
}

function signExactBytes(bytes) {
  return {
    payload: bytes.toString('base64url'),
    signature: sign(null, bytes, key.privateKey).toString('base64url'),
  };
}

test('valid evidence round-trips with PKCS#8 and SPKI Ed25519 PEM', () => {
  const payload = samplePayload();
  const envelope = signEvidence(payload, privateKeyPem);
  assert.deepEqual(verifyEvidence(envelope, publicKeyPem), payload);
});

test('verifies the serialized bytes before normalizing payload fields', () => {
  const payload = samplePayload();
  const text = JSON.stringify({ entries: payload.entries, notes: 'Ignored by the v1 schema', version: 1 }, null, 2);
  const envelope = signExactBytes(Buffer.from(text));
  assert.deepEqual(verifyEvidence(envelope, publicKeyPem), payload);
  envelope.payload = Buffer.from(JSON.stringify(payload)).toString('base64url');
  assert.throws(() => verifyEvidence(envelope, publicKeyPem), { code: 'EVIDENCE_SIGNATURE' });
});

test('rejects a signature from a different key and keys from other algorithms', () => {
  const envelope = signEvidence(samplePayload(), privateKeyPem);
  const anotherKey = generateKeyPairSync('ed25519').publicKey.export({ format: 'pem', type: 'spki' });
  const ellipticKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const ellipticPublicKey = ellipticKey.publicKey.export({ format: 'pem', type: 'spki' });

  assert.throws(() => verifyEvidence(envelope, anotherKey), { code: 'EVIDENCE_SIGNATURE' });
  assert.throws(() => verifyEvidence(envelope, ellipticPublicKey), { code: 'EVIDENCE_KEY' });
  assert.throws(() => verifyEvidence(envelope, privateKeyPem), { code: 'EVIDENCE_KEY' });
  assert.throws(() => signEvidence(samplePayload(), publicKeyPem), { code: 'EVIDENCE_KEY' });
});

test('rejects invalid envelopes without exposing payload contents', () => {
  const envelope = signEvidence(samplePayload(), privateKeyPem);
  for (const invalid of [
    null,
    { ...envelope, unused: true },
    { ...envelope, signature: `${envelope.signature}=` },
    { ...envelope, signature: 'AA' },
    { ...envelope, payload: 'A' },
    { ...envelope, payload: 'YQ\n' },
    { ...envelope, payload: 'Yh' },
    signExactBytes(Buffer.from('not JSON; never show this text')),
    signExactBytes(Buffer.from([0xff, 0xfe])),
  ]) {
    assert.throws(() => verifyEvidence(invalid, publicKeyPem), {
      code: 'EVIDENCE_FORMAT',
      message: 'Recovery evidence does not match the signed envelope format.',
    });
  }
});

test('validates AWS recovery point and RDS snapshot ARN kinds', () => {
  const payload = samplePayload();
  payload.entries[0].recoveryPointArn = 'arn:aws-us-gov:rds:us-gov-east-1:444455556666:snapshot:awsbackup:job-1234';
  assert.deepEqual(parseEvidencePayload(payload), payload);
  payload.entries[0].keyArn = 'arn:aws:kms:us-east-1:444455556666:alias/orders-key';
  assert.throws(() => parseEvidencePayload(payload), { code: 'EVIDENCE_SCHEMA' });
});

test('rejects missing dependencies, invalid dates, and malformed checks', () => {
  for (const fields of [
    { vaultArn: undefined },
    { keyArn: undefined },
    { resourceId: 'orders-prod' },
    { restoreCompletedAt: '2026-02-29T20:55:00Z' },
    { backupCreatedAt: '2026-12-01T18:50:00+00:00' },
    { backupExpiresAt: '2026-12-01T24:00:00Z' },
    { restoreStatus: 'CREATED' },
    { checks: [{ name: '', passed: true }] },
    { checks: [{ name: 'Orders fixture exists', passed: 'yes' }] },
  ]) {
    const payload = samplePayload();
    Object.assign(payload.entries[0], fields);
    assert.throws(() => parseEvidencePayload(payload), { code: 'EVIDENCE_SCHEMA' });
    const envelope = signExactBytes(Buffer.from(JSON.stringify(payload)));
    assert.throws(() => verifyEvidence(envelope, publicKeyPem), { code: 'EVIDENCE_SCHEMA' });
  }
});

test('schema accepts failed and unverified claims so the policy can block them', () => {
  const payload = samplePayload();
  Object.assign(payload.entries[0], {
    restoreStatus: 'FAILED',
    validationStatus: 'NOT_VALIDATED',
    copyStatus: 'UNVERIFIED',
    checks: [],
  });
  assert.deepEqual(verifyEvidence(signEvidence(payload, privateKeyPem), publicKeyPem), payload);
});
