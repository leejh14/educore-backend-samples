const INVALID_VALUES = 'Values must be finite nonnegative numbers';
const INVALID_SAMPLES = 'Samples must contain valid elapsedMs and success values';
const INVALID_DURATION = 'Measured duration must be a finite positive number';
const OPTIONAL_METRICS = ['sqlCount', 'sqlDurationMs', 'sqlMaxParameters', 'heapPeakDeltaBytes', 'rssPeakDeltaBytes'];
const WORKLOAD_FIELDS = ['warmup', 'iterations', 'concurrency', 'timeoutMs'];
const ENVIRONMENT_FIELDS = ['nodeVersion', 'platform', 'arch', 'cpuModel', 'cpuCount', 'instrumentation', 'memoryMode'];

export function checkNonnegative(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function calculateStatistics(values) {
  if (!Array.isArray(values) || values.some((value) => !checkNonnegative(value))) {
    throw new TypeError(INVALID_VALUES);
  }
  if (values.length === 0) return null;
  const sortedValues = [...values].sort((left, right) => left - right);
  const percentile = (fraction) => sortedValues[Math.ceil(fraction * sortedValues.length) - 1];
  return {
    count: sortedValues.length,
    min: sortedValues[0],
    max: sortedValues[sortedValues.length - 1],
    mean: sortedValues.reduce((sum, value) => sum + value / sortedValues.length, 0),
    p50: percentile(0.5),
    p95: percentile(0.95),
    p99: percentile(0.99),
  };
}

export function createRunSummary({ samples, measuredDurationMs }) {
  if (
    !Array.isArray(samples) ||
    samples.some(
      (sample) =>
        sample === null ||
        typeof sample !== 'object' ||
        !checkNonnegative(sample.elapsedMs) ||
        typeof sample.success !== 'boolean' ||
        OPTIONAL_METRICS.some((field) => sample[field] !== undefined && !checkNonnegative(sample[field])),
    )
  ) {
    throw new TypeError(INVALID_SAMPLES);
  }
  if (!checkNonnegative(measuredDurationMs) || measuredDurationMs === 0) throw new TypeError(INVALID_DURATION);
  const successes = samples.filter((sample) => sample.success).length;
  const summary = {
    attempts: samples.length,
    successes,
    errors: samples.length - successes,
    errorRate: samples.length === 0 ? null : (samples.length - successes) / samples.length,
    throughputPerSecond: (samples.length / measuredDurationMs) * 1000,
    measuredDurationMs,
    successfulLatencyMs: calculateStatistics(samples.filter((sample) => sample.success).map((sample) => sample.elapsedMs)),
    allLatencyMs: calculateStatistics(samples.map((sample) => sample.elapsedMs)),
  };
  for (const field of OPTIONAL_METRICS) {
    summary[field] = calculateStatistics(samples.filter((sample) => sample[field] !== undefined).map((sample) => sample[field]));
  }
  return summary;
}

export function checkEqualValues(left, right) {
  if (Object.is(left, right)) return true;
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key, index) => key === rightKeys[index] && checkEqualValues(left[key], right[key]))
  );
}

export function validateReport({ report, name, reasons }) {
  if (report === null || typeof report !== 'object' || Array.isArray(report)) {
    reasons.push(`${name} report is missing or invalid`);
    return;
  }
  for (const field of ['schemaVersion', 'mode', 'scenarioFingerprint', 'datasetId']) {
    if (report[field] === undefined || report[field] === null || report[field] === '') reasons.push(`${name}.${field} is missing`);
  }
  if (report.schemaVersion !== 1) reasons.push(`${name}.schemaVersion is unsupported`);
  if (!['graphql', 'usecase'].includes(report.mode)) reasons.push(`${name}.mode is invalid`);
  for (const [group, fields] of [
    ['workload', WORKLOAD_FIELDS],
    ['environment', ENVIRONMENT_FIELDS],
  ]) {
    if (report[group] === null || typeof report[group] !== 'object' || Array.isArray(report[group])) {
      reasons.push(`${name}.${group} is missing or invalid`);
      continue;
    }
    for (const field of fields) {
      if (report[group][field] === undefined || report[group][field] === null || report[group][field] === '')
        reasons.push(`${name}.${group}.${field} is missing`);
    }
  }
  if (report.resultSignature !== undefined && (typeof report.resultSignature !== 'string' || report.resultSignature.length === 0))
    reasons.push(`${name}.resultSignature is invalid`);
  try {
    const calculated = createRunSummary({ samples: report.samples, measuredDurationMs: report.summary?.measuredDurationMs });
    if (calculated.attempts === 0 || calculated.successes === 0) reasons.push(`${name} has no successful latency samples`);
    if (!Number.isInteger(report.workload?.iterations) || calculated.attempts !== report.workload.iterations)
      reasons.push(`${name} sample count does not match workload.iterations`);
    for (const field of Object.keys(calculated)) {
      if (!checkEqualValues(report.summary?.[field], calculated[field])) reasons.push(`${name}.summary.${field} does not match samples`);
    }
  } catch (error) {
    reasons.push(`${name} has invalid samples or summary: ${error.message}`);
  }
}

export function calculateRegression({ baseline, candidate }) {
  if (baseline === 0) return candidate === 0 ? 0 : 'unbounded';
  return ((candidate - baseline) / baseline) * 100;
}
