import { evaluatePerformance } from './verification.mjs';

const VOLATILE_METRICS = new Set([
  'latencyP95Ms',
  'sqlDurationP95Ms',
  'heapPeakDeltaP95MiB',
  'heapPeakDeltaP95IncreasePercentMax',
  'latencyP95IncreasePercentMax',
  'heapPeakDeltaIncreasePercentMax',
]);
const ABSOLUTE_MEMORY_MAXIMA = new Set(['heapPeakDeltaMaxMiB', 'processHeapMaxMiB', 'processRssMaxMiB']);

export function evaluateSingleRun({ result, baseline, verification, pointEstimate = false }) {
  if (typeof pointEstimate !== 'boolean') throw new TypeError('pointEstimate must be boolean');
  const evaluated = evaluatePerformance({ result, baseline, verification });
  const decisionMethod = pointEstimate ? 'point_estimate' : 'independent_runs_required';
  if (pointEstimate || evaluated.status === 'incomparable') {
    return { ...evaluated, kind: 'single_run', decisionMethod };
  }
  const checks = evaluated.checks.map((check) => {
    const isVolatile = VOLATILE_METRICS.has(check.name);
    const isPassingMemoryMaximum = ABSOLUTE_MEMORY_MAXIMA.has(check.name) && check.status === 'pass';
    if ((isVolatile || isPassingMemoryMaximum) && ['pass', 'fail'].includes(check.status)) {
      return { ...check, status: 'inconclusive', observedStatus: check.status, reason: 'independent_runs_required' };
    }
    return check;
  });
  let status = evaluated.status === 'insufficient_data' ? 'insufficient_data' : 'pass';
  if (checks.some((check) => check.status === 'fail')) status = 'fail';
  else if (checks.some((check) => check.status === 'insufficient_data')) status = 'insufficient_data';
  else if (checks.some((check) => check.status === 'inconclusive')) status = 'inconclusive';
  return { ...evaluated, status, checks, kind: 'single_run', decisionMethod };
}

export function createSuiteSummary({ results, expectedCount }) {
  if (!Array.isArray(results)) throw new TypeError('results must be an array');
  if (!Number.isInteger(expectedCount) || expectedCount < 1) throw new TypeError('expectedCount must be a positive integer');

  let status = results.length < expectedCount ? 'fail' : 'pass';
  for (const result of results) {
    if (
      result?.fail ||
      result?.status === 'fail' ||
      !['insufficient_data', 'incomparable', 'inconclusive', 'pass', 'fail'].includes(result?.status)
    ) {
      status = 'fail';
      continue;
    }
    if (status === 'fail' || result.status === 'pass') continue;
    if (result.status === 'insufficient_data') status = 'insufficient_data';
    else if (result.status === 'incomparable' && status !== 'insufficient_data') status = 'incomparable';
    else if (result.status === 'inconclusive' && !['insufficient_data', 'incomparable'].includes(status)) status = 'inconclusive';
  }

  return { status, scenarios: results };
}
