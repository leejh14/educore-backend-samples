import { calculateRegression, calculateStatistics, checkEqualValues, checkNonnegative, validateReport } from './statistics.mjs';
import { calculateRelativeDriftConfidence } from './confidence.mjs';
import { MEASUREMENT_TARGETS, MEASUREMENT_TARGET_STABLE_WINDOW, MEASUREMENT_TARGET_FIXED_WINDOW } from './experiment.mjs';

const MINIMUM_SEGMENT_SAMPLES = 20;
const MINIMUM_RUNS = 2;
const DEFAULT_BLOCK_COUNT = 5;
const DEFAULT_MAXIMUM_DRIFT_PERCENT = 5;
const DEFAULT_MINIMUM_DURATION_MS = 5000;
const INVALID_OPTIONS = 'Invalid measurement quality options';
const MINIMUM_MATCHED_WINDOW_SAMPLES = 1000;
const MAXIMUM_CROSS_PROCESS_CLOCK_SKEW_MS = 1;
const DEFAULT_MINIMUM_DRIFT_ROUNDS = 10;
const FIXED_WINDOW_DIAGNOSTIC_WARNINGS = new Set(['RELATIVE_EARLY_LATE_DRIFT', 'SHORT_MEASUREMENT']);

function getP95(samples) {
  const latencies = samples.filter((sample) => sample.success).map((sample) => sample.elapsedMs);
  return { successfulSamples: latencies.length, p95Ms: calculateStatistics(latencies)?.p95 ?? null };
}

function getBlockSamples({ samples, index, blockCount }) {
  const start = Math.floor((index * samples.length) / blockCount);
  const end = Math.floor(((index + 1) * samples.length) / blockCount);
  return { start, end, samples: samples.slice(start, end) };
}

function getSegments(samples) {
  const size = Math.floor(samples.length / 3);
  return { first: samples.slice(0, size), last: samples.slice(samples.length - size) };
}

function getEarlyLate(first, last) {
  const firstStatistics = getP95(first);
  const lastStatistics = getP95(last);
  const firstP95Ms = firstStatistics.p95Ms;
  const lastP95Ms = lastStatistics.p95Ms;
  const changePercent =
    firstP95Ms === null || lastP95Ms === null ? null : calculateRegression({ baseline: firstP95Ms, candidate: lastP95Ms });
  return {
    firstP95Ms,
    lastP95Ms,
    firstSuccessfulSamples: firstStatistics.successfulSamples,
    lastSuccessfulSamples: lastStatistics.successfulSamples,
    changePercent,
  };
}

function checkDrift(value, maximumDriftPercent) {
  return value === 'unbounded' || (typeof value === 'number' && Math.abs(value) > maximumDriftPercent);
}

function getProcessMetrics(report) {
  const metrics = {};
  for (const key of ['gcCount', 'gcDurationMs', 'cpuUserMs', 'cpuSystemMs']) {
    metrics[key] = checkNonnegative(report.processMetrics?.[key]) ? report.processMetrics[key] : null;
  }
  return metrics;
}

export function analyzeMeasurementQuality({
  runs,
  blockCount = DEFAULT_BLOCK_COUNT,
  maximumDriftPercent = DEFAULT_MAXIMUM_DRIFT_PERCENT,
  minimumDurationMs = DEFAULT_MINIMUM_DURATION_MS,
}) {
  if (
    !Array.isArray(runs) ||
    !Number.isInteger(blockCount) ||
    blockCount < 2 ||
    blockCount > 100 ||
    !checkNonnegative(maximumDriftPercent) ||
    !checkNonnegative(minimumDurationMs)
  )
    throw new TypeError(INVALID_OPTIONS);
  for (const [index, report] of runs.entries()) {
    const reasons = [];
    validateReport({ report, name: `runs[${index}]`, reasons });
    if (reasons.length > 0) throw new TypeError(`Invalid performance report: ${reasons.join('; ')}`);
    if (
      index > 0 &&
      ['mode', 'scenarioFingerprint', 'datasetId', 'workload'].some((field) => !checkEqualValues(report[field], runs[0][field]))
    )
      throw new TypeError('Performance reports have incompatible workloads');
  }
  const pooledBlocks = Array.from({ length: blockCount }, () => []);
  const pooledFirst = [];
  const pooledLast = [];
  const runResults = runs.map((report) => {
    const blocks = [];
    const warnings = [];
    for (let index = 0; index < blockCount; index += 1) {
      const block = getBlockSamples({ samples: report.samples, index, blockCount });
      pooledBlocks[index].push(...block.samples);
      blocks.push({ index, start: block.start, end: block.end, attempts: block.samples.length, ...getP95(block.samples) });
    }
    const segments = getSegments(report.samples);
    pooledFirst.push(...segments.first);
    pooledLast.push(...segments.last);
    const earlyLate = getEarlyLate(segments.first, segments.last);
    if (
      blocks.some((block) => block.successfulSamples < MINIMUM_SEGMENT_SAMPLES) ||
      earlyLate.firstSuccessfulSamples < MINIMUM_SEGMENT_SAMPLES ||
      earlyLate.lastSuccessfulSamples < MINIMUM_SEGMENT_SAMPLES
    )
      warnings.push('INSUFFICIENT_SEGMENT_SAMPLES');
    const measuredDurationMs = report.blockMeasurement?.activeDurationMs ?? report.summary.measuredDurationMs;
    if (measuredDurationMs < minimumDurationMs) warnings.push('SHORT_MEASUREMENT');
    if (checkDrift(earlyLate.changePercent, maximumDriftPercent)) warnings.push('EARLY_LATE_DRIFT');
    if (report.workload.concurrency > 1) warnings.push('CONCURRENT_LAUNCH_ORDER');
    const processMetrics = getProcessMetrics(report);
    if (Object.values(processMetrics).some((value) => value === null)) warnings.push('PROCESS_METRICS_INCOMPLETE');
    return {
      runId: report.runId ?? null,
      measuredDurationMs,
      blocks,
      earlyLate,
      runP95Ms: report.summary.successfulLatencyMs.p95,
      processMetrics,
      warnings,
    };
  });
  const earlyLate = getEarlyLate(pooledFirst, pooledLast);
  const runP95Values = runResults.map((run) => run.runP95Ms).sort((left, right) => left - right);
  const runStatistics = calculateStatistics(runP95Values);
  const middle = Math.floor(runP95Values.length / 2);
  let median = runP95Values[middle] ?? null;
  if (runP95Values.length > 0 && runP95Values.length % 2 === 0) {
    median = (runP95Values[middle - 1] + runP95Values[middle]) / 2;
  }
  const aggregate = {
    blocks: pooledBlocks.map((samples, index) => ({ index, attempts: samples.length, ...getP95(samples) })),
    earlyLate,
    runP95: runStatistics ? { min: runStatistics.min, max: runStatistics.max, median } : null,
  };
  const warnings = [...new Set(runResults.flatMap((run) => run.warnings))];
  if (runs.length < MINIMUM_RUNS) warnings.push('INSUFFICIENT_RUNS');
  if (checkDrift(earlyLate.changePercent, maximumDriftPercent) && !warnings.includes('EARLY_LATE_DRIFT')) warnings.push('EARLY_LATE_DRIFT');
  let status = 'ready';
  if (warnings.includes('INSUFFICIENT_RUNS') || warnings.includes('INSUFFICIENT_SEGMENT_SAMPLES')) status = 'insufficient_data';
  else if (warnings.includes('SHORT_MEASUREMENT') || warnings.includes('EARLY_LATE_DRIFT')) status = 'needs_calibration';
  return {
    status,
    settings: {
      blockCount,
      maximumDriftPercent,
      minimumDurationMs,
      minimumSegmentSamples: MINIMUM_SEGMENT_SAMPLES,
      segmentSelection: 'first and last floor(attempts / 3), in original sample order',
    },
    runs: runResults,
    aggregate,
    warnings,
  };
}

function checkScheduledBlocks({ schedule, baselineBlocks, candidateBlocks }) {
  if (schedule === null || typeof schedule !== 'object' || Array.isArray(schedule) || !Array.isArray(schedule.blocks)) return false;
  const blocksBySide = { baseline: [], candidate: [] };
  let previousSequence = null;
  let previousParentFinishedAtMonotonicMs = null;
  for (const block of schedule.blocks) {
    if (
      block === null ||
      typeof block !== 'object' ||
      block.phase !== 'measure' ||
      !['baseline', 'candidate'].includes(block.side) ||
      !Number.isSafeInteger(block.sequence) ||
      !checkNonnegative(block.parentStartedAtMonotonicMs) ||
      !checkNonnegative(block.parentFinishedAtMonotonicMs) ||
      block.parentFinishedAtMonotonicMs < block.parentStartedAtMonotonicMs ||
      (previousSequence !== null && block.sequence !== previousSequence + 1) ||
      (previousParentFinishedAtMonotonicMs !== null && block.parentStartedAtMonotonicMs < previousParentFinishedAtMonotonicMs)
    )
      return false;
    blocksBySide[block.side].push(block);
    previousSequence = block.sequence;
    previousParentFinishedAtMonotonicMs = block.parentFinishedAtMonotonicMs;
  }
  for (const [side, childBlocks] of Object.entries({ baseline: baselineBlocks, candidate: candidateBlocks })) {
    const scheduledBlocks = blocksBySide[side];
    if (scheduledBlocks.length !== childBlocks.length) return false;
    for (let index = 0; index < childBlocks.length; index += 1) {
      const scheduledBlock = scheduledBlocks[index];
      const childBlock = childBlocks[index];
      for (const field of ['phase', 'sequence', 'start', 'end', 'startedAtMs', 'finishedAtMs'])
        if (scheduledBlock[field] !== childBlock[field]) return false;
    }
  }
  return true;
}

function checkMatchedBlocks({ baseline, candidate, schedule }) {
  const left = baseline.blockMeasurement?.blocks;
  const right = candidate.blockMeasurement?.blocks;
  if (
    baseline.mode !== 'usecase' ||
    candidate.mode !== 'usecase' ||
    baseline.workload.concurrency !== 1 ||
    candidate.workload.concurrency !== 1 ||
    !Array.isArray(left) ||
    !Array.isArray(right) ||
    left.length < 3 ||
    left.length !== right.length ||
    baseline.workload.blockSize <= 0 ||
    !checkNonnegative(baseline.blockMeasurement.activeDurationMs) ||
    !checkNonnegative(candidate.blockMeasurement.activeDurationMs) ||
    baseline.blockMeasurement.activeDurationMs === 0 ||
    candidate.blockMeasurement.activeDurationMs === 0
  )
    return false;
  let previousEnd = 0;
  let previousSequence = null;
  let previousFinishedAtMs = 0;
  const previousFinishedAtBySide = { baseline: null, candidate: null };
  for (let index = 0; index < left.length; index += 1) {
    const pair = [left[index], right[index]].sort((first, second) => first.sequence - second.sequence);
    for (const block of pair) {
      if (
        block.phase !== 'measure' ||
        !Number.isSafeInteger(block.sequence) ||
        block.sequence < 1 ||
        !Number.isSafeInteger(block.start) ||
        !Number.isSafeInteger(block.end) ||
        block.start !== previousEnd ||
        block.end <= block.start ||
        block.end - block.start > baseline.workload.blockSize ||
        !checkNonnegative(block.startedAtMs) ||
        !checkNonnegative(block.finishedAtMs) ||
        block.finishedAtMs < block.startedAtMs
      )
        return false;
    }
    if (
      pair[0].end !== pair[1].end ||
      pair[1].sequence !== pair[0].sequence + 1 ||
      (previousSequence !== null && pair[0].sequence !== previousSequence + 1) ||
      (schedule === undefined && pair[0].startedAtMs + MAXIMUM_CROSS_PROCESS_CLOCK_SKEW_MS < previousFinishedAtMs) ||
      (schedule === undefined && pair[1].startedAtMs + MAXIMUM_CROSS_PROCESS_CLOCK_SKEW_MS < pair[0].finishedAtMs)
    )
      return false;
    for (const [side, block] of [
      ['baseline', left[index]],
      ['candidate', right[index]],
    ]) {
      const previousFinishedAt = previousFinishedAtBySide[side];
      if (previousFinishedAt !== null && block.startedAtMs + MAXIMUM_CROSS_PROCESS_CLOCK_SKEW_MS < previousFinishedAt) return false;
      previousFinishedAtBySide[side] = block.finishedAtMs;
    }
    previousEnd = pair[0].end;
    previousSequence = pair[1].sequence;
    previousFinishedAtMs = pair[1].finishedAtMs;
  }
  if (previousEnd !== baseline.samples.length || previousEnd !== candidate.samples.length) return false;
  return schedule === undefined || checkScheduledBlocks({ schedule, baselineBlocks: left, candidateBlocks: right });
}

function getMatchedWindows(report) {
  const blocks = report.blockMeasurement.blocks;
  const count = Math.floor(blocks.length / 3);
  return {
    first: report.samples.slice(0, blocks[count - 1].end),
    last: report.samples.slice(blocks[blocks.length - count].start),
  };
}

function calculateWindowContrast({ baseline, candidate }) {
  const left = getP95(baseline);
  const right = getP95(candidate);
  const changePercent =
    left.p95Ms === null || right.p95Ms === null ? null : calculateRegression({ baseline: left.p95Ms, candidate: right.p95Ms });
  return { baseline: left, candidate: right, changePercent };
}

function calculateRelativeDrift({ baseline, candidate }) {
  const first = calculateWindowContrast({ baseline: baseline.first, candidate: candidate.first });
  const last = calculateWindowContrast({ baseline: baseline.last, candidate: candidate.last });
  const changePercentPoints =
    typeof first.changePercent === 'number' && typeof last.changePercent === 'number' ? last.changePercent - first.changePercent : null;
  return { first, last, changePercentPoints };
}

function calculateTemporalStability({
  baselineWindows,
  candidateWindows,
  minimumRounds,
  marginPercentPoints,
  confidence,
  resamples,
  seed,
}) {
  const result = {
    ...calculateRelativeDriftConfidence({ baselineWindows, candidateWindows, confidence, resamples, seed }),
    minimumRounds,
    marginPercentPoints,
    status: 'inconclusive',
  };
  if (result.rounds < minimumRounds) return result;
  if (result.ci.lower >= -marginPercentPoints && result.ci.upper <= marginPercentPoints) return { ...result, status: 'stable' };
  if (result.ci.lower > marginPercentPoints || result.ci.upper < -marginPercentPoints) return { ...result, status: 'drifting' };
  return result;
}

export function calculateExperimentQuality({
  baselineRuns = [],
  candidateRuns = [],
  blockSchedule,
  comparisonTarget = MEASUREMENT_TARGET_STABLE_WINDOW,
  confidence,
  resamples,
  seed,
  minimumRounds = DEFAULT_MINIMUM_DRIFT_ROUNDS,
  ...options
}) {
  if (!MEASUREMENT_TARGETS.includes(comparisonTarget) || !Number.isSafeInteger(minimumRounds) || minimumRounds < MINIMUM_RUNS)
    throw new TypeError(INVALID_OPTIONS);
  const runs = [...baselineRuns, ...candidateRuns].filter((run) => run !== null);
  const absolute = analyzeMeasurementQuality({ ...options, runs });
  const hasPairedBlocks = baselineRuns.some((run) => run?.workload.blockSize > 0) && candidateRuns.length > 0;
  if (comparisonTarget === MEASUREMENT_TARGET_FIXED_WINDOW && runs.length > 0 && !hasPairedBlocks) throw new TypeError(INVALID_OPTIONS);
  if (!hasPairedBlocks) {
    if (blockSchedule === undefined) return absolute;
    return { ...absolute, status: 'insufficient_data', warnings: [...new Set([...absolute.warnings, 'INVALID_MATCHED_BLOCKS'])] };
  }
  const comparison = {
    target: comparisonTarget,
    estimand: 'relative pooled request p95 across the fixed interleaved measurement window',
    settings: {
      maximumDriftPercentPoints: absolute.settings.maximumDriftPercent,
      blockTimingClock: blockSchedule === undefined ? 'child-epoch-legacy' : 'parent-monotonic',
      activeDurationRole: comparisonTarget === MEASUREMENT_TARGET_FIXED_WINDOW ? 'diagnostic' : 'minimum-duration-gate',
      minimumWindowSamples: MINIMUM_MATCHED_WINDOW_SAMPLES,
      maximumCrossProcessClockSkewMs: MAXIMUM_CROSS_PROCESS_CLOCK_SKEW_MS,
      windowSelection: 'first and last floor(matched block count / 3) blocks, same indices in each process pair',
      aggregation: 'pool matched early samples and matched late samples across process pairs; retain pair diagnostics',
    },
    pairs: [],
    aggregate: null,
    temporalStability: { status: 'insufficient_data', ci: null, minimumRounds, marginPercentPoints: absolute.settings.maximumDriftPercent },
    warnings: [],
  };
  const result = { ...absolute, absolute, comparison };
  const hasValidBlockSchedule =
    blockSchedule === undefined || (Array.isArray(blockSchedule) && blockSchedule.length === baselineRuns.length);
  if (
    baselineRuns.length !== candidateRuns.length ||
    !hasValidBlockSchedule ||
    baselineRuns.some(
      (baseline, index) =>
        !baseline ||
        !candidateRuns[index] ||
        (blockSchedule !== undefined && blockSchedule[index] === undefined) ||
        !checkMatchedBlocks({ baseline, candidate: candidateRuns[index], schedule: blockSchedule?.[index] }),
    )
  ) {
    comparison.warnings.push('INVALID_MATCHED_BLOCKS');
    return { ...result, status: 'insufficient_data', warnings: [...absolute.warnings, ...comparison.warnings] };
  }
  const pooledBaseline = { first: [], last: [] };
  const pooledCandidate = { first: [], last: [] };
  const baselineWindows = [];
  const candidateWindows = [];
  for (let index = 0; index < baselineRuns.length; index += 1) {
    const baseline = getMatchedWindows(baselineRuns[index]);
    const candidate = getMatchedWindows(candidateRuns[index]);
    baselineWindows.push(baseline);
    candidateWindows.push(candidate);
    const drift = calculateRelativeDrift({ baseline, candidate });
    comparison.pairs.push({
      baselineRunId: baselineRuns[index].runId ?? null,
      candidateRunId: candidateRuns[index].runId ?? null,
      ...drift,
    });
    for (const window of ['first', 'last']) {
      pooledBaseline[window].push(...baseline[window]);
      pooledCandidate[window].push(...candidate[window]);
      if (
        drift[window].baseline.successfulSamples < MINIMUM_MATCHED_WINDOW_SAMPLES ||
        drift[window].candidate.successfulSamples < MINIMUM_MATCHED_WINDOW_SAMPLES
      )
        comparison.warnings.push('INSUFFICIENT_MATCHED_WINDOW_SAMPLES');
      if (!(drift[window].baseline.p95Ms > 0)) comparison.warnings.push('RELATIVE_DRIFT_UNAVAILABLE');
    }
  }
  comparison.aggregate = calculateRelativeDrift({ baseline: pooledBaseline, candidate: pooledCandidate });
  if (baselineRuns.length < MINIMUM_RUNS) comparison.warnings.push('INSUFFICIENT_PAIRS');
  if (comparison.aggregate.changePercentPoints === null) comparison.warnings.push('RELATIVE_DRIFT_UNAVAILABLE');
  else if (Math.abs(comparison.aggregate.changePercentPoints) > comparison.settings.maximumDriftPercentPoints)
    comparison.warnings.push('RELATIVE_EARLY_LATE_DRIFT');
  if (absolute.warnings.includes('SHORT_MEASUREMENT')) comparison.warnings.push('SHORT_MEASUREMENT');
  comparison.warnings = [...new Set(comparison.warnings)];
  const hasInsufficientData = comparison.warnings.some((warning) =>
    ['INSUFFICIENT_PAIRS', 'INSUFFICIENT_MATCHED_WINDOW_SAMPLES', 'RELATIVE_DRIFT_UNAVAILABLE'].includes(warning),
  );
  if (!hasInsufficientData) {
    comparison.temporalStability = calculateTemporalStability({
      baselineWindows,
      candidateWindows,
      minimumRounds,
      marginPercentPoints: comparison.settings.maximumDriftPercentPoints,
      confidence,
      resamples,
      seed,
    });
  }
  const blockingWarnings = comparison.warnings.filter(
    (warning) => comparisonTarget !== MEASUREMENT_TARGET_FIXED_WINDOW || !FIXED_WINDOW_DIAGNOSTIC_WARNINGS.has(warning),
  );
  let status = 'ready';
  if (hasInsufficientData) status = 'insufficient_data';
  else if (blockingWarnings.length > 0) status = 'needs_calibration';
  return { ...result, status, warnings: [...new Set([...absolute.warnings, ...comparison.warnings])] };
}

export function calculateQualityAdjustedEvaluation({ evaluation, quality }) {
  if (!quality || evaluation.checks.length === 0) return evaluation;
  let hasUnreadyCheck = false;
  const checks = evaluation.checks.map((check) => {
    if (check.kind !== 'confidence') return check;
    const isRelative = check.name === 'latencyP95IncreasePercentMax' || check.name === 'heapPeakDeltaP95IncreasePercentMax';
    const selectedQuality = isRelative ? quality : (quality.absolute ?? quality);
    const measurement = { measurementQuality: selectedQuality.status };
    if (isRelative && quality.comparison) {
      measurement.measurementTarget = quality.comparison.target;
      measurement.temporalStability = quality.comparison.temporalStability;
    }
    if (selectedQuality.status === 'ready') return { ...check, ...measurement };
    hasUnreadyCheck = true;
    return {
      ...check,
      statisticalStatus: check.status,
      ...measurement,
      status: 'inconclusive',
      reason: `measurement quality ${selectedQuality.status}; ${(selectedQuality.comparison?.warnings ?? selectedQuality.warnings).join(', ')}`,
      ...(check.changeDirection ? { observedChangeDirection: check.changeDirection, changeDirection: 'unresolved' } : {}),
      ...(check.equivalence ? { equivalence: { ...check.equivalence, status: 'inconclusive' } } : {}),
    };
  });
  if (!hasUnreadyCheck) return { ...evaluation, checks };
  let status = 'inconclusive';
  if (checks.some((check) => check.status === 'fail')) status = 'fail';
  else if (checks.some((check) => check.status === 'insufficient_data')) status = 'insufficient_data';
  return { ...evaluation, status, statisticalStatus: evaluation.status, checks };
}
