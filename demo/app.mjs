import { maxRehearsalMinutes, normalizeReviewReport, projectRecoveryOptions, readReviewFile } from './report.mjs';

const $ = (id) => document.getElementById(id);

const scenarioList = $('scenario-list');
const review = $('review');
const report = $('report');
const loading = $('loading');
const scenarioError = $('scenario-error');
const reportError = $('report-error');
const retryScenarios = $('retry-scenarios');
const announcement = $('announcement');
const copyPlan = $('copy-plan');
const copyStatus = $('copy-status');
const rehearsalTime = $('rehearsal-time');
const rehearsalDependency = $('rehearsal-dependency');
const reportFile = $('report-file');
const importStatus = $('import-status');
const narrowLayout = window.matchMedia('(max-width: 49rem)');
if (narrowLayout.matches) $('scenario-picker').open = false;

const decisions = {
  pass: { title: 'Recovery check passed', icon: '✓' },
  block: { title: 'Change blocked', icon: '!' },
  out_of_scope: { title: 'No supported change found', icon: '–' },
};

let scenarios = [];
let activeScenario;
let activeRequest;
let fingerprint = '';
let scenarioSource = 'server';
let viewRevision = 0;
let currentReport;

const guidance = {
  AWS_OBSERVATION_REQUIRED: 'Collect a current AWS observation and generate the report again.',
  AWS_OBSERVATION_STALE: 'Collect a current AWS observation and compare it with the same Terraform plan.',
  BACKUP_STALE: 'Create or select a newer recovery point, then validate its restore.',
  EVIDENCE_REQUIRED: 'Generate a signed recovery record for the target and review the plan again.',
  FRESHNESS_WINDOW_EXPIRED: 'The backup or observation becomes too old before the selected time.',
  COPY_NOT_INDEPENDENT: 'Verify a copy with independent recovery access before proceeding.',
  IDENTITY_MISMATCH: 'Collect evidence for this immutable database identity, even if the database name matches.',
  PLAN_CHANGED: 'Regenerate the review for the current Terraform plan.',
  RECOVERY_DEPENDENCY_CHANGED: 'Keep the dependency available or verify a recovery option that does not use it.',
  RECOVERY_DEPENDENCY_UNKNOWN: 'Confirm whether the planned change affects the dependency before relying on this recovery path.',
  RECOVERY_POINT_EXPIRED: 'Select a recovery point that will still be available when the change is applied.',
  RESTORE_STALE: 'Run a more recent restore drill and attest its application check.',
  SIMULATED_DEPENDENCY_FAILURE: 'This option uses the dependency marked unavailable in the rehearsal.',
  VALIDATION_NOT_SUCCESSFUL: 'Run and attest the application check against the restore.',
};
const timeFormat = new Intl.DateTimeFormat('en', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'UTC',
});

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function asTime(value) {
  if (!value) return 'Unavailable';
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? 'Unavailable' : `${timeFormat.format(date)} UTC`;
}

function fieldList(fields) {
  const list = element('dl', undefined, 'fields');
  for (const [label, value, mono] of fields) {
    const row = element('div');
    const name = element('dt', label, 'field-label');
    const content = element('dd');
    if (value && mono) content.append(element('code', value));
    else content.textContent = value || 'Unavailable';
    row.append(name, content);
    list.append(row);
  }
  return list;
}

function renderTargets(targets) {
  const container = $('targets');
  container.replaceChildren();
  for (const target of targets) {
    const card = element('div', undefined, 'entry');
    card.append(fieldList([
      ['Resource address', target.address, true],
      ['Planned operation', target.operation],
      ['Database identity', target.resourceId, true],
      ['AWS account', target.accountId, true],
      ['Region', target.region, true],
      ['Resource ARN', target.arn, true],
    ]));
    container.append(card);
  }
  if (targets.length === 0) container.append(element('p', 'This plan has no supported database target.'));
}

function renderEvidence(entries) {
  const container = $('evidence');
  container.replaceChildren();
  for (const item of entries) {
    const card = element('div', undefined, 'entry');
    card.append(fieldList([
      ['Database identity', item.resourceId, true],
      ['Recovery point', item.recoveryPointArn, true],
      ['Backup created', asTime(item.backupCreatedAt)],
      ['Restore completed', asTime(item.restoreCompletedAt)],
      ...(item.observedAt ? [['AWS state checked', asTime(item.observedAt)]] : []),
      ['Recovery point expires', asTime(item.backupExpiresAt)],
      ['Recovery vault', item.vaultArn, true],
      ['Encryption key', item.keyArn, true],
    ]));

    if (item.checks?.length) {
      const checks = element('ul', undefined, 'checks');
      checks.setAttribute('aria-label', 'Restore checks');
      for (const check of item.checks) {
        const row = element('li');
        const passed = check.passed === true;
        row.append(element('span', check.name), element('span', passed ? 'Passed' : 'Failed', passed ? 'check-state' : 'check-state failed'));
        checks.append(row);
      }
      card.append(checks);
    } else {
      card.append(element('p', 'No restore checks were recorded.', 'report-note'));
    }
    container.append(card);
  }
  if (entries.length === 0) container.append(element('p', 'No recovery evidence was returned for this plan.'));
}

function renderFindings(findings) {
  const list = $('findings');
  list.replaceChildren();
  for (const finding of findings) {
    const row = element('li');
    const badge = element('code', finding.code, 'finding-code');
    if (finding.code === 'RECOVERY_VERIFIED') badge.classList.add('verified');
    if (finding.code === 'NO_DATABASE_RETIREMENT') badge.classList.add('informational');
    row.append(badge, element('p', finding.message));
    const nextStep = Object.hasOwn(guidance, finding.code) ? guidance[finding.code] : undefined;
    if (nextStep) row.append(element('p', nextStep, 'finding-guidance'));
    if (finding.address) row.append(element('code', finding.address, 'finding-address'));
    if (finding.dependency) {
      row.append(element('span', 'Recovery dependency', 'field-label'),
        element('code', finding.dependency.address, 'finding-address'));
    }
    list.append(row);
  }
  $('findings-section').hidden = findings.length === 0;
}

function renderReviewFingerprints(data) {
  const fields = [];
  if (data.previousReviewDigest) fields.push(['Previous review', data.previousReviewDigest, true]);
  if (data.reviewDigest) fields.push(['Current review', data.reviewDigest, true]);
  $('review-fingerprints').replaceChildren(fieldList(fields));
  $('review-fingerprint-card').hidden = !fields.length;
}

function resourceName(arn) {
  return arn?.split(/[:/]/u).at(-1);
}

function targetKey(address, resourceId) {
  return JSON.stringify([address, resourceId]);
}

function renderRecoveryPaths({ targets, evidence, findings }) {
  const paths = $('recovery-paths');
  paths.replaceChildren();
  const evidenceByTarget = new Map(evidence.map(entry => [targetKey(entry.address, entry.resourceId), entry]));
  const targetsByAddress = new Map();
  for (const target of targets) {
    const list = targetsByAddress.get(target.address) ?? [];
    list.push(target);
    targetsByAddress.set(target.address, list);
  }
  const changesByTarget = new Map();
  for (const item of findings) {
    if (!item.dependency) continue;
    const atAddress = targetsByAddress.get(item.address);
    // Older reports omit the immutable ID. Attribute their finding only when the address is unambiguous.
    const resourceId = item.targetResourceId || (atAddress?.length === 1 ? atAddress[0].resourceId : undefined);
    if (!resourceId) continue;
    const key = targetKey(item.address, resourceId) + ':' + item.dependency.kind;
    changesByTarget.set(key, item);
  }
  for (const target of targets) {
    const identity = targetKey(target.address, target.resourceId);
    const entry = evidenceByTarget.get(identity);
    const container = element('div', undefined, 'path-entry');
    const list = element('ol', undefined, 'path-list');
    const nodes = [
      { kind: 'database', label: 'Database', value: target.resourceId, arn: target.arn },
      { kind: 'snapshot', label: 'Tested recovery point', value: resourceName(entry?.recoveryPointArn), arn: entry?.recoveryPointArn },
      { kind: 'vault', label: 'Recovery vault', value: resourceName(entry?.vaultArn), arn: entry?.vaultArn },
      { kind: 'key', label: 'Encryption key', value: resourceName(entry?.keyArn), arn: entry?.keyArn },
    ];
    for (const node of nodes) {
      const step = element('li', undefined, 'path-step');
      const change = changesByTarget.get(identity + ':' + node.kind);
      if (change) step.dataset.state = change.code === 'RECOVERY_DEPENDENCY_CHANGED' ? 'changed' : 'unknown';
      else if (!node.value) step.dataset.state = 'missing';

      const value = element('span', node.value ?? (node.kind === 'snapshot' ? 'No matching evidence' : 'Unavailable'), 'path-value');
      if (node.arn) value.title = node.arn;
      step.append(element('span', node.label, 'field-label'), value);
      if (change) {
        step.append(element('strong', step.dataset.state === 'changed' ? 'Changed in plan' : 'Change needs review', 'path-status'),
          element('code', change.dependency.address, 'path-address'));
      }
      list.append(step);
    }
    if (targets.length > 1) container.append(element('code', target.address, 'path-address'));
    container.append(list);
    paths.append(container);
  }
  $('path-section').hidden = !targets.length;
}

function setRehearsalReport(data) {
  currentReport = data;
  rehearsalTime.max = String(maxRehearsalMinutes);
  rehearsalTime.value = '0';
  rehearsalDependency.replaceChildren();
  const baseline = element('option', 'No simulated outage');
  baseline.value = '';
  rehearsalDependency.append(baseline);

  const dependencies = new Map();
  for (const option of data.recoveryOptions ?? []) {
    for (const [type, arn] of [
      ['Recovery point', option.recoveryPointArn], ['Vault', option.vaultArn], ['Encryption key', option.keyArn],
    ]) {
      if (arn && !dependencies.has(arn)) dependencies.set(arn, type);
    }
  }
  for (const [arn, type] of dependencies) {
    const [, , , region, account] = arn.split(':');
    const scope = [region, account].filter(Boolean).join(' · ');
    const name = type + ' · ' + resourceName(arn) + (scope ? ' (' + scope + ')' : '');
    const choice = element('option', name);
    choice.value = arn;
    choice.title = arn;
    rehearsalDependency.append(choice);
  }
  $('rehearsal-controls').hidden = !data.recoveryOptions?.length;
  updateRehearsal();
}

function updateRehearsal() {
  if (!currentReport) return;
  const status = $('rehearsal-status');
  const results = $('rehearsal-results');
  results.replaceChildren();
  delete status.dataset.state;
  const selectedDependency = $('rehearsal-selected-dependency');
  selectedDependency.textContent = rehearsalDependency.value;
  selectedDependency.hidden = !rehearsalDependency.value;
  const afterMinutes = rehearsalTime.valueAsNumber;
  if (!Number.isInteger(afterMinutes) || afterMinutes < 0 || afterMinutes > maxRehearsalMinutes) {
    rehearsalTime.setAttribute('aria-invalid', 'true');
    status.textContent = 'Choose a delay from 0 to 10,080 minutes (7 days).';
    return;
  }
  rehearsalTime.removeAttribute('aria-invalid');
  const projection = projectRecoveryOptions(currentReport, {
    afterMinutes,
    failedDependency: rehearsalDependency.value || undefined,
  });
  status.dataset.state = projection.status;
  if (projection.status === 'unavailable') {
    status.textContent = 'This report does not contain enough recovery option data to rehearse every target. Export a new report with a current RestoreGate CLI.';
  } else if (projection.status === 'paths_remain') {
    status.textContent = 'Every target still has at least one recorded recovery option under this simulation.';
  } else {
    status.textContent = 'At least one target would have no remaining recorded recovery option.';
  }

  for (const target of projection.targets) {
    const group = element('section', undefined, 'rehearsal-target');
    const heading = element('h4', target.address);
    const viable = target.options.filter(option => option.projectedBlockers.length === 0).length;
    const summary = element('p', target.options.length
      ? target.resourceId + ' · ' + viable + ' of ' + target.options.length + ' options remain'
      : target.resourceId + ' · No recorded recovery options', 'decision-context');
    group.append(heading, summary);
    const rows = element('ul', undefined, 'rehearsal-option-list');
    for (const option of target.options) {
      const row = element('li', undefined, 'rehearsal-option');
      const survives = option.projectedBlockers.length === 0;
      row.dataset.state = survives ? 'available' : 'blocked';
      const head = element('div', undefined, 'rehearsal-option-head');
      head.append(element('code', resourceName(option.recoveryPointArn)),
        element('strong', survives ? 'Would remain' : 'Would block', 'rehearsal-verdict'));
      row.append(head);
      const identifiers = fieldList([
        ['Recovery point', option.recoveryPointArn, true], ['Vault', option.vaultArn, true], ['Encryption key', option.keyArn, true],
        ...(option.expiresAt ? [['Pass window ends', asTime(option.expiresAt)]] : []),
      ]);
      const details = element('details', undefined, 'rehearsal-option-details');
      details.append(element('summary', 'Option details'), identifiers);
      row.append(element('p', option.decision === 'pass' ? 'Recorded outcome: pass' : 'Recorded outcome: blocked', 'decision-context'));
      if (!survives) {
        const blockers = element('ul', undefined, 'rehearsal-blockers');
        for (const blocker of option.projectedBlockers) {
          const item = element('li');
          item.append(element('code', blocker));
          if (Object.hasOwn(guidance, blocker)) item.append(element('p', guidance[blocker], 'finding-guidance'));
          blockers.append(item);
        }
        row.append(blockers);
      }
      row.append(details);
      rows.append(row);
    }
    group.append(rows);
    results.append(group);
  }
}

function renderReport(context, data) {
  const decision = decisions[data.decision];
  const { findings, targets, evidence } = data;
  const heading = context.imported ? 'Recorded outcome · ' + decision.title : decision.title;

  $('decision-card').dataset.decision = data.decision;
  $('decision-icon').textContent = decision.icon;
  const source = $('source-label');
  source.textContent = context.imported ? 'Local report' : 'Sample scenario';
  source.closest('.environment').dataset.source = context.imported ? 'imported' : 'sample';
  const trust = $('report-trust');
  trust.dataset.source = context.imported ? 'imported' : 'sample';
  trust.textContent = context.imported
    ? (data.mode === 'demo' ? 'Imported sample report. ' : 'Imported report. ') + 'The browser displays its recorded result without verifying the file.'
    : 'Sample scenario. The plan, evidence, and outcomes are synthetic.';
  $('scenario-title').textContent = context.label;
  $('decision-title').textContent = heading;
  const firstBlock = data.decision === 'block' ? findings.find(item => item.code !== 'RECOVERY_VERIFIED') : undefined;
  $('decision-detail').textContent = firstBlock?.message || context.description || '';
  $('decision-context').hidden = !firstBlock || !context.description || firstBlock.message === context.description;
  $('decision-context').textContent = context.description || '';

  fingerprint = typeof data.planDigest === 'string' ? data.planDigest : '';
  $('plan').hidden = !fingerprint;
  const canCopy = Boolean(navigator.clipboard?.writeText);
  const shownFingerprint = canCopy && fingerprint.length > 20 ? `${fingerprint.slice(0, 20)}…` : fingerprint;
  $('plan-digest').textContent = shownFingerprint;
  $('plan-digest').title = fingerprint;
  copyPlan.hidden = !canCopy;
  copyPlan.textContent = 'Copy fingerprint';
  copyStatus.hidden = true;
  copyStatus.textContent = '';

  renderRecoveryPaths(data);
  setRehearsalReport(data);
  renderFindings(findings);
  renderTargets(targets);
  renderEvidence(evidence);
  renderReviewFingerprints(data);
  $('report-note').textContent = context.imported
    ? 'This view shows the outcome recorded in the file. Use the CLI with trusted evidence to verify or refresh a decision.' +
      (data.mode === 'demo' ? ' This file contains sample evidence.' : '')
    : 'This scenario uses sample evidence.';
  report.hidden = false;
  announcement.textContent = context.label + '. ' + heading + '.';
}

async function getJSON(path, signal) {
  const bundled = globalThis.RESTOREGATE_DEMO_DATA;
  if (bundled && Object.hasOwn(bundled, path)) return bundled[path];
  const response = await fetch(path, { signal, headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`Request failed (${response.status})`);
  return response.json();
}

function renderScenarios() {
  scenarioList.replaceChildren();
  for (const scenario of scenarios) {
    const button = element('button', undefined, 'scenario-button');
    button.type = 'button';
    button.setAttribute('aria-pressed', String(scenario.id === activeScenario?.id));
    button.dataset.scenario = scenario.id;
    button.append(element('strong', scenario.label));
    if (scenario.description) button.append(element('small', scenario.description));
    button.addEventListener('click', async () => {
      await selectScenario(scenario);
      if (narrowLayout.matches && activeScenario === scenario && !report.hidden) review.focus();
    });
    scenarioList.append(button);
  }
}

async function selectScenario(scenario) {
  viewRevision += 1;
  importStatus.hidden = true;
  const request = new AbortController();
  activeRequest?.abort();
  activeRequest = request;
  activeScenario = scenario;
  for (const button of scenarioList.children) {
    button.setAttribute('aria-pressed', String(button.dataset.scenario === scenario.id));
  }

  loading.hidden = false;
  loading.textContent = `Loading ${scenario.label}…`;
  report.hidden = true;
  reportError.hidden = true;
  announcement.textContent = '';
  review.setAttribute('aria-busy', 'true');

  try {
    const id = encodeURIComponent(scenario.id);
    const path = scenarioSource === 'static' ? `./data/${id}.json` : `./api/scenarios/${id}`;
    const data = await getJSON(path, request.signal);
    if (activeRequest !== request) return;
    renderReport(scenario, normalizeReviewReport(data));
  } catch (error) {
    if (activeRequest !== request || error.name === 'AbortError') return;
    const message = `The ${scenario.label} review could not be loaded.`;
    $('report-error-text').textContent = message;
    reportError.hidden = false;
    announcement.textContent = message;
  } finally {
    if (activeRequest === request) {
      loading.hidden = true;
      review.setAttribute('aria-busy', 'false');
    }
  }
}

async function showLocalReport(file) {
  const revision = ++viewRevision;
  importStatus.classList.remove('error');
  importStatus.textContent = 'Reading the report…';
  importStatus.hidden = false;

  try {
    const data = await readReviewFile(file);
    if (viewRevision !== revision) return;
    activeRequest?.abort();
    activeRequest = undefined;
    activeScenario = undefined;
    loading.hidden = true;
    reportError.hidden = true;
    review.setAttribute('aria-busy', 'false');
    renderScenarios();
    renderReport({
      label: 'Imported ' + (data.mode === 'demo' ? 'sample report' : 'report'),
      description: 'Evaluated ' + asTime(data.evaluatedAt) + '.',
      imported: true,
    }, data);
    importStatus.textContent = 'Report opened locally.';
    review.focus();
  } catch (error) {
    if (viewRevision !== revision) return;
    importStatus.classList.add('error');
    importStatus.textContent = error.message;
  }
}

async function loadScenarios() {
  const startingRevision = viewRevision;
  scenarioError.hidden = true;
  retryScenarios.disabled = true;
  const showLoading = report.hidden && !activeScenario;
  if (showLoading) {
    loading.hidden = false;
    loading.textContent = 'Loading scenarios…';
    review.setAttribute('aria-busy', 'true');
  }

  try {
    try {
      scenarios = await getJSON('./api/scenarios');
      scenarioSource = 'server';
    } catch {
      scenarios = await getJSON('./data/scenarios.json');
      scenarioSource = 'static';
    }
    if (!Array.isArray(scenarios) || !scenarios.length) throw new Error('No scenarios returned');
    retryScenarios.hidden = true;
    renderScenarios();
    if (viewRevision === startingRevision && !activeScenario && report.hidden) await selectScenario(scenarios[0]);
  } catch {
    scenarioError.textContent = 'Could not load sample scenarios.';
    scenarioError.hidden = false;
    retryScenarios.hidden = false;
    if (viewRevision === startingRevision && report.hidden) announcement.textContent = scenarioError.textContent;
  } finally {
    if (showLoading && !activeScenario) {
      loading.hidden = true;
      review.setAttribute('aria-busy', 'false');
    }
    retryScenarios.disabled = false;
  }
}

$('open-report').addEventListener('click', () => reportFile.click());
reportFile.addEventListener('change', () => {
  const file = reportFile.files?.[0];
  reportFile.value = '';
  if (file) showLocalReport(file);
});
retryScenarios.addEventListener('click', loadScenarios);
$('retry-report').addEventListener('click', () => {
  if (activeScenario) selectScenario(activeScenario);
});
rehearsalTime.addEventListener('input', updateRehearsal);
rehearsalDependency.addEventListener('change', updateRehearsal);
for (const button of document.querySelectorAll('[data-delay]')) {
  button.addEventListener('click', () => {
    rehearsalTime.value = button.dataset.delay;
    updateRehearsal();
  });
}
copyPlan.addEventListener('click', async () => {
  if (!fingerprint) return;
  const value = fingerprint;
  try {
    await navigator.clipboard.writeText(value);
    if (value !== fingerprint) return;
    copyPlan.textContent = 'Copied';
    copyStatus.textContent = 'Plan fingerprint copied.';
    copyStatus.hidden = false;
  } catch {
    if (value !== fingerprint) return;
    $('plan-digest').textContent = value;
    copyStatus.textContent = 'Clipboard unavailable. Select the full fingerprint to copy it.';
    copyStatus.hidden = false;
  }
});

loadScenarios();
