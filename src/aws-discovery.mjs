const LOOKBACK_DAYS = 14;
const PAGE_SIZE = 100;
const MAX_PAGES = 4;
const identifier = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/u;
const tokenPattern = /^[\x21-\x7e]{1,4096}$/u;

export function isAwsIdentifier(value) {
  return typeof value === 'string' && !/[\r\n]/u.test(value) && identifier.test(value);
}

function reject(code, message) {
  throw Object.assign(new Error(message), { code });
}

async function allJobs(call, operation, field, filters) {
  const records = [];
  const seen = new Set();
  let token;
  for (let i = 0; i < MAX_PAGES; i += 1) {
    const page = await call('backup', operation, [
      ...filters, '--page-size', String(PAGE_SIZE), '--max-items', String(PAGE_SIZE),
      ...(token ? ['--starting-token=' + token] : []),
    ]);
    if (!Array.isArray(page?.[field]) || page[field].length > PAGE_SIZE) {
      reject('DISCOVERY_RESPONSE_INVALID', 'AWS returned an unexpected job list. Verify your AWS CLI version.');
    }
    records.push(...page[field]);
    token = page.NextToken;
    if (token == null || token === '') return records;
    if (typeof token !== 'string' || /[\r\n]/u.test(token) || !tokenPattern.test(token) || seen.has(token)) {
      reject('DISCOVERY_RESPONSE_INVALID', 'AWS returned an invalid or repeating job page token.');
    }
    seen.add(token);
  }
  reject('DISCOVERY_LIMIT', 'The AWS job search exceeded its limit. Pin both job IDs for this run.');
}

function time(value, id) {
  const clock = typeof value === 'number' ? value * 1000 :
    typeof value === 'string' && /^\d{4}-\d\d-\d\dT/u.test(value) ? Date.parse(value) : NaN;
  if (!Number.isFinite(clock) || clock <= 0 || !isAwsIdentifier(id)) {
    reject('DISCOVERY_RESPONSE_INVALID', 'An eligible AWS job is missing its identity or timestamp.');
  }
  return clock;
}

function uniqueLatest(matches, noMatchesMessage) {
  const ordered = [...matches].sort((a, b) => b.time - a.time);
  if (ordered.length === 0) reject('DISCOVERY_NO_PAIR', noMatchesMessage);
  if (ordered[0].time === ordered[1]?.time) {
    reject('DISCOVERY_AMBIGUOUS', 'Multiple AWS jobs tied for newest. Pin both job IDs for this run.');
  }
  return ordered[0];
}

/** Discover a candidate pair. The caller must describe and verify both jobs before signing. */
export async function discoverAwsJobs({ source, recovery, db, vault, plan, observedAt }) {
  const since = new Date(observedAt - LOOKBACK_DAYS * 86_400_000).toISOString();
  const [copies, restores] = await Promise.all([
    allJobs(source, 'list-copy-jobs', 'CopyJobs', [
      '--by-resource-arn', db.arn, '--by-destination-vault-arn', vault.arn,
      '--by-resource-type', 'RDS', '--by-state', 'COMPLETED', '--by-created-after', since,
    ]),
    allJobs(recovery, 'list-restore-jobs', 'RestoreJobs', [
      '--by-restore-testing-plan-arn', plan.arn, '--by-resource-type', 'RDS', '--by-created-after', since,
    ]),
  ]);
  const eligibleCopies = copies.filter(copy => copy?.ResourceArn === db.arn && copy.AccountId === db.account &&
      copy.ResourceType === 'RDS' && copy.State === 'COMPLETED' && copy.DestinationBackupVaultArn === vault.arn &&
      typeof copy.DestinationRecoveryPointArn === 'string');
  const candidatePoints = new Set(eligibleCopies.map(copy => copy.DestinationRecoveryPointArn));
  const restoresByPoint = new Map();
  for (const restore of restores) {
    if (!candidatePoints.has(restore?.RecoveryPointArn) || restore.AccountId !== vault.account ||
        restore.ResourceType !== 'RDS' || restore.BackupVaultArn !== vault.arn ||
        restore.CreatedBy?.RestoreTestingPlanArn !== plan.arn ||
        (restore.SourceResourceArn && restore.SourceResourceArn !== db.arn)) continue;
    const list = restoresByPoint.get(restore.RecoveryPointArn) ?? [];
    list.push({ id: restore.RestoreJobId, time: time(restore.CreationDate, restore.RestoreJobId) });
    restoresByPoint.set(restore.RecoveryPointArn, list);
  }
  const ranked = eligibleCopies.filter(copy => restoresByPoint.has(copy.DestinationRecoveryPointArn))
    .map(copy => ({
      id: copy.CopyJobId, time: time(copy.CompletionDate, copy.CopyJobId), point: copy.DestinationRecoveryPointArn,
    }));
  const copy = uniqueLatest(ranked, 'No completed copy in the configured vault has a matching restore test in the search window.');
  const restore = uniqueLatest(restoresByPoint.get(copy.point), 'The selected copy has no matching restore test.');

  // Keep the newest attempt even if AWS reports a failure. An older successful drill must not mask it.
  return { copyJobId: copy.id, restoreJobId: restore.id, discoveredPointArn: copy.point };
}
