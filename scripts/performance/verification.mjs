import { calculateRegression, checkEqualValues, validateReport } from './statistics.mjs';

const INVALID_VERIFICATION = 'Invalid performance verification criteria';
const BYTES_PER_MIB = 1024 * 1024;
const ABSOLUTE_FIELDS = [
  'latencyP95Ms',
  'sqlCountMax',
  'sqlDurationP95Ms',
  'heapPeakDeltaMaxMiB',
  'heapPeakDeltaP95MiB',
  'processHeapMaxMiB',
  'processRssMaxMiB',
  'errorRateMax',
];
const REGRESSION_FIELDS = [
  'latencyP95IncreasePercentMax',
  'heapPeakDeltaIncreasePercentMax',
  'heapPeakDeltaP95IncreasePercentMax',
  'sqlCountIncreaseMax',
];

function checkNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function validateVerification(verification, { mode, memoryMode } = {}) {
  if (verification === null || typeof verification !== 'object' || Array.isArray(verification)) throw new TypeError(INVALID_VERIFICATION);
  if (Object.keys(verification).some((key) => !['absolute', 'regression'].includes(key))) throw new TypeError(INVALID_VERIFICATION);
  let count = 0;
  for (const [group, fields] of [
    ['absolute', ABSOLUTE_FIELDS],
    ['regression', REGRESSION_FIELDS],
  ]) {
    const criteria = verification[group];
    if (criteria === undefined) continue;
    if (criteria === null || typeof criteria !== 'object' || Array.isArray(criteria)) throw new TypeError(INVALID_VERIFICATION);
    for (const [field, value] of Object.entries(criteria)) {
      if (!fields.includes(field) || !checkNumber(value) || (field === 'errorRateMax' && value > 1))
        throw new TypeError(INVALID_VERIFICATION);
      count += 1;
    }
  }
  if (count === 0) throw new TypeError(INVALID_VERIFICATION);
  const needsHeap =
    verification.absolute?.heapPeakDeltaMaxMiB !== undefined ||
    verification.regression?.heapPeakDeltaIncreasePercentMax !== undefined ||
    verification.absolute?.heapPeakDeltaP95MiB !== undefined ||
    verification.regression?.heapPeakDeltaP95IncreasePercentMax !== undefined;
  if (
    needsHeap &&
    ((mode !== undefined && mode !== 'usecase') || (memoryMode !== undefined && !['natural', 'forced-gc'].includes(memoryMode)))
  )
    throw new TypeError(INVALID_VERIFICATION);
  return verification;
}

function findMetric({ report, name }) {
  const summary = report.summary;
  if (name === 'latencyP95Ms' || name === 'latencyP95IncreasePercentMax') return summary.successfulLatencyMs?.p95 ?? null;
  if (name === 'errorRateMax') return summary.errorRate;
  const fields = {
    sqlCountMax: ['sqlCount', 'max'],
    sqlCountIncreaseMax: ['sqlCount', 'max'],
    sqlDurationP95Ms: ['sqlDurationMs', 'p95'],
    heapPeakDeltaMaxMiB: ['heapPeakDeltaBytes', 'max'],
    heapPeakDeltaP95MiB: ['heapPeakDeltaBytes', 'p95'],
    heapPeakDeltaP95IncreasePercentMax: ['heapPeakDeltaBytes', 'p95'],
    heapPeakDeltaIncreasePercentMax: ['heapPeakDeltaBytes', 'max'],
  };
  if (fields[name] !== undefined) {
    const [field, statistic] = fields[name];
    const value = summary[field];
    if (value === null || value === undefined || value.count !== summary.attempts || !checkNumber(value[statistic])) return null;
    return ['heapPeakDeltaMaxMiB', 'heapPeakDeltaP95MiB'].includes(name) ? value[statistic] / BYTES_PER_MIB : value[statistic];
  }
  const metric = name === 'processHeapMaxMiB' ? 'heapUsedPeakBytes' : 'rssPeakBytes';
  const processMetrics = report.processMetrics;
  if (!checkNumber(processMetrics?.[metric]) || !Array.isArray(processMetrics.samples) || processMetrics.samples.length === 0) return null;
  const sampleField = metric === 'heapUsedPeakBytes' ? 'heapUsedBytes' : 'rssBytes';
  if (processMetrics.samples.some((sample) => !checkNumber(sample?.[sampleField]))) return null;
  const peak = processMetrics.samples.reduce((maximum, sample) => Math.max(maximum, sample[sampleField]), 0);
  if (peak !== processMetrics[metric]) return null;
  return peak / BYTES_PER_MIB;
}

function collectComparisonReasons({ baseline, result }) {
  const reasons = [];
  validateReport({ report: baseline, name: 'baseline', reasons });
  if (baseline?.correctnessPassed === false) reasons.push('baseline correctness failed');
  if (baseline?.summary?.errors > 0) reasons.push('baseline contains failed requests');
  if (reasons.length > 0) return reasons;
  for (const field of ['schemaVersion', 'mode', 'scenarioFingerprint', 'datasetId', 'workload', 'environment']) {
    if (!checkEqualValues(baseline[field], result[field])) reasons.push(`${field} differs`);
  }
  if ((baseline.resultSignature === undefined) !== (result.resultSignature === undefined))
    reasons.push('resultSignature availability differs');
  return reasons;
}

export function evaluatePerformance({ result, baseline, verification }) {
  validateVerification(verification, { mode: result?.mode, memoryMode: result?.environment?.memoryMode });
  const reasons = [];
  validateReport({ report: result, name: 'result', reasons });
  if (reasons.length > 0) return { status: 'insufficient_data', checks: [], reasons };
  if (result.correctnessPassed === false)
    return { status: 'fail', checks: [{ name: 'correctness', actual: false, limit: true, status: 'fail' }] };
  if (result.summary.errors > 0 && verification.absolute?.errorRateMax === undefined)
    return { status: 'fail', checks: [{ name: 'errorRateMax', actual: result.summary.errorRate, limit: 0, status: 'fail' }] };
  if (verification.regression !== undefined && Object.keys(verification.regression).length > 0 && baseline === undefined)
    return { status: 'incomparable', checks: [], reasons: ['baseline is required'] };
  if (baseline !== undefined) {
    const comparisonReasons = collectComparisonReasons({ baseline, result });
    if (comparisonReasons.length > 0) return { status: 'incomparable', checks: [], reasons: comparisonReasons };
  }
  const checks = [];
  for (const [name, limit] of Object.entries(verification.absolute ?? {})) {
    const actual = findMetric({ report: result, name });
    if (!checkNumber(actual)) {
      checks.push({ name, actual: null, limit, status: 'insufficient_data', reason: 'metric missing or incomplete' });
      continue;
    }
    checks.push({ name, actual, limit, status: actual <= limit ? 'pass' : 'fail' });
  }
  for (const [name, limit] of Object.entries(verification.regression ?? {})) {
    const actual = findMetric({ report: result, name });
    const previous = findMetric({ report: baseline, name });
    if (!checkNumber(actual) || !checkNumber(previous)) {
      checks.push({ name, actual, baseline: previous, limit, status: 'insufficient_data', reason: 'metric missing or incomplete' });
      continue;
    }
    const change = name === 'sqlCountIncreaseMax' ? actual - previous : calculateRegression({ baseline: previous, candidate: actual });
    checks.push({
      name,
      actual,
      baseline: previous,
      ...(name === 'sqlCountIncreaseMax' ? { change } : { changePercent: change }),
      limit,
      status: typeof change === 'number' && change <= limit ? 'pass' : 'fail',
    });
  }
  if (baseline?.resultSignature !== undefined && baseline.resultSignature !== result.resultSignature)
    checks.push({
      name: 'resultSignature',
      actual: result.resultSignature,
      baseline: baseline.resultSignature,
      limit: null,
      status: 'fail',
    });
  if (checks.some((check) => check.status === 'fail')) return { status: 'fail', checks };
  if (checks.some((check) => check.status === 'insufficient_data')) return { status: 'insufficient_data', checks };
  return { status: 'pass', checks };
}
