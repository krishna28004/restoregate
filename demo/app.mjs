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
    if (finding.address) row.append(element('code', finding.address, 'finding-address'));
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

function renderReport(scenario, data) {
  if (!data || data.schemaVersion !== 1 || !Object.hasOwn(decisions, data.decision)) {
    throw new Error('Unsupported review response');
  }
  const decision = decisions[data.decision];
  const findings = data.findings || [];
  const targets = data.targets || [];
  const evidence = data.evidence || [];

  $('decision-card').dataset.decision = data.decision;
  $('decision-icon').textContent = decision.icon;
  $('scenario-title').textContent = scenario.label;
  $('decision-title').textContent = decision.title;
  $('decision-detail').textContent = scenario.description || '';

  fingerprint = typeof data.planDigest === 'string' ? data.planDigest : '';
  $('plan').hidden = !fingerprint;
  const canCopy = Boolean(navigator.clipboard?.writeText);
  const shownFingerprint = canCopy && fingerprint.length > 20 ? `${fingerprint.slice(0, 20)}…` : fingerprint;
  $('plan-digest').textContent = shownFingerprint;
  $('plan-digest').title = fingerprint;
  copyPlan.hidden = !canCopy;
  copyPlan.textContent = 'Copy fingerprint';

  renderFindings(findings);
  renderTargets(targets);
  renderEvidence(evidence);
  renderReviewFingerprints(data);
  $('report-note').textContent = data.mode === 'signed'
    ? 'This scenario uses signed evidence. Preview decisions do not apply Terraform plans.'
    : 'This scenario uses fixture data. The demo never applies a Terraform plan or changes AWS resources.';
  report.hidden = false;
  announcement.textContent = `${scenario.label}. ${decision.title}.`;
}

async function getJSON(path, signal) {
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
    button.addEventListener('click', () => selectScenario(scenario));
    scenarioList.append(button);
  }
}

async function selectScenario(scenario) {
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
    renderReport(scenario, data);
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

async function loadScenarios() {
  scenarioError.hidden = true;
  retryScenarios.disabled = true;
  loading.hidden = false;
  loading.textContent = 'Loading scenarios…';
  review.setAttribute('aria-busy', 'true');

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
    await selectScenario(scenarios[0]);
  } catch {
    loading.hidden = true;
    scenarioError.textContent = 'Could not load scenarios. Check that the demo server is running.';
    scenarioError.hidden = false;
    retryScenarios.hidden = false;
    review.setAttribute('aria-busy', 'false');
    announcement.textContent = scenarioError.textContent;
  } finally {
    retryScenarios.disabled = false;
  }
}

retryScenarios.addEventListener('click', loadScenarios);
$('retry-report').addEventListener('click', () => {
  if (activeScenario) selectScenario(activeScenario);
});
copyPlan.addEventListener('click', async () => {
  if (!fingerprint) return;
  const value = fingerprint;
  try {
    await navigator.clipboard.writeText(value);
    if (value !== fingerprint) return;
    copyPlan.textContent = 'Copied';
    announcement.textContent = 'Plan fingerprint copied.';
  } catch {
    announcement.textContent = 'Could not copy the plan fingerprint.';
  }
});

loadScenarios();
