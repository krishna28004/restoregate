import { generateKeyPairSync } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadScenario } from './scenarios.mjs';
import { signEvidence } from '../src/evidence.mjs';

const folder = process.argv[2];
if (!folder) throw new Error('Specify a disposable fixture directory.');
const now = Date.now();
const offsetMinutes = minutes => new Date(now + minutes * 60_000).toISOString();
const { plan, payload } = loadScenario('healthy');
const [entry] = payload.entries;
entry.backupCreatedAt = offsetMinutes(-40);
entry.restoreCompletedAt = offsetMinutes(-20);
entry.backupExpiresAt = offsetMinutes(600);
const { privateKey, publicKey } = generateKeyPairSync('ed25519', {
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
const withoutObservation = signEvidence(payload, privateKey);
entry.observedAt = offsetMinutes(-10);
const observed = signEvidence(payload, privateKey);
await mkdir(folder, { recursive: true });
for (const [name, content] of [
  ['ci.plan.json', JSON.stringify(plan)], ['ci-verifier.pem', publicKey],
  ['unobserved.signed.json', JSON.stringify(withoutObservation)], ['observed.signed.json', JSON.stringify(observed)],
]) {
  await writeFile(join(folder, name), content, { flag: 'wx', mode: 0o600 });
}
