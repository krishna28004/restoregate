import { readFile, writeFile } from 'node:fs/promises';
import { signEvidence } from '../src/evidence.mjs';

const [payloadPath, keyPath, outputPath] = process.argv.slice(2);
if (process.argv.length !== 5 || !payloadPath || !keyPath || !outputPath) {
  process.stderr.write('Usage: node scripts/sign-evidence.mjs PAYLOAD PRIVATE_KEY OUTPUT\n');
  process.exitCode = 1;
} else {
  try {
    const [payload, key] = await Promise.all([
      readFile(payloadPath, 'utf8'), readFile(keyPath, 'utf8'),
    ]);
    const envelope = signEvidence(JSON.parse(payload), key);
    await writeFile(outputPath, JSON.stringify(envelope, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  } catch {
    process.stderr.write('Could not sign evidence. Check the inputs and choose an output file that does not exist.\n');
    process.exitCode = 1;
  }
}
