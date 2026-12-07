import { readFile, writeFile } from 'node:fs/promises';
import { collectAwsEvidence } from '../src/aws-evidence.mjs';
import { callAwsCli } from '../src/aws-cli.mjs';
import { signEvidence } from '../src/evidence.mjs';

const help = 'Usage: node scripts/collect-aws-evidence.mjs CONFIG PRIVATE_KEY OUTPUT';
if (process.argv.length === 3 && process.argv[2] === '--help') {
  console.log(help);
} else if (process.argv.length !== 5) {
  console.error(help);
  process.exitCode = 1;
} else {
  const [configPath, keyPath, outputPath] = process.argv.slice(2);
  try {
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    const key = await readFile(keyPath, 'utf8');
    const payload = await collectAwsEvidence(config, callAwsCli);
    const envelope = signEvidence(payload, key);
    await writeFile(outputPath, JSON.stringify(envelope, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log('Wrote signed evidence for one recovery point.');
  } catch (error) {
    const code = error.code;
    const safe = typeof code === 'string' && /^(?:CONFIG_INVALID|ACCOUNT_MISMATCH|DATABASE_MISMATCH|COPY_MISMATCH|RESTORE_MISMATCH|VALIDATION_NOT_SUCCESSFUL|VAULT_NOT_LOCKED|SNAPSHOT_MISMATCH|POINT_UNAVAILABLE|KEY_UNAVAILABLE|TIMESTAMP_MISSING|TIMELINE_INVALID|AWS_[A-Z_]+)$/u.test(code);
    console.error(safe ? code + ' · ' + error.message :
      'Could not collect evidence. Check the input files, signing key and whether the output already exists.');
    process.exitCode = 1;
  }
}
