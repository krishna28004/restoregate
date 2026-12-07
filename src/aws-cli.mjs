import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const paginated = new Set(['backup list-copy-jobs', 'backup list-restore-jobs']);
const allowed = new Set([
  ...paginated,
  'sts get-caller-identity', 'rds describe-db-instances', 'rds describe-db-snapshots',
  'backup describe-copy-job', 'backup describe-restore-job', 'backup describe-backup-vault',
  'backup describe-recovery-point', 'kms describe-key',
]);

/** AWS profiles and the installed AWS CLI belong to the trusted verifier. */
export async function callAwsCli({ profile, region, service, operation, args }, exec = execute) {
  const command = service + ' ' + operation;
  if (!allowed.has(command)) throw Object.assign(new Error('Unsupported AWS read operation.'), { code: 'AWS_OPERATION' });
  try {
    const { stdout } = await exec('aws', [
      service, operation, ...args, '--profile', profile, '--region', region,
      '--output', 'json', '--no-cli-pager', '--no-cli-auto-prompt', ...(paginated.has(command) ? [] : ['--no-paginate']),
    ], {
      env: { ...process.env, AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: 'true' },
      timeout: 40_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true,
    });
    return JSON.parse(stdout);
  } catch (error) {
    const missing = error.code === 'ENOENT';
    throw Object.assign(new Error(missing ? 'Install AWS CLI v2 on the verifier.' :
      'AWS read failed for ' + command + '. Check the profile, permissions and resource (AWS output omitted).'),
    { code: missing ? 'AWS_CLI_MISSING' : 'AWS_READ_FAILED' });
  }
}
