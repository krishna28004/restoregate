import { demoClock, loadScenario } from '../fixtures/scenarios.mjs';
import { reviewPlan } from '../src/gate.mjs';

function evaluate(id, expectedPlanDigest) {
  const { plan, payload } = loadScenario(id);
  return reviewPlan({ planBytes: JSON.stringify(plan), evidence: payload, demo: true, now: demoClock, expectedPlanDigest });
}

export function getScenarioReport(id) {
  if (id !== 'changed-plan') return evaluate(id);
  const old = evaluate('healthy');
  return { ...evaluate(id, old.planDigest), previousReviewDigest: old.reviewDigest };
}
