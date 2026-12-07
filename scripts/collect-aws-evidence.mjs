import { readFile, writeFile } from 'node:fs/promises';
import { collectAwsEvidence } from '../src/aws-evidence.mjs';
import { callAwsCli } from '../src/aws-cli.mjs';
import { signEvidence } from '../src/evidence.mjs';

const help = [
  'Usage: node scripts/collect-aws-evidence.mjs CONFIG PRIVATE_KEY OUTPUT',
  '       node scripts/collect-aws-evidence.mjs --check CONFIG',
].join('\n');
const args = process.argv.slice(2);
const checkOnly = args.length === 2 && args[0] === '--check';
const signing = args.length === 3 && !args[0].startsWith('--');

if (args.length === 1 && args[0] === '--help') {
  console.log(help);
} else if (!checkOnly && !signing) {
  console.error(help);
  process.exitCode = 1;
} else {
  try {
    const configPath = checkOnly ? args[1] : args[0];
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    const key = signing ? await readFile(args[1], 'utf8') : null;
    const payload = await collectAwsEvidence(config, callAwsCli);
    if (signing) {
      const envelope = signEvidence(payload, key);
      await writeFile(args[2], JSON.stringify(envelope, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      console.log('Wrote signed evidence for one recovery point.');
    } else {
      console.log('AWS preflight passed for one recovery point. Verify freshness against your review policy before relying on it.');
    }
  } catch (error) {
    const code = error.code;
    const safe = typeof code === 'string' && /^(?:CONFIG_INVALID|ACCOUNT_MISMATCH|DATABASE_MISMATCH|COPY_MISMATCH|RESTORE_MISMATCH|VALIDATION_NOT_SUCCESSFUL|VAULT_NOT_LOCKED|SNAPSHOT_MISMATCH|POINT_UNAVAILABLE|KEY_UNAVAILABLE|TIMESTAMP_MISSING|TIMELINE_INVALID|DISCOVERY_[A-Z_]+|AWS_[A-Z_]+)$/u.test(code);
    console.error(safe ? code + ' · ' + error.message :
      'Could not collect evidence. Check the input files, signing key and whether the output already exists.');
    process.exitCode = 1;
  }
}
