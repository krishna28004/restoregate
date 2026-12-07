#!/usr/bin/env node
import { constants, open, appendFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { reviewPlan } from './gate.mjs';

const help = 'restoregate check --plan FILE [--evidence FILE --trust-key FILE] [--format text|json] [--report-file FILE] [--max-backup-hours N] [--max-restore-hours N] [--require-aws-observation] [--expect-plan-digest SHA256]\n';
const summary = report => [
  '## RestoreGate · ' + report.decision.toUpperCase(),
  '',
  'Plan SHA-256: ' + report.planDigest,
  ...(report.recoveryOptions?.length ? ['Recovery options: ' + report.recoveryOptions.filter(option => option.decision === 'pass').length +
    ' eligible of ' + report.recoveryOptions.length + ' shown' + (report.recoveryOptionsComplete ? '.' : ' (partial report).')] : []),
  ...report.findings.map(item => '- ' + item.code + ' · ' + item.message +
    (item.dependency ? ' Recovery dependency: ' + item.dependency.address : '')),
  '',
].join('\n');

async function readBounded(path, limit) {
  const file = await open(path, constants.O_RDONLY);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > limit) throw new Error('Input must be a regular file within the size limit.');
    const buffer = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset !== stat.size) throw new Error('Input changed while reading.');
    return buffer.subarray(0, offset);
  } finally {
    await file.close();
  }
}

function readEvidence(bytes) {
  if (!bytes) return undefined;
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return {}; // The gate can still emit an EVIDENCE_FORMAT decision for a destructive plan.
  }
}

async function run(args) {
  if (args.length === 0 || ['--help', '-h'].includes(args[0])) {
    process.stdout.write(help);
    return 0;
  }
  if (args[0] !== 'check') throw new Error('Unknown command.');
  const { values } = parseArgs({
    args: args.slice(1),
    options: {
      plan: { type: 'string' }, evidence: { type: 'string' }, 'trust-key': { type: 'string' },
      'report-file': { type: 'string' }, format: { type: 'string', default: 'text' }, 'max-backup-hours': { type: 'string', default: '24' },
      'max-restore-hours': { type: 'string', default: '168' },
      'require-aws-observation': { type: 'boolean', default: false },
      'expect-plan-digest': { type: 'string' }, help: { type: 'boolean' },
    },
  });
  if (values.help) {
    process.stdout.write(help);
    return 0;
  }
  if (!values.plan || !['text', 'json'].includes(values.format) ||
      Boolean(values.evidence) !== Boolean(values['trust-key'])) throw new Error('Invalid or incomplete options.');
  const [planBytes, evidenceBytes, keyBytes] = await Promise.all([
    readBounded(values.plan, 16 * 1024 * 1024),
    values.evidence ? readBounded(values.evidence, 2 * 1024 * 1024) : null,
    values['trust-key'] ? readBounded(values['trust-key'], 16 * 1024) : null,
  ]);
  const report = reviewPlan({
    planBytes, evidence: readEvidence(evidenceBytes),
    publicKey: keyBytes?.toString('utf8'), maxBackupAgeHours: Number(values['max-backup-hours']),
    maxRestoreAgeHours: Number(values['max-restore-hours']), requireAwsObservation: values['require-aws-observation'],
    expectedPlanDigest: values['expect-plan-digest'],
  });
  const json = JSON.stringify(report, null, 2) + '\n';
  if (values['report-file']) await writeFile(values['report-file'], json, { flag: 'wx', mode: 0o600 });
  process.stdout.write(values.format === 'json' ? json : summary(report));
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary(report), 'utf8');
  return report.decision === 'block' ? 2 : 0;
}

try {
  process.exitCode = await run(process.argv.slice(2));
} catch {
  // CLI arguments, filenames, plan values and key material may be sensitive.
  process.stderr.write('RestoreGate could not complete the check. Verify the input files and options.\n' + help);
  process.exitCode = 1;
}
