import { checkEqualValues, validateReport } from './statistics.mjs';
import { evaluatePerformance, validateVerification } from './verification.mjs';

const INVALID_EXPERIMENT = 'Invalid experiment configuration';
const COMPARABLE_FIELDS = ['schemaVersion', 'mode', 'scenarioFingerprint', 'datasetId', 'workload', 'environment'];
const CONFIDENCE_METRICS = new Set([
  'latencyP95Ms',
  'sqlDurationP95Ms',
  'latencyP95IncreasePercentMax',
  'heapPeakDeltaP95MiB',
  'heapPeakDeltaP95IncreasePercentMax',
]);
const DEFAULT_CONFIDENCE = 0.95;
const DEFAULT_RESAMPLES = 5000;
const DEFAULT_SEED = 20261111;
const DEFAULT_MINIMUM_ROUNDS = 10;
const DEFAULT_PRECISION_PERCENT = 5;
const PERCENTILE = 0.95;
const PERCENT_MULTIPLIER = 100;
const BYTES_PER_MIB = 1024 * 1024;
const OBSERVED_METRICS = new Set(['errorRateMax', 'sqlCountMax', 'sqlCountIncreaseMax']);
const INVALID_RELATIVE_DRIFT_CONFIDENCE = 'Invalid relative drift confidence input';
const INVALID_INJECTED_LATENCY_CONFIDENCE = 'Invalid injected latency confidence input';

function createRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function createWeightedValues(runs, field) {
  const values = [];
  for (const [cluster, run] of runs.entries()) {
    for (const sample of run.samples) {
      if (!sample.success) continue;
      const value = sample[field];
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
      values.push({ value, cluster });
    }
  }
  return values.sort((left, right) => left.value - right.value);
}

function calculateWeightedPercentile(values, weights) {
  const count = values.reduce((total, entry) => total + weights[entry.cluster], 0);
  const rank = Math.ceil(count * PERCENTILE);
  let seen = 0;
  for (const entry of values) {
    seen += weights[entry.cluster];
    if (seen >= rank) return entry.value;
  }
  throw new Error(INVALID_EXPERIMENT);
}

function calculatePercentChange({ baseline, candidate }) {
  if (baseline === 0) return candidate === 0 ? 0 : Infinity;
  return ((candidate - baseline) / baseline) * PERCENT_MULTIPLIER;
}

function toPublicNumber(value) {
  return value === Infinity ? 'unbounded' : value;
}

function validateRelativeDriftWindows({ windows, name }) {
  if (!Array.isArray(windows) || windows.length === 0)
    throw new TypeError(`${INVALID_RELATIVE_DRIFT_CONFIDENCE}: ${name} must be non-empty`);
  for (const [pairIndex, window] of windows.entries()) {
    if (window === null || typeof window !== 'object' || Array.isArray(window))
      throw new TypeError(`${INVALID_RELATIVE_DRIFT_CONFIDENCE}: ${name}[${pairIndex}] must be a window object`);
    for (const windowName of ['first', 'last']) {
      const samples = window[windowName];
      if (!Array.isArray(samples) || samples.length === 0)
        throw new TypeError(`${INVALID_RELATIVE_DRIFT_CONFIDENCE}: ${name}[${pairIndex}].${windowName} must be a non-empty sample array`);
      let successfulSamples = 0;
      for (const [sampleIndex, sample] of samples.entries()) {
        if (sample === null || typeof sample !== 'object' || typeof sample.success !== 'boolean')
          throw new TypeError(
            `${INVALID_RELATIVE_DRIFT_CONFIDENCE}: ${name}[${pairIndex}].${windowName}[${sampleIndex}] must have a boolean success field`,
          );
        if (typeof sample.elapsedMs !== 'number' || !Number.isFinite(sample.elapsedMs) || sample.elapsedMs < 0)
          throw new TypeError(
            `${INVALID_RELATIVE_DRIFT_CONFIDENCE}: ${name}[${pairIndex}].${windowName}[${sampleIndex}].elapsedMs must be finite and nonnegative`,
          );
        if (sample.success) successfulSamples += 1;
      }
      if (successfulSamples === 0)
        throw new TypeError(`${INVALID_RELATIVE_DRIFT_CONFIDENCE}: ${name}[${pairIndex}].${windowName} has no successful samples`);
    }
  }
}

function createWeightedPercentileIndex({ values, clusterCount }) {
  const valuesByCluster = Array.from({ length: clusterCount }, () => []);
  const uniqueValues = [];
  for (const entry of values) {
    valuesByCluster[entry.cluster].push(entry.value);
    if (uniqueValues.length === 0 || uniqueValues[uniqueValues.length - 1] !== entry.value) uniqueValues.push(entry.value);
  }
  const cumulativeCountsByCluster = valuesByCluster.map((clusterValues) => {
    const cumulativeCounts = new Float64Array(uniqueValues.length);
    let valueIndex = 0;
    for (const [rankIndex, value] of uniqueValues.entries()) {
      while (valueIndex < clusterValues.length && clusterValues[valueIndex] <= value) valueIndex += 1;
      cumulativeCounts[rankIndex] = valueIndex;
    }
    return cumulativeCounts;
  });
  return {
    valuesByCluster,
    uniqueValues,
    cumulativeCountsByCluster,
    sampleCountsByCluster: valuesByCluster.map((clusterValues) => clusterValues.length),
  };
}

function calculateIndexedWeightedPercentile({ index, weights }) {
  let totalCount = 0;
  for (let cluster = 0; cluster < weights.length; cluster += 1) totalCount += weights[cluster] * index.sampleCountsByCluster[cluster];
  if (totalCount === 0) throw new Error(INVALID_EXPERIMENT);
  const target = Math.ceil(totalCount * PERCENTILE);
  let low = 0;
  let high = index.uniqueValues.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    let cumulativeCount = 0;
    for (let cluster = 0; cluster < weights.length; cluster += 1)
      cumulativeCount += weights[cluster] * index.cumulativeCountsByCluster[cluster][middle];
    if (cumulativeCount >= target) high = middle;
    else low = middle + 1;
  }
  return index.uniqueValues[low];
}

export function calculateInjectedLatencyConfidence(options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options))
    throw new TypeError(`${INVALID_INJECTED_LATENCY_CONFIDENCE}: options must be an object`);
  const runs = options.runs;
  const confidence = options.confidence === undefined ? DEFAULT_CONFIDENCE : options.confidence;
  const resamples = options.resamples === undefined ? DEFAULT_RESAMPLES : options.resamples;
  const seed = options.seed === undefined ? DEFAULT_SEED : options.seed;
  if (
    !Array.isArray(runs) ||
    runs.length === 0 ||
    !Number.isFinite(confidence) ||
    confidence <= 0 ||
    confidence >= 1 ||
    !Number.isSafeInteger(resamples) ||
    resamples < 2 ||
    !Number.isSafeInteger(seed) ||
    seed < 0 ||
    seed > 0xffffffff
  )
    throw new TypeError(`${INVALID_INJECTED_LATENCY_CONFIDENCE}: invalid options or missing runs`);

  for (const [runIndex, run] of runs.entries()) {
    if (run === null || typeof run !== 'object' || Array.isArray(run) || !Array.isArray(run.samples) || run.samples.length === 0)
      throw new TypeError(`${INVALID_INJECTED_LATENCY_CONFIDENCE}: runs[${runIndex}] must contain samples`);
    let hasSuccessfulSample = false;
    for (const [sampleIndex, sample] of run.samples.entries()) {
      if (sample === null || typeof sample !== 'object' || Array.isArray(sample) || typeof sample.success !== 'boolean')
        throw new TypeError(
          `${INVALID_INJECTED_LATENCY_CONFIDENCE}: runs[${runIndex}].samples[${sampleIndex}] must have a boolean success field`,
        );
      if (
        typeof sample.baseElapsedMs !== 'number' ||
        !Number.isFinite(sample.baseElapsedMs) ||
        sample.baseElapsedMs <= 0 ||
        typeof sample.elapsedMs !== 'number' ||
        !Number.isFinite(sample.elapsedMs) ||
        sample.elapsedMs <= 0 ||
        sample.elapsedMs < sample.baseElapsedMs
      )
        throw new TypeError(`${INVALID_INJECTED_LATENCY_CONFIDENCE}: runs[${runIndex}].samples[${sampleIndex}] has invalid latency values`);
      if (sample.success) hasSuccessfulSample = true;
    }
    if (!hasSuccessfulSample) throw new TypeError(`${INVALID_INJECTED_LATENCY_CONFIDENCE}: runs[${runIndex}] has no successful samples`);
  }

  const baseValues = createWeightedValues(runs, 'baseElapsedMs');
  const totalValues = createWeightedValues(runs, 'elapsedMs');
  if (baseValues === null || totalValues === null || baseValues.length === 0 || totalValues.length === 0)
    throw new TypeError(`${INVALID_INJECTED_LATENCY_CONFIDENCE}: successful latency samples are missing`);
  const rounds = runs.length;
  const baselineWeights = new Array(rounds).fill(1);
  const baselineP95Ms = calculateWeightedPercentile(baseValues, baselineWeights);
  const totalP95Ms = calculateWeightedPercentile(totalValues, baselineWeights);
  const pointEstimate = calculatePercentChange({ baseline: baselineP95Ms, candidate: totalP95Ms });
  if (!Number.isFinite(pointEstimate)) throw new TypeError(`${INVALID_INJECTED_LATENCY_CONFIDENCE}: latency change must be finite`);

  const baseIndex = createWeightedPercentileIndex({ values: baseValues, clusterCount: rounds });
  const totalIndex = createWeightedPercentileIndex({ values: totalValues, clusterCount: rounds });
  const random = createRandom(seed);
  const estimates = [];
  for (let resample = 0; resample < resamples; resample += 1) {
    const weights = new Array(rounds).fill(0);
    for (let draw = 0; draw < rounds; draw += 1) weights[Math.floor(random() * rounds)] += 1;
    const baseline = calculateIndexedWeightedPercentile({ index: baseIndex, weights });
    const total = calculateIndexedWeightedPercentile({ index: totalIndex, weights });
    const estimate = calculatePercentChange({ baseline, candidate: total });
    if (!Number.isFinite(estimate)) throw new TypeError(`${INVALID_INJECTED_LATENCY_CONFIDENCE}: bootstrap latency change must be finite`);
    estimates.push(estimate);
  }
  estimates.sort((left, right) => left - right);
  const tail = (1 - confidence) / 2;
  const lower = estimates[Math.max(0, Math.ceil(tail * resamples) - 1)];
  const upper = estimates[Math.min(resamples - 1, Math.ceil((1 - tail) * resamples) - 1)];
  return {
    pointEstimate,
    ci: { lower, upper },
    confidence,
    resamples,
    seed,
    rounds,
    baselineP95Ms,
    totalP95Ms,
    method: 'paired-cluster-bootstrap-percentile',
    estimand: 'within-candidate base-to-total p95 change',
    unit: 'percent',
    ...(lower === upper
      ? { warning: 'zero-width interval reflects no observed bootstrap variation; it does not rule out unobserved variability' }
      : {}),
  };
}

function calculateRelativeDrift({ baselineEarlyP95, candidateEarlyP95, baselineLateP95, candidateLateP95 }) {
  if (baselineEarlyP95 <= 0 || baselineLateP95 <= 0)
    throw new TypeError(`${INVALID_RELATIVE_DRIFT_CONFIDENCE}: baseline p95 must be greater than zero`);
  const earlyChangePercent = calculatePercentChange({ baseline: baselineEarlyP95, candidate: candidateEarlyP95 });
  const lateChangePercent = calculatePercentChange({ baseline: baselineLateP95, candidate: candidateLateP95 });
  const estimate = lateChangePercent - earlyChangePercent;
  if (!Number.isFinite(estimate)) throw new TypeError(`${INVALID_RELATIVE_DRIFT_CONFIDENCE}: relative drift must be finite`);
  return estimate;
}

export function calculateRelativeDriftConfidence(options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options))
    throw new TypeError(`${INVALID_RELATIVE_DRIFT_CONFIDENCE}: options must be an object`);
  const baselineWindows = options.baselineWindows;
  const candidateWindows = options.candidateWindows;
  const confidence = options.confidence === undefined ? DEFAULT_CONFIDENCE : options.confidence;
  const resamples = options.resamples === undefined ? DEFAULT_RESAMPLES : options.resamples;
  const seed = options.seed === undefined ? DEFAULT_SEED : options.seed;
  if (
    !Array.isArray(baselineWindows) ||
    !Array.isArray(candidateWindows) ||
    baselineWindows.length === 0 ||
    baselineWindows.length !== candidateWindows.length ||
    !Number.isFinite(confidence) ||
    confidence <= 0 ||
    confidence >= 1 ||
    !Number.isSafeInteger(resamples) ||
    resamples < 2 ||
    !Number.isSafeInteger(seed) ||
    seed < 0 ||
    seed > 0xffffffff
  )
    throw new TypeError(`${INVALID_RELATIVE_DRIFT_CONFIDENCE}: invalid options or unpaired process windows`);
  validateRelativeDriftWindows({ windows: baselineWindows, name: 'baselineWindows' });
  validateRelativeDriftWindows({ windows: candidateWindows, name: 'candidateWindows' });

  const rounds = baselineWindows.length;
  const getSortedValues = ({ windows, windowName }) =>
    createWeightedValues(
      windows.map((window) => ({ samples: window[windowName] })),
      'elapsedMs',
    );
  const baselineEarlyValues = getSortedValues({ windows: baselineWindows, windowName: 'first' });
  const candidateEarlyValues = getSortedValues({ windows: candidateWindows, windowName: 'first' });
  const baselineLateValues = getSortedValues({ windows: baselineWindows, windowName: 'last' });
  const candidateLateValues = getSortedValues({ windows: candidateWindows, windowName: 'last' });
  const sortedValues = [baselineEarlyValues, candidateEarlyValues, baselineLateValues, candidateLateValues];
  if (sortedValues.some((values) => values === null || values.length === 0))
    throw new TypeError(`${INVALID_RELATIVE_DRIFT_CONFIDENCE}: each window must contain successful elapsedMs samples`);

  const indices = sortedValues.map((values) => createWeightedPercentileIndex({ values, clusterCount: rounds }));
  for (const index of [indices[0], indices[2]]) {
    for (const clusterValues of index.valuesByCluster) {
      const rank = Math.ceil(clusterValues.length * PERCENTILE);
      if (clusterValues[rank - 1] <= 0)
        throw new TypeError(`${INVALID_RELATIVE_DRIFT_CONFIDENCE}: each process-pair baseline p95 must be greater than zero`);
    }
  }

  const baselineWeights = new Array(rounds).fill(1);
  const pointEstimate = calculateRelativeDrift({
    baselineEarlyP95: calculateWeightedPercentile(baselineEarlyValues, baselineWeights),
    candidateEarlyP95: calculateWeightedPercentile(candidateEarlyValues, baselineWeights),
    baselineLateP95: calculateWeightedPercentile(baselineLateValues, baselineWeights),
    candidateLateP95: calculateWeightedPercentile(candidateLateValues, baselineWeights),
  });
  const random = createRandom(seed);
  const estimates = [];
  for (let resample = 0; resample < resamples; resample += 1) {
    const weights = new Array(rounds).fill(0);
    for (let draw = 0; draw < rounds; draw += 1) weights[Math.floor(random() * rounds)] += 1;
    estimates.push(
      calculateRelativeDrift({
        baselineEarlyP95: calculateIndexedWeightedPercentile({ index: indices[0], weights }),
        candidateEarlyP95: calculateIndexedWeightedPercentile({ index: indices[1], weights }),
        baselineLateP95: calculateIndexedWeightedPercentile({ index: indices[2], weights }),
        candidateLateP95: calculateIndexedWeightedPercentile({ index: indices[3], weights }),
      }),
    );
  }
  estimates.sort((left, right) => left - right);
  const tail = (1 - confidence) / 2;
  const lower = estimates[Math.max(0, Math.ceil(tail * resamples) - 1)];
  const upper = estimates[Math.min(resamples - 1, Math.ceil((1 - tail) * resamples) - 1)];
  return {
    pointEstimate,
    ci: { lower, upper },
    confidence,
    resamples,
    seed,
    rounds,
    method: 'paired-cluster-bootstrap-percentile',
    unit: 'percent_points',
  };
}

function calculateConfidenceCheck({
  name,
  limit,
  candidateRuns,
  baselineRuns,
  confidence,
  resamples,
  seed,
  random,
  precisionPercent,
  equivalencePercent,
}) {
  let field = 'elapsedMs';
  if (name === 'sqlDurationP95Ms') field = 'sqlDurationMs';
  if (name === 'heapPeakDeltaP95MiB' || name === 'heapPeakDeltaP95IncreasePercentMax') field = 'heapPeakDeltaBytes';
  const candidateValues = createWeightedValues(candidateRuns, field);
  const isRegression = name === 'latencyP95IncreasePercentMax' || name === 'heapPeakDeltaP95IncreasePercentMax';
  const baselineValues = isRegression ? createWeightedValues(baselineRuns, field) : null;
  if (candidateValues === null || (isRegression && baselineValues === null))
    return { name, limit, status: 'insufficient_data', reason: 'metric missing or incomplete' };
  const rounds = candidateRuns.length;
  const baselineWeights = new Array(rounds).fill(1);
  const candidatePoint = calculateWeightedPercentile(candidateValues, baselineWeights);
  const baselinePoint = baselineValues === null ? null : calculateWeightedPercentile(baselineValues, baselineWeights);
  let pointEstimate = candidatePoint;
  if (baselinePoint !== null) pointEstimate = calculatePercentChange({ baseline: baselinePoint, candidate: candidatePoint });
  else if (field === 'heapPeakDeltaBytes') pointEstimate /= BYTES_PER_MIB;
  const estimates = [];
  for (let index = 0; index < resamples; index += 1) {
    const weights = new Array(rounds).fill(0);
    for (let draw = 0; draw < rounds; draw += 1) weights[Math.floor(random() * rounds)] += 1;
    const candidate = calculateWeightedPercentile(candidateValues, weights);
    if (baselineValues === null) {
      estimates.push(field === 'heapPeakDeltaBytes' ? candidate / BYTES_PER_MIB : candidate);
      continue;
    }
    const baseline = calculateWeightedPercentile(baselineValues, weights);
    estimates.push(calculatePercentChange({ baseline, candidate }));
  }
  estimates.sort((left, right) => left - right);
  const tail = (1 - confidence) / 2;
  const lower = estimates[Math.max(0, Math.ceil(tail * resamples) - 1)];
  const upper = estimates[Math.min(resamples - 1, Math.ceil((1 - tail) * resamples) - 1)];
  let status = 'inconclusive';
  if (lower > limit) status = 'fail';
  else if (upper <= limit) status = 'pass';
  const relativeDetails = {};
  if (isRegression) {
    let changeDirection = 'unresolved';
    if (lower > 0) changeDirection = field === 'heapPeakDeltaBytes' ? 'higher' : 'slower';
    else if (upper < 0) changeDirection = field === 'heapPeakDeltaBytes' ? 'lower' : 'faster';
    const halfWidth = Number.isFinite(lower) && Number.isFinite(upper) ? (upper - lower) / 2 : Infinity;
    relativeDetails.changeDirection = changeDirection;
    relativeDetails.precision = {
      halfWidthPercent: toPublicNumber(halfWidth),
      targetHalfWidthPercent: precisionPercent,
      adequate: halfWidth <= precisionPercent,
    };
    relativeDetails.equivalence = {
      marginPercent: equivalencePercent,
      status: lower >= -equivalencePercent && upper <= equivalencePercent ? 'pass' : 'inconclusive',
    };
  }
  let unit = 'ms';
  if (isRegression) unit = 'percent';
  else if (field === 'heapPeakDeltaBytes') unit = 'MiB';
  return {
    name,
    limit,
    kind: 'confidence',
    population: 'successful_requests',
    pointEstimate: toPublicNumber(pointEstimate),
    ci: { lower: toPublicNumber(lower), upper: toPublicNumber(upper) },
    confidence,
    resamples,
    seed,
    method: baselineValues === null ? 'cluster-bootstrap-percentile' : 'paired-cluster-bootstrap-percentile',
    unit,
    rounds,
    status,
    ...relativeDetails,
    ...(lower === upper
      ? { warning: 'zero-width interval reflects no observed bootstrap variation; it does not rule out unobserved variability' }
      : {}),
  };
}

function collectRunIssues({ runs, name, reference, seenRunIds, seenProcessIds }) {
  const reasons = [];
  let fingerprint;
  let controlDelay;
  let controlWork;
  for (const [index, run] of runs.entries()) {
    const reportReasons = [];
    validateReport({ report: run, name: `${name}[${index}]`, reasons: reportReasons });
    if (reportReasons.length > 0) reasons.push(...reportReasons);
    if (typeof run?.runId !== 'string' || run.runId.length === 0 || seenRunIds.has(run.runId))
      reasons.push(`${name}[${index}] runId missing or duplicated`);
    else seenRunIds.add(run.runId);
    if (typeof run?.processInstanceId !== 'string' || run.processInstanceId.length === 0 || seenProcessIds.has(run.processInstanceId))
      reasons.push(`${name}[${index}] processInstanceId missing or duplicated`);
    else seenProcessIds.add(run.processInstanceId);
    if (typeof run?.source?.fingerprint !== 'string' || run.source.fingerprint.length === 0)
      reasons.push(`${name}[${index}] source fingerprint missing`);
    else if (fingerprint === undefined) fingerprint = run.source.fingerprint;
    else if (fingerprint !== run.source.fingerprint) reasons.push(`${name} source fingerprint differs within group`);
    const delay = run?.validationControlDelayMs === undefined ? 0 : run.validationControlDelayMs;
    if (typeof delay !== 'number' || !Number.isFinite(delay) || delay < 0)
      reasons.push(`${name}[${index}].validationControlDelayMs is invalid`);
    else if (controlDelay === undefined) controlDelay = delay;
    else if (controlDelay !== delay) reasons.push(`${name} validationControlDelayMs differs within group`);
    const work = run?.validationControlWorkPercent ?? 0;
    if (!Number.isFinite(work) || work < 0 || work > 100) reasons.push(`${name}[${index}].validationControlWorkPercent is invalid`);
    else if (controlWork === undefined) controlWork = work;
    else if (controlWork !== work) reasons.push(`${name} validationControlWorkPercent differs within group`);
    if (run && reference) {
      for (const field of COMPARABLE_FIELDS)
        if (!checkEqualValues(run[field], reference[field])) reasons.push(`${name}[${index}].${field} differs`);
    }
  }
  return reasons;
}

export function evaluateExperiment({
  baselineRuns = [],
  candidateRuns = [],
  verification,
  confidence = DEFAULT_CONFIDENCE,
  resamples = DEFAULT_RESAMPLES,
  seed = DEFAULT_SEED,
  minimumRounds = DEFAULT_MINIMUM_ROUNDS,
  precisionPercent = DEFAULT_PRECISION_PERCENT,
  equivalencePercent = precisionPercent,
  paired = true,
}) {
  if (
    !Array.isArray(baselineRuns) ||
    !Array.isArray(candidateRuns) ||
    !Number.isFinite(confidence) ||
    confidence <= 0 ||
    confidence >= 1 ||
    !Number.isSafeInteger(resamples) ||
    resamples < 2 ||
    !Number.isSafeInteger(seed) ||
    seed < 0 ||
    seed > 0xffffffff ||
    !Number.isSafeInteger(minimumRounds) ||
    minimumRounds < 2 ||
    !Number.isFinite(precisionPercent) ||
    precisionPercent <= 0 ||
    !Number.isFinite(equivalencePercent) ||
    equivalencePercent <= 0 ||
    typeof paired !== 'boolean'
  )
    throw new TypeError(INVALID_EXPERIMENT);
  validateVerification(verification, { mode: candidateRuns[0]?.mode, memoryMode: candidateRuns[0]?.environment?.memoryMode });
  if (candidateRuns.length === 0) return { status: 'insufficient_data', checks: [], reasons: ['candidate runs missing'] };
  const hasRegression = Object.keys(verification.regression ?? {}).length > 0;
  if (hasRegression && baselineRuns.length === 0) return { status: 'incomparable', checks: [], reasons: ['baseline runs required'] };
  if (baselineRuns.length > 0 && (!paired || baselineRuns.length !== candidateRuns.length))
    return { status: 'incomparable', checks: [], reasons: ['paired runs must have equal lengths'] };
  const seenRunIds = new Set();
  const seenProcessIds = new Set();
  const reference = candidateRuns[0];
  const reasons = [
    ...collectRunIssues({ runs: candidateRuns, name: 'candidate', reference, seenRunIds, seenProcessIds }),
    ...collectRunIssues({ runs: baselineRuns, name: 'baseline', reference, seenRunIds, seenProcessIds }),
  ];
  if (reasons.length > 0) return { status: 'incomparable', checks: [], reasons };
  const runs = [...baselineRuns, ...candidateRuns];
  if (runs.some((run) => run.correctnessPassed === false)) return { status: 'fail', checks: [], reasons: ['response validation failed'] };
  if (verification.absolute?.errorRateMax === undefined && runs.some((run) => run.summary.errors > 0))
    return { status: 'fail', checks: [], reasons: ['request failed without an error-rate budget'] };
  const signatures = new Set(runs.map((run) => run.resultSignature ?? null));
  if (signatures.size > 1) return { status: 'fail', checks: [], reasons: ['result signatures differ'] };
  const checks = [];
  const random = createRandom(seed);
  for (const criteria of Object.values(verification)) {
    for (const [name, limit] of Object.entries(criteria ?? {})) {
      if (CONFIDENCE_METRICS.has(name)) {
        checks.push(
          calculateConfidenceCheck({
            name,
            limit,
            candidateRuns,
            baselineRuns,
            confidence,
            resamples,
            seed,
            random,
            precisionPercent,
            equivalencePercent,
          }),
        );
        continue;
      }
      let observations;
      if (name === 'sqlCountIncreaseMax' || name === 'heapPeakDeltaIncreasePercentMax') {
        observations = candidateRuns.map((result, index) => {
          const baseline = baselineRuns[index];
          const metric = name === 'sqlCountIncreaseMax' ? 'sqlCount' : 'heapPeakDeltaBytes';
          const current = result.summary[metric];
          const previous = baseline.summary[metric];
          if (
            current === null ||
            previous === null ||
            current.count !== result.summary.attempts ||
            previous.count !== baseline.summary.attempts
          )
            return { status: 'insufficient_data', checks: [] };
          const change =
            name === 'sqlCountIncreaseMax'
              ? current.max - previous.max
              : calculatePercentChange({ baseline: previous.max, candidate: current.max });
          const status = change <= limit ? 'pass' : 'fail';
          const difference = name === 'sqlCountIncreaseMax' ? { change } : { changePercent: toPublicNumber(change) };
          return { status, checks: [{ name, actual: current.max, baseline: previous.max, ...difference, limit, status }] };
        });
      } else {
        const runsToCheck = name === 'errorRateMax' ? runs : candidateRuns;
        observations = runsToCheck.map((result) => {
          const absolute = { [name]: limit };
          if (verification.absolute?.errorRateMax !== undefined) absolute.errorRateMax = verification.absolute.errorRateMax;
          return evaluatePerformance({ result, verification: { absolute } });
        });
      }
      const violations = observations.filter((observation) => observation.status === 'fail');
      if (name === 'heapPeakDeltaIncreasePercentMax') {
        if (observations.some((observation) => observation.status === 'insufficient_data' || observation.status === 'incomparable')) {
          checks.push({ name, limit, status: 'insufficient_data', reason: 'metric missing or incomplete' });
          continue;
        }
        checks.push({
          name,
          limit,
          kind: 'maximum',
          status: 'inconclusive',
          observedStatus: violations.length > 0 ? 'fail' : 'pass',
          reason: 'uncertainty estimate unavailable for relative maximum metric',
          observations: observations.map((observation) => observation.checks[0]),
        });
        continue;
      }
      if (violations.length > 0) {
        checks.push({
          name,
          limit,
          kind: 'observed',
          status: 'fail',
          reason: 'observed limit violation',
          observations: violations.map((observation) => observation.checks.find((check) => check.name === name) ?? observation.checks[0]),
        });
        continue;
      }
      if (observations.some((observation) => observation.status === 'insufficient_data' || observation.status === 'incomparable')) {
        checks.push({ name, limit, status: 'insufficient_data', reason: 'metric missing or incomplete' });
        continue;
      }
      if (OBSERVED_METRICS.has(name)) {
        checks.push({
          name,
          limit,
          kind: 'observed',
          status: 'pass',
          observations: observations.map((observation) => observation.checks.find((check) => check.name === name) ?? observation.checks[0]),
        });
        continue;
      }
      checks.push({ name, limit, kind: 'maximum', status: 'inconclusive', reason: 'uncertainty estimate unavailable for maximum metric' });
    }
  }
  const lowRoundReasons =
    candidateRuns.length < minimumRounds ? [`minimum independent rounds not met: ${candidateRuns.length} < ${minimumRounds}`] : [];
  if (lowRoundReasons.length > 0) {
    for (const check of checks) {
      if (check.kind === 'confidence') {
        check.status = 'inconclusive';
        check.reason = lowRoundReasons[0];
        if (check.precision !== undefined) {
          check.changeDirection = 'unresolved';
          check.precision.adequate = false;
          check.equivalence.status = 'inconclusive';
        }
      }
    }
  }
  const details = lowRoundReasons.length > 0 ? { reasons: lowRoundReasons } : {};
  if (checks.some((check) => check.status === 'fail')) return { status: 'fail', checks, ...details };
  if (checks.some((check) => check.status === 'insufficient_data')) return { status: 'insufficient_data', checks, ...details };
  if (lowRoundReasons.length > 0 && checks.some((check) => !OBSERVED_METRICS.has(check.name)))
    return { status: 'inconclusive', checks, ...details };
  if (checks.some((check) => check.status !== 'pass')) return { status: 'inconclusive', checks, ...details };
  return { status: 'pass', checks, ...details };
}
