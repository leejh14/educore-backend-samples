import { evaluateSingleRun } from './single-run.mjs';
import { checkNonnegative } from './statistics.mjs';
export { calculateStatistics, createRunSummary } from './statistics.mjs';

const DEFAULT_REGRESSION_PERCENT = 10;
const DEFAULT_ERROR_RATE = 0;
const INVALID_THRESHOLDS = 'Thresholds must be finite nonnegative numbers and maxErrorRate must not exceed 1';

export function compareRuns({ baseline, candidate, thresholds = {}, pointEstimate = false }) {
  if (thresholds === null || typeof thresholds !== 'object' || Array.isArray(thresholds)) throw new TypeError(INVALID_THRESHOLDS);
  const limits = {
    maxP95RegressionPercent:
      thresholds.maxP95RegressionPercent === undefined ? DEFAULT_REGRESSION_PERCENT : thresholds.maxP95RegressionPercent,
    maxHeapRegressionPercent:
      thresholds.maxHeapRegressionPercent === undefined ? DEFAULT_REGRESSION_PERCENT : thresholds.maxHeapRegressionPercent,
    maxErrorRate: thresholds.maxErrorRate === undefined ? DEFAULT_ERROR_RATE : thresholds.maxErrorRate,
  };
  if (Object.values(limits).some((value) => !checkNonnegative(value)) || limits.maxErrorRate > 1) throw new TypeError(INVALID_THRESHOLDS);
  const baselineHeap = baseline?.summary?.heapPeakDeltaBytes;
  const candidateHeap = candidate?.summary?.heapPeakDeltaBytes;
  if ((baselineHeap === null) !== (candidateHeap === null) && baselineHeap !== undefined && candidateHeap !== undefined) {
    return { status: 'incomparable', reasons: ['heapPeakDeltaBytes availability differs'] };
  }
  const regression = { latencyP95IncreasePercentMax: limits.maxP95RegressionPercent };
  if (baselineHeap !== null && candidateHeap !== null && baselineHeap !== undefined && candidateHeap !== undefined)
    regression.heapPeakDeltaIncreasePercentMax = limits.maxHeapRegressionPercent;
  const evaluated = evaluateSingleRun({
    pointEstimate,
    result: candidate,
    baseline,
    verification: { absolute: { errorRateMax: limits.maxErrorRate }, regression },
  });
  if (
    evaluated.status === 'incomparable' &&
    evaluated.reasons?.includes('baseline correctness failed') &&
    !evaluated.reasons.includes('baseline contains failed requests')
  )
    return {
      status: 'fail',
      checks: [
        {
          name: 'correctness',
          baseline: false,
          candidate: candidate?.correctnessPassed ?? null,
          changePercent: null,
          limit: null,
          passed: false,
        },
      ],
    };
  if (evaluated.status === 'incomparable' || evaluated.status === 'insufficient_data')
    return { status: evaluated.status, reasons: evaluated.reasons ?? ['required metric unavailable'] };
  const names = {
    latencyP95IncreasePercentMax: 'p95LatencyMs',
    heapPeakDeltaIncreasePercentMax: 'heapPeakDeltaBytes',
    errorRateMax: 'errorRate',
  };
  const checks = [...evaluated.checks]
    .sort((left, right) => {
      if (left.name === right.name) return 0;
      if (left.name === 'latencyP95IncreasePercentMax') return -1;
      if (right.name === 'latencyP95IncreasePercentMax') return 1;
      return 0;
    })
    .map((check) => ({
      name: names[check.name] ?? check.name,
      baseline: check.baseline ?? (check.name === 'errorRateMax' ? baseline.summary.errorRate : null),
      candidate: check.actual,
      changePercent: check.changePercent ?? null,
      limit: check.limit,
      status: check.status,
      passed: check.status === 'inconclusive' ? null : check.status === 'pass',
      ...(check.observedStatus ? { observedStatus: check.observedStatus, reason: check.reason } : {}),
    }));
  if (baselineHeap === null && candidateHeap === null)
    checks.splice(1, 0, {
      name: 'heapPeakDeltaBytes',
      baseline: null,
      candidate: null,
      changePercent: null,
      limit: limits.maxHeapRegressionPercent,
      passed: null,
      status: 'unavailable',
    });
  return { status: evaluated.status, kind: evaluated.kind, decisionMethod: evaluated.decisionMethod, checks };
}
