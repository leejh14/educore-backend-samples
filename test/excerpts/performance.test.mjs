import test from 'node:test';
import assert from 'node:assert/strict';

import { createRunSummary, calculateStatistics } from '../../scripts/performance/statistics.mjs';
import { evaluatePerformance } from '../../scripts/performance/verification.mjs';
import { evaluateSingleRun } from '../../scripts/performance/single-run.mjs';
import { compareRuns } from '../../scripts/performance/results.mjs';

const WORKLOAD = Object.freeze({ warmup: 2, iterations: 4, concurrency: 2, timeoutMs: 1000 });
const ENVIRONMENT = Object.freeze({
  nodeVersion: 'v-test',
  platform: 'test',
  arch: 'test',
  cpuModel: 'test-cpu',
  cpuCount: 2,
  instrumentation: 'none',
  memoryMode: 'natural',
});

function report({ latencies = [10, 20, 30, 40], successes = [true, true, true, true], mode = 'graphql', sql = false, ...overrides } = {}) {
  const samples = latencies.map((elapsedMs, index) => ({
    elapsedMs,
    success: successes[index],
    ...(sql ? { sqlCount: 2, sqlDurationMs: 1 } : {}),
  }));
  return {
    schemaVersion: 1,
    mode,
    scenarioFingerprint: 'scenario-test',
    datasetId: 'dataset-test',
    workload: { ...WORKLOAD, iterations: samples.length },
    environment: { ...ENVIRONMENT },
    samples,
    summary: createRunSummary({ samples, measuredDurationMs: 1000 }),
    correctnessPassed: true,
    resultSignature: 'result-test',
    ...overrides,
  };
}

test('통계 요약은 성공 latency와 실패 요청을 분리한다', () => {
  const summary = createRunSummary({
    samples: [
      { elapsedMs: 10, success: true },
      { elapsedMs: 20, success: false },
      { elapsedMs: 30, success: true },
    ],
    measuredDurationMs: 100,
  });

  assert.deepEqual(summary.successfulLatencyMs, calculateStatistics([10, 30]));
  assert.equal(summary.attempts, 3);
  assert.equal(summary.successes, 2);
  assert.equal(summary.errors, 1);
  assert.equal(summary.errorRate, 1 / 3);
});

test('같은 조건의 baseline-candidate 비교는 기준을 통과한다', () => {
  const baseline = report({ latencies: [10, 20, 30, 40] });
  const candidate = report({ latencies: [11, 21, 31, 41] });

  const result = compareRuns({
    baseline,
    candidate,
    thresholds: { maxP95RegressionPercent: 10 },
    pointEstimate: true,
  });

  assert.equal(result.status, 'pass');
  assert.equal(result.checks.find((check) => check.name === 'p95LatencyMs').status, 'pass');
});

test('조건이 다른 baseline-candidate는 incomparable이다', () => {
  const baseline = report();
  const candidate = report({ mode: 'usecase' });

  const result = compareRuns({ baseline, candidate, pointEstimate: true });

  assert.equal(result.status, 'incomparable');
  assert.match(result.reasons.join(' '), /mode differs/);
});

test('correctness 실패는 latency보다 먼저 fail로 판정한다', () => {
  const baseline = report({ correctnessPassed: false });
  const candidate = report();

  const result = compareRuns({ baseline, candidate, pointEstimate: true });

  assert.equal(result.status, 'fail');
  assert.equal(result.checks[0].name, 'correctness');
  assert.equal(result.checks[0].baseline, false);
});

test('단일 실행의 volatile latency 판정은 독립 반복 없이는 inconclusive이다', () => {
  const result = evaluateSingleRun({
    result: report(),
    verification: { absolute: { latencyP95Ms: 50 } },
  });

  assert.equal(result.status, 'inconclusive');
  assert.equal(result.decisionMethod, 'independent_runs_required');
  assert.equal(result.checks[0].observedStatus, 'pass');
});

test('SQL 관측이 누락되면 SQL 기준은 insufficient_data이다', () => {
  const result = evaluatePerformance({
    result: report({ sql: false }),
    verification: { absolute: { sqlCountMax: 10 } },
  });

  assert.equal(result.status, 'insufficient_data');
  assert.equal(result.checks[0].name, 'sqlCountMax');
  assert.equal(result.checks[0].status, 'insufficient_data');
});
