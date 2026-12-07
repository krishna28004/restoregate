import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const LOCAL_HOST = '127.0.0.1';
const CLIENT_ENV = /^(path|pathext|systemroot|systemdrive|windir|temp|tmp|tmpdir)$/i;
const fixture = fileURLToPath(new URL('./drill.sql', import.meta.url));
const invariant = `
  SELECT count(*) = 3
     AND count(*) FILTER (WHERE status = 'paid') = 2
     AND sum(amount_cents) FILTER (WHERE status = 'paid') = 4200
  FROM public.orders;
`;

function loadConnection() {
  const port = process.env.PGPORT ?? '5432';
  const user = process.env.PGUSER ?? 'postgres';
  const password = process.env.PGPASSWORD ?? '';
  if (port !== port.trim() || !/^\d{1,5}$/u.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw new Error('PGPORT must be a TCP port from 1 to 65535.');
  }
  if (user !== user.trim() || !/^[a-zA-Z_][a-zA-Z0-9_-]{0,62}$/u.test(user)) {
    throw new Error('PGUSER must be a simple PostgreSQL role name.');
  }
  if (/[\u0000\r\n]/u.test(password)) {
    throw new Error('The disposable server password must not contain a line break.');
  }
  return { port: String(Number(port)), user, password };
}

function makeRunner({ port, user, password }, passfile) {
  if (password) {
    const escapedPassword = password.replace(/[\\:]/gu, '\\$&');
    writeFileSync(passfile, `${LOCAL_HOST}:${port}:*:${user}:${escapedPassword}\n`, { mode: 0o600, flag: 'wx' });
  }

  // Do not inherit service files, host overrides, or credentials for another environment.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => CLIENT_ENV.test(key)));
  Object.assign(env, { PGCONNECT_TIMEOUT: '5', PGPASSFILE: passfile });
  const connection = ['--host', LOCAL_HOST, '--port', port, '--username', user, '--no-password'];

  return (command, args, stage) => {
    const result = spawnSync(command, [...connection, ...args], {
      encoding: 'utf8', env, maxBuffer: 1024 * 1024, timeout: 60_000, windowsHide: true,
    });
    if (result.error?.code === 'ENOENT') throw new Error(`Install ${command} and make it available on PATH.`);
    if (result.error || result.status !== 0) {
      const reason = result.error?.code ?? result.status ?? result.signal ?? 'unknown error';
      throw new Error(`${stage} failed while running ${command} on ${LOCAL_HOST}:${port} (${reason}).`);
    }
    return result.stdout.trim();
  };
}

function drill() {
  const connection = loadConnection();
  const directory = mkdtempSync(join(tmpdir(), 'restoregate-postgres-'));
  const archive = join(directory, 'orders.dump');
  const passfile = join(directory, 'pgpass');
  const suffix = randomUUID().replaceAll('-', '');
  const source = `restoregate_src_${suffix}`;
  const restored = `restoregate_dst_${suffix}`;
  const created = [];
  const cleanupErrors = [];
  let run;
  let completedInMs;

  try {
    run = makeRunner(connection, passfile);
    const start = performance.now();
    run('createdb', ['--maintenance-db', 'postgres', '--template', 'template0', source], 'Creating the source database');
    created.push(source);
    run('psql', ['--no-psqlrc', '--set', 'ON_ERROR_STOP=1', '--dbname', source, '--file', fixture], 'Loading sample orders');
    run('pg_dump', ['--format', 'custom', '--file', archive, '--dbname', source], 'Dumping the source database');
    console.log('Backed up the sample orders with pg_dump.');

    run('createdb', ['--maintenance-db', 'postgres', '--template', 'template0', restored], 'Creating the restore database');
    created.push(restored);
    run('pg_restore', ['--exit-on-error', '--no-owner', '--no-privileges', '--dbname', restored, archive], 'Restoring the archive');
    const actual = run('psql', [
      '--no-psqlrc', '--set', 'ON_ERROR_STOP=1', '--dbname', restored,
      '--tuples-only', '--no-align', '--command', invariant,
    ], 'Checking the restored sample orders');
    if (actual !== 't') throw new Error('The restored database failed the sample invariant.');
    completedInMs = Math.round(performance.now() - start);
  } finally {
    for (const database of created.reverse()) {
      try {
        run('dropdb', ['--maintenance-db', 'postgres', database], 'Cleaning up a disposable database');
      } catch {
        cleanupErrors.push(`Could not clean up disposable database ${database}.`);
      }
    }
    try { rmSync(passfile, { force: true }); } catch { cleanupErrors.push('Could not remove the temporary password file.'); }
    try { rmSync(archive, { force: true }); } catch { cleanupErrors.push('Could not remove the temporary backup file.'); }
    try { rmdirSync(directory); } catch { cleanupErrors.push('Could not remove the temporary drill directory.'); }
    for (const message of cleanupErrors) console.error(message);
    if (cleanupErrors.length) process.exitCode = 1;
  }

  console.log(`Restored into a separate database and verified 3 orders, including 2 paid orders totaling 4,200 cents (${completedInMs} ms).`);
  if (!cleanupErrors.length) console.log('Removed both disposable databases and the local backup.');
}

try {
  drill();
} catch (error) {
  console.error(`Restore drill: ${error.message}`);
  process.exitCode = 1;
}
