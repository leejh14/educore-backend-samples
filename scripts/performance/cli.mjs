import { URL } from 'node:url';
import { setTimeout, clearTimeout, setInterval, clearInterval } from 'node:timers';
import process from 'node:process';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { performance } from 'node:perf_hooks';
import os from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import {
  PROJECT_ROOT,
  BUILD_ROOT,
  REPORT_ROOT,
  INSTRUMENTATIONS,
  createFingerprint,
  loadLocalEnvironment,
  configureTelemetry,
  getSourceIdentity,
  getHarnessFingerprint,
  validateBuild,
  writePrivateJson,
  validateScenario,
  validateLocalUrl,
  getRunnerCpuConstraints,
  getProcessResourceConstraints,
  getRuntimeIdentity,
  findTenantHeader,
  checkDeadlineExceeded,
} from './config.mjs';
import { createRunSummary, compareRuns } from './results.mjs';
import { collectTelemetry, verifyObservability } from './telemetry.mjs';
import { createProcessProbe } from './probe.mjs';
import { validateVerification } from './verification.mjs';
import { evaluateSingleRun, createSuiteSummary } from './single-run.mjs';
import { evaluateExperiment } from './confidence.mjs';
import {
  runExperiment,
  MEASUREMENT_TARGETS,
  MEASUREMENT_TARGET_STABLE_WINDOW,
  MEASUREMENT_TARGET_FIXED_WINDOW,
  FIXED_WINDOW_REQUIREMENT_MESSAGE,
} from './experiment.mjs';
import { calibrateExperiment } from './calibration.mjs';
import { calculateExperimentQuality, calculateQualityAdjustedEvaluation } from './measurement-quality.mjs';
import { runControlledBlocks } from './block-control.mjs';
import { checkDataset, validateDataset } from './dataset.mjs';
import { startApiLauncher } from './api-launcher.mjs';
import {
  CPU_PROFILE_INTERVAL_ENVIRONMENT,
  CPU_PROFILE_PATH_ENVIRONMENT,
  parseCpuProfileInterval,
  readCpuProfile,
  calculateCpuProfileSummary,
  toCpuProfileMarkdown,
} from './cpu-profile.mjs';

const { positionals, values, tokens } = parseArgs({
  allowPositionals: true,
  tokens: true,
  options: {
    scenario: { type: 'string' },
    suite: { type: 'string' },
    criteria: { type: 'string' },
    calibration: { type: 'string' },
    result: { type: 'string' },
    output: { type: 'string' },
    label: { type: 'string', default: 'run' },
    dataset: { type: 'string' },
    'env-file': { type: 'string', default: '.env.local' },
    'db-env-file': { type: 'string' },
    grafana: { type: 'string', default: 'http://127.0.0.1:3001' },
    baseline: { type: 'string' },
    candidate: { type: 'string' },
    'baseline-root': { type: 'string' },
    'candidate-root': { type: 'string' },
    'candidate-only': { type: 'boolean', default: false },
    rounds: { type: 'string', default: '10' },
    iterations: { type: 'string', default: '500' },
    warmup: { type: 'string', default: '100' },
    'block-size': { type: 'string', default: '0' },
    'measurement-target': { type: 'string', default: MEASUREMENT_TARGET_STABLE_WINDOW },
    confidence: { type: 'string', default: '0.95' },
    resamples: { type: 'string', default: '5000' },
    seed: { type: 'string', default: '20261111' },
    'minimum-rounds': { type: 'string', default: '10' },
    'control-delay-ms': { type: 'string', default: '0' },
    'control-work-percent': { type: 'string', default: '0' },
    'validation-delay-ms': { type: 'string', default: '0' },
    'validation-work-percent': { type: 'string', default: '0' },
    'precision-percent': { type: 'string', default: '5' },
    'equivalence-percent': { type: 'string' },
    'target-effect-percent': { type: 'string', default: '10' },
    'initial-control-work-percent': { type: 'string', default: '10' },
    'control-pilot-rounds': { type: 'string', default: '10' },
    'calibration-profiles': { type: 'string' },
    'validation-rounds': { type: 'string', default: '20' },
    'validation-batches': { type: 'string', default: '1' },
    'max-drift-percent': { type: 'string', default: '5' },
    'min-duration-ms': { type: 'string', default: '5000' },
    'result-pointer': { type: 'string' },
    'point-estimate': { type: 'boolean', default: false },
    'p95-regression': { type: 'string', default: '10' },
    'heap-regression': { type: 'string', default: '10' },
    'max-error-rate': { type: 'string', default: '0' },
    port: { type: 'string', default: '3334' },
    'api-launcher': { type: 'string' },
    socket: { type: 'string' },
    top: { type: 'string', default: '30' },
  },
});

const COMMANDS_BY_OPTION = new Map([
  ['calibration', ['check']],
  ['validation-delay-ms', ['run']],
  ['validation-work-percent', ['run']],
  ['control-delay-ms', ['experiment']],
  ['control-work-percent', ['experiment']],
  ['initial-control-work-percent', ['calibrate']],
  ['measurement-target', ['experiment', 'calibrate']],
  ['api-launcher', ['experiment']],
  ['socket', ['api-launcher']],
  ['top', ['profile']],
]);

function validateCommandOptionOwnership(command) {
  for (const token of tokens) {
    if (token.kind !== 'option') continue;
    const allowedCommands = COMMANDS_BY_OPTION.get(token.name);
    if (allowedCommands && !allowedCommands.includes(command)) {
      const commandNames = allowedCommands.map((allowedCommand) => `'${allowedCommand}'`).join(' or ');
      throw new Error(`--${token.name} is only valid for the ${commandNames} command; received '${command ?? 'no command'}'.`);
    }
  }
}

function validateMeasurementTargetValue(command) {
  if (!['experiment', 'calibrate'].includes(command)) return;
  if (!MEASUREMENT_TARGETS.includes(values['measurement-target']))
    throw new Error(`--measurement-target must be ${MEASUREMENT_TARGET_STABLE_WINDOW} or ${MEASUREMENT_TARGET_FIXED_WINDOW}.`);
}

function validateFixedWindowCombination({ measurementTarget, scenario, blockSize, candidateOnly }) {
  if (measurementTarget !== MEASUREMENT_TARGET_FIXED_WINDOW) return;
  if (
    candidateOnly ||
    scenario.mode !== 'usecase' ||
    !Number.isSafeInteger(blockSize) ||
    blockSize < 1 ||
    (scenario.workload?.concurrency ?? 1) !== 1
  )
    throw new Error(FIXED_WINDOW_REQUIREMENT_MESSAGE);
}

function executeTool(command, args) {
  const result = spawnSync(command, args, { cwd: PROJECT_ROOT, stdio: 'inherit', env: process.env });
  if (result.error || result.status !== 0) throw new Error(`Command failed: ${command} ${args.join(' ')}`);
}

function loadEnvironment() {
  loadLocalEnvironment(values['env-file']);
  if (values['db-env-file']) loadLocalEnvironment(values['db-env-file']);
}

function getApiManifest() {
  const path = resolve(REPORT_ROOT, 'current-api.json');
  if (!existsSync(path)) return null;
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  try {
    process.kill(manifest.pid, 0);
    return manifest;
  } catch (error) {
    if (error.code === 'ESRCH') return null;
    throw error;
  }
}

function getApiMeasurements({ manifest, startedAtMs, finishedAtMs }) {
  if (!manifest || !existsSync(manifest.probePath)) return null;
  const lines = readFileSync(manifest.probePath, 'utf8').trim().split('\n');
  const samples = lines.filter(Boolean).flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      throw new Error('Incomplete API memory probe sample. Retry the run after the file has flushed.');
    }
  });
  const before = samples.findLastIndex((sample) => sample.atMs <= startedAtMs);
  const after = samples.findIndex((sample) => sample.atMs >= finishedAtMs);
  if (before < 0 || after < 0) return null;
  const selected = samples.slice(before, after + 1);
  const first = selected[0],
    last = selected.at(-1);
  return {
    scope: 'api-process',
    samplingIntervalMs: 50,
    sampleCount: selected.length,
    sampledWindowStartAtMs: first.atMs,
    sampledWindowEndAtMs: last.atMs,
    heapUsedPeakBytes: selected.reduce((peak, sample) => Math.max(peak, sample.heapUsedBytes), 0),
    rssPeakBytes: selected.reduce((peak, sample) => Math.max(peak, sample.rssBytes), 0),
    gcCount: last.gcCount - first.gcCount,
    gcDurationMs: last.gcDurationMs - first.gcDurationMs,
    cpuUserMs: (last.cpu.user - first.cpu.user) / 1000,
    cpuSystemMs: (last.cpu.system - first.cpu.system) / 1000,
    eventLoopDelayP95MaxMs: selected.reduce((peak, sample) => Math.max(peak, sample.eventLoopDelayP95Ms), 0),
    samples: selected,
  };
}

function readRequestProbes(path) {
  const requestsById = new Map();
  if (!path || !existsSync(path)) return requestsById;
  for (const line of readFileSync(path, 'utf8').split('\n').filter(Boolean)) {
    const request = JSON.parse(line);
    if (requestsById.has(request.traceId)) {
      requestsById.set(request.traceId, { complete: false });
      continue;
    }
    requestsById.set(request.traceId, request);
  }
  return requestsById;
}

function abortUseCaseDeadline() {
  process.stderr.write('UseCase deadline exceeded. Run aborted; no passing report is produced.\n');
  process.exit(2);
}

function validateResult(result, assertions = []) {
  for (const assertion of assertions) {
    const actual = assertion.path.split('.').reduce((current, key) => current?.[key], result);
    if (Object.hasOwn(assertion, 'equals') && JSON.stringify(actual) !== JSON.stringify(assertion.equals))
      throw new Error('RESULT_ASSERTION_FAILED');
    if (Object.hasOwn(assertion, 'min') && !(typeof actual === 'number' && actual >= assertion.min))
      throw new Error('RESULT_ASSERTION_FAILED');
    // A nullable root field such as viewer returns data with a null value when the session is missing.
    if (Object.hasOwn(assertion, 'exists') && (actual !== undefined && actual !== null) !== assertion.exists)
      throw new Error('RESULT_ASSERTION_FAILED');
  }
}

async function runScenario() {
  if (!values.scenario) throw new Error('--scenario is required.');
  if (!/^[a-zA-Z0-9_-]+$/.test(values.label)) throw new Error('label must contain letters, digits, underscores or hyphens.');
  loadEnvironment();
  const scenario = validateScenario(JSON.parse(readFileSync(resolve(PROJECT_ROOT, values.scenario), 'utf8')));
  if (scenario.workload.blockSize > 0 && !process.send) throw new Error('Interleaved blocks require the experiment controller.');
  const validationDelayMs = Number(values['validation-delay-ms']);
  if (
    !Number.isInteger(validationDelayMs) ||
    validationDelayMs < 0 ||
    validationDelayMs > 1000 ||
    (validationDelayMs > 0 && scenario.mode !== 'usecase')
  )
    throw new Error('Validation delay must be 0..1000ms and requires UseCase mode.');
  scenario.validationDelayMs = validationDelayMs;
  const validationWorkPercent = Number(values['validation-work-percent']);
  if (
    !Number.isFinite(validationWorkPercent) ||
    validationWorkPercent < 0 ||
    validationWorkPercent > 100 ||
    (validationWorkPercent > 0 && (scenario.mode !== 'usecase' || validationDelayMs > 0))
  )
    throw new Error('Validation work requires UseCase mode and a percentage between 0 and 100, with no timer delay.');
  scenario.validationWorkPercent = validationWorkPercent;
  const harnessFingerprint = getHarnessFingerprint();
  const datasetId = values.dataset ?? scenario.dataset?.id;
  if (!datasetId) throw new Error('--dataset or scenario.dataset.id is required.');
  validateDataset(scenario.dataset);
  if (scenario.dataset && datasetId !== scenario.dataset.id) throw new Error('Dataset identifier does not match the scenario.');
  const verification = values.criteria ? JSON.parse(readFileSync(values.criteria, 'utf8')) : scenario.verification;
  if (verification) validateVerification(verification, { mode: scenario.mode, memoryMode: scenario.memoryMode });
  const baseline = values.baseline ? JSON.parse(readFileSync(values.baseline, 'utf8')) : undefined;
  if (verification?.regression && Object.keys(verification.regression).length > 0 && !baseline)
    throw new Error('Regression verification requires --baseline.');
  const manifest = scenario.mode === 'graphql' ? getApiManifest() : null;
  if (manifest && new URL(scenario.endpoint ?? 'http://127.0.0.1:3334/graphql').port !== String(manifest.port))
    throw new Error('The managed API port does not match the scenario endpoint.');
  if (manifest && manifest.harnessFingerprint !== harnessFingerprint)
    throw new Error('Harness changed after API startup. Restart the managed API.');
  if (
    manifest &&
    scenario.dataset &&
    manifest.databaseFingerprint !==
      createFingerprint({
        host: process.env.DB_HOST,
        port: process.env.DB_PORT,
        name: process.env.DB_NAME,
        schema: process.env.DB_SCHEMA,
      })
  )
    throw new Error('Dataset preflight connection must match the managed API database.');
  if (scenario.mode === 'usecase') validateBuild();
  if (scenario.memoryMode === 'forced-gc' && typeof globalThis.gc !== 'function')
    throw new Error('forced-gc requires: pnpm exec node --expose-gc scripts/performance/cli.mjs run ...');
  const runId = randomUUID();
  const source = scenario.mode === 'graphql' && manifest ? manifest.source : getSourceIdentity();
  const serviceName =
    scenario.mode === 'usecase' ? 'sample-perf-usecase' : (manifest?.serviceName ?? scenario.serviceName ?? 'sample-perf-api');
  if (scenario.mode === 'usecase') {
    configureTelemetry({ serviceName, runId, version: source.fingerprint.slice(0, 12), traceSampleRatio: scenario.traceSampleRatio });
    await import('./instrumentation.mjs');
  }
  const dataset = await checkDataset(scenario.dataset);
  if (dataset && !dataset.passed) {
    const path = resolve(REPORT_ROOT, `preflight-${runId}.json`);
    writePrivateJson(path, dataset);
    throw new Error(`Dataset requirements failed. Details: ${path}`);
  }
  const { createGraphqlAdapter, createUseCaseAdapter, createResultHash } = await import('./adapters.mjs');
  const adapter = scenario.mode === 'graphql' ? await createGraphqlAdapter(scenario) : await createUseCaseAdapter(scenario);
  const outputDirectory = resolve(REPORT_ROOT, `${values.label}-${runId}`);
  mkdirSync(outputDirectory, { recursive: true, mode: 0o700 });
  const samples = [];
  const warmupSamples = [];
  const successfulHashes = new Set();
  const hasRequestMemory = scenario.mode === 'usecase' && scenario.memoryMode !== 'process';
  const measure = async () => {
    if (scenario.memoryMode === 'forced-gc') globalThis.gc();
    const memoryBefore = hasRequestMemory ? process.memoryUsage() : null;
    let heapPeak = memoryBefore?.heapUsed ?? 0,
      rssPeak = memoryBefore?.rss ?? 0;
    const observe = () => {
      const current = process.memoryUsage();
      heapPeak = Math.max(heapPeak, current.heapUsed);
      rssPeak = Math.max(rssPeak, current.rss);
    };
    const memoryTimer = hasRequestMemory ? setInterval(observe, 2) : null;
    const deadline = scenario.mode === 'usecase' ? setTimeout(abortUseCaseDeadline, scenario.workload.timeoutMs) : null;
    const startedAt = performance.now();
    const startedAtMs = performance.timeOrigin + startedAt;
    let elapsedMs, execution;
    try {
      execution = await adapter.execute();
      elapsedMs = execution.elapsedMs ?? performance.now() - startedAt;
      if (
        scenario.mode === 'usecase' &&
        checkDeadlineExceeded({ elapsedMs: performance.now() - startedAt, timeoutMs: scenario.workload.timeoutMs })
      )
        abortUseCaseDeadline();
      if (hasRequestMemory) observe();
      if (memoryTimer) clearInterval(memoryTimer);
      validateResult(execution.result, scenario.assertions);
      const resultHash = createResultHash(execution.result, { shouldIgnoreKeyOrder: scenario.shouldIgnoreResultKeyOrder === true });
      const sample = {
        elapsedMs,
        startedAtMs: execution.startedAtMs ?? startedAtMs,
        finishedAtMs: (execution.startedAtMs ?? startedAtMs) + elapsedMs,
        success: true,
        resultHash,
        traceId: execution.traceId,
        traceSampled: execution.traceSampled,
      };
      if (scenario.mode === 'usecase') {
        sample.sqlCount = execution.sqlCount;
        sample.sqlDurationMs = execution.sqlDurationMs;
        sample.sqlMaxParameters = execution.sqlMaxParameters;
        sample.baseElapsedMs = execution.baseElapsedMs;
        sample.controlElapsedMs = execution.controlElapsedMs;
        if (hasRequestMemory) {
          sample.heapPeakDeltaBytes = heapPeak - memoryBefore.heapUsed;
          sample.rssPeakDeltaBytes = rssPeak - memoryBefore.rss;
        }
      }
      return sample;
    } catch (error) {
      return {
        elapsedMs: elapsedMs ?? performance.now() - startedAt,
        startedAtMs,
        finishedAtMs: performance.timeOrigin + performance.now(),
        success: false,
        errorCode: error.message === 'RESULT_ASSERTION_FAILED' ? 'RESULT_ASSERTION_FAILED' : 'REQUEST_FAILED',
        traceId: execution?.traceId ?? error.traceId,
        traceSampled: execution?.traceSampled ?? error.traceSampled,
      };
    } finally {
      if (memoryTimer) clearInterval(memoryTimer);
      if (deadline) clearTimeout(deadline);
    }
  };
  async function executeWarmup(count) {
    for (let index = 0; index < count; index += 1) {
      const sample = await measure();
      if (!sample.success) throw new Error('Warmup failed; no performance measurement was accepted.');
      warmupSamples.push(sample);
    }
  }
  let probe = null;
  try {
    let startedAtMs = 0;
    let startedAt = 0;
    let runnerProcessCpuConstraintsAtStart;
    function startMeasurement() {
      runnerProcessCpuConstraintsAtStart = getRunnerCpuConstraints();
      probe = scenario.mode === 'usecase' ? createProcessProbe() : null;
      startedAtMs = Date.now();
      startedAt = performance.now();
    }
    let next = 0;
    async function worker() {
      while (next < scenario.workload.iterations) {
        const index = next;
        next += 1;
        const sample = await measure();
        samples[index] = sample;
        if (sample.success) successfulHashes.add(sample.resultHash);
      }
    }
    let blockMeasurement = null;
    if (scenario.workload.blockSize > 0) {
      blockMeasurement = await runControlledBlocks({
        iterations: scenario.workload.iterations,
        blockSize: scenario.workload.blockSize,
        warmup: scenario.workload.warmup,
        executeWarmup,
        onMeasurementStart: startMeasurement,
        executeBlock: async (count) => {
          for (let index = 0; index < count; index += 1) {
            const sample = await measure();
            samples.push(sample);
            if (sample.success) successfulHashes.add(sample.resultHash);
          }
        },
      });
    } else {
      await executeWarmup(scenario.workload.warmup);
      startMeasurement();
      const workers = [];
      for (let index = 0; index < Math.min(scenario.workload.concurrency, scenario.workload.iterations); index += 1) workers.push(worker());
      await Promise.all(workers);
    }
    const measuredDurationMs = performance.now() - startedAt,
      finishedAtMs = Date.now();
    const runnerProcessCpuConstraintsAtEnd = getRunnerCpuConstraints();
    if (
      runnerProcessCpuConstraintsAtStart.runnerProcessAvailableParallelism !==
        runnerProcessCpuConstraintsAtEnd.runnerProcessAvailableParallelism ||
      runnerProcessCpuConstraintsAtStart.runnerProcessLinuxCpusAllowedList !==
        runnerProcessCpuConstraintsAtEnd.runnerProcessLinuxCpusAllowedList
    ) {
      throw new Error(
        `Runner process CPU constraints changed during measurement: ${JSON.stringify({
          started: runnerProcessCpuConstraintsAtStart,
          finished: runnerProcessCpuConstraintsAtEnd,
        })}`,
      );
    }
    if (scenario.mode === 'graphql' && manifest) await delay(60);
    const processMetrics = probe ? probe.stop() : getApiMeasurements({ manifest, startedAtMs, finishedAtMs });
    probe = null;
    const assertionsPassed = samples.every((sample) => sample.errorCode !== 'RESULT_ASSERTION_FAILED');
    const correctnessPassed = assertionsPassed && (scenario.requireStableResult === false || successfulHashes.size === 1);
    const report = {
      schemaVersion: 1,
      runId,
      processInstanceId: scenario.mode === 'usecase' ? runId : (manifest?.runId ?? null),
      validationControlDelayMs: validationDelayMs,
      validationControlWorkPercent: validationWorkPercent,
      label: values.label,
      mode: scenario.mode,
      scenarioName: scenario.name,
      scenarioFingerprint: createFingerprint({
        mode: scenario.mode,
        module: scenario.module,
        export: scenario.export,
        query: scenario.query,
        variables: scenario.variables,
        input: scenario.input,
        tenantId: scenario.tenantId,
        tenantHeader: findTenantHeader(scenario.headers),
        actorId: scenario.actorId,
        operationName: scenario.operationName,
        assertions: scenario.assertions,
        requireStableResult: scenario.requireStableResult !== false,
        // Undefined for older scenarios, so their fingerprints do not change.
        shouldIgnoreResultKeyOrder: scenario.shouldIgnoreResultKeyOrder,
      }),
      datasetId,
      dataset,
      verification,
      workload: scenario.workload,
      environment: {
        logLevel: process.env.LOG_LEVEL ?? 'debug',
        traceSampleRatio: scenario.mode === 'usecase' || manifest ? scenario.traceSampleRatio : null,
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        cpuModel: os.cpus()[0]?.model ?? 'unknown',
        cpuCount: os.cpus().length,
        runnerProcessCpuConstraints: runnerProcessCpuConstraintsAtStart,
        ...(manifest?.processResourceConstraints ? { apiProcessResourceConstraints: manifest.processResourceConstraints } : {}),
        ...(manifest?.runtime ? { apiRuntime: manifest.runtime } : {}),
        // Profiling overhead changes timing, so a profiled run is only comparable with runs at the same interval.
        ...(manifest?.cpuProfile ? { apiCpuProfileSamplingIntervalUs: manifest.cpuProfile.samplingIntervalUs } : {}),
        instrumentation: scenario.mode === 'usecase' || manifest ? INSTRUMENTATIONS : 'external-unverified',
        memoryMode: scenario.memoryMode,
        datasetFingerprint: dataset ? createFingerprint(dataset) : null,
        harnessFingerprint,
        databaseFingerprint:
          manifest?.databaseFingerprint ??
          createFingerprint({
            host: process.env.DB_HOST,
            port: process.env.DB_PORT,
            name: process.env.DB_NAME,
            schema: process.env.DB_SCHEMA,
          }),
        apiProfile:
          scenario.mode === 'usecase'
            ? 'provider-graph-no-lifecycle'
            : manifest
              ? 'query-benchmark-no-background-work'
              : 'external-unverified',
      },
      source,
      startedAtMs,
      finishedAtMs,
      serviceName,
      ...(manifest?.cpuProfile ? { apiCpuProfile: manifest.cpuProfile } : {}),
      correctnessPassed,
      resultSignature: scenario.requireStableResult === false || successfulHashes.size !== 1 ? undefined : [...successfulHashes][0],
      summary: createRunSummary({ samples, measuredDurationMs }),
      samples,
      warmupSamples,
      processMetrics,
      blockMeasurement,
      measurement: {
        latency:
          scenario.mode === 'usecase' ? 'UseCase.execute (instrumented)' : 'HTTP round-trip including response body and JSON decoding',
        sql: 'client driver duration including network/decoding; not PostgreSQL EXPLAIN execution time',
        traces:
          scenario.mode === 'usecase' || manifest
            ? `head sampling ratio ${scenario.traceSampleRatio}; telemetry lookup uses sampled trace IDs`
            : 'external sampler configuration unverified',
        memory:
          scenario.mode === 'usecase' && scenario.memoryMode !== 'process'
            ? '2ms sampled process heap/RSS increase; serial requests only, not allocation bytes or retained leak'
            : 'whole measured process window, not per-request memory',
        load:
          scenario.workload.blockSize > 0
            ? 'serial interleaved blocks; throughput and process metrics include controller waits'
            : 'closed-loop fixed concurrency; not an open-loop capacity or SLO test',
        cpu: manifest?.processResourceConstraints
          ? 'runner process available parallelism and Linux Cpus_allowed_list; managed API process CPU affinity and cgroup limits captured at API startup'
          : 'runner process available parallelism and Linux Cpus_allowed_list; the external GraphQL API process CPU affinity is not observed',
        ...(manifest?.cpuProfile
          ? {
              cpuProfile: `V8 sampling profiler in the API main thread every ${manifest.cpuProfile.samplingIntervalUs} µs; latency includes profiling overhead`,
            }
          : {}),
      },
    };
    if (scenario.mode === 'usecase') {
      const { flushTelemetry } = await import('./instrumentation.mjs');
      await flushTelemetry();
    }
    await delay(2000);
    const telemetry = await collectTelemetry({
      grafanaUrl: values.grafana,
      serviceName,
      serviceInstanceId: scenario.mode === 'usecase' ? runId : manifest?.runId,
      startedAtMs,
      finishedAtMs,
      traceIds: samples.flatMap((sample) => (sample.traceId && sample.traceSampled !== false ? [sample.traceId] : [])),
      timeoutMs: 15000,
    });
    writePrivateJson(resolve(outputDirectory, 'telemetry.json'), telemetry);
    if (scenario.mode === 'graphql') {
      const probeRows = readRequestProbes(manifest?.requestProbePath);
      const tracesById = new Map(telemetry.traces.requests.map((request) => [request.traceId, request]));
      for (const sample of samples) {
        const request = probeRows.get(sample.traceId);
        const observed = tracesById.get(sample.traceId);
        if (!request?.complete) continue;
        const countsMatch = request.sqlCount === observed?.sqlCount || (request.sqlCount === 0 && observed?.sqlCount === null);
        if (observed?.found && !countsMatch) continue;
        sample.sqlCount = request.sqlCount;
        sample.sqlDurationMs = request.sqlDurationMs;
      }
      report.summary = createRunSummary({ samples, measuredDurationMs });
    }
    let evaluation = null;
    if (getHarnessFingerprint() !== harnessFingerprint) throw new Error('Harness changed during measurement. Repeat with stable files.');
    if (verification) evaluation = evaluateSingleRun({ result: report, baseline, verification, pointEstimate: values['point-estimate'] });
    report.evaluation = evaluation;
    if (evaluation) writePrivateJson(resolve(outputDirectory, 'evaluation.json'), evaluation);
    if (scenario.diagnostics?.sql) {
      let diagnostics;
      try {
        diagnostics = await adapter.diagnose();
      } catch {
        diagnostics = { status: 'unavailable', reason: 'DIAGNOSTIC_EXECUTION_FAILED' };
      }
      writePrivateJson(resolve(outputDirectory, 'sql-diagnostics.json'), diagnostics);
      report.diagnosticsStatus = diagnostics.status;
    }
    writePrivateJson(resolve(outputDirectory, 'result.json'), report);
    const summary = report.summary;
    const markdown = [
      `# ${scenario.name}: ${values.label}`,
      '',
      `- Mode: ${scenario.mode}`,
      `- Dataset: ${datasetId}`,
      `- Requests: ${summary.attempts}; errors: ${summary.errors}; throughput: ${summary.throughputPerSecond.toFixed(2)}/s`,
      `- Successful latency p50/p95/p99: ${summary.successfulLatencyMs?.p50 ?? 'unavailable'} / ${summary.successfulLatencyMs?.p95 ?? 'unavailable'} / ${summary.successfulLatencyMs?.p99 ?? 'unavailable'} ms`,
      `- SQL calls per request (min/max): ${summary.sqlCount?.min ?? 'unavailable'} / ${summary.sqlCount?.max ?? 'unavailable'}`,
      `- SQL driver duration p50/p95: ${summary.sqlDurationMs?.p50 ?? 'unavailable'} / ${summary.sqlDurationMs?.p95 ?? 'unavailable'} ms`,
      `- Maximum SQL parameter count: ${summary.sqlMaxParameters?.max ?? 'unavailable'}`,
      `- Sampled request heap increase p50/max: ${summary.heapPeakDeltaBytes?.p50 ?? 'unavailable'} / ${summary.heapPeakDeltaBytes?.max ?? 'unavailable'} bytes`,
      `- Sampled process heap/RSS peak: ${processMetrics?.heapUsedPeakBytes ?? 'unavailable'} / ${processMetrics?.rssPeakBytes ?? 'unavailable'} bytes`,
      `- Result consistency: ${correctnessPassed ? 'pass' : 'FAIL'}`,
      `- Telemetry: ${telemetry.status}`,
      `- Verification: ${evaluation?.status ?? 'not requested'}`,
      ...(evaluation?.checks ?? []).map(
        (check) =>
          `- ${check.name}: ${check.status}; actual=${check.actual ?? 'unavailable'}, limit=${check.limit}; baseline=${check.baseline ?? 'n/a'}${check.reason ? `; ${check.reason}` : ''}`,
      ),
      ...(evaluation?.reasons ?? []).map((reason) => `- Verification reason: ${reason}`),
      '',
      '## Measurement boundaries',
      '',
      ...Object.entries(report.measurement).map(([key, value]) => `- ${key}: ${value}`),
      '',
      'Warmup is excluded. Percentiles use nearest rank. HTTP and UseCase reports are not interchangeable.',
      'A low sample count cannot establish a production p95/p99. Dataset identity is supplied by the operator, not a full database content checksum.',
      '',
    ];
    writeFileSync(resolve(outputDirectory, 'report.md'), markdown.join('\n'), { mode: 0o600, flag: 'wx' });
    process.stdout.write(
      `${JSON.stringify({ result: resolve(outputDirectory, 'result.json'), report: resolve(outputDirectory, 'report.md'), summary, correctnessPassed, telemetryStatus: telemetry.status, evaluation }, null, 2)}\n`,
    );
    const unexpectedErrors = summary.errors > 0 && verification?.absolute?.errorRateMax === undefined;
    if (unexpectedErrors || !correctnessPassed || (evaluation && evaluation.status !== 'pass')) process.exitCode = 1;
  } finally {
    if (probe) probe.stop();
    try {
      await adapter.close();
    } finally {
      if (scenario.mode === 'usecase') {
        const { closeTelemetry } = await import('./instrumentation.mjs');
        await closeTelemetry();
      }
    }
  }
  if (values['result-pointer']) writePrivateJson(resolve(values['result-pointer']), { result: resolve(outputDirectory, 'result.json') });
}

async function startApi() {
  loadEnvironment();
  const source = validateBuild();
  if (getApiManifest()) throw new Error('A managed performance API is already running. Stop it before starting another.');
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid local API port.');
  const runId = randomUUID(),
    serviceName = 'sample-perf-api';
  configureTelemetry({ serviceName, runId, version: source.fingerprint.slice(0, 12) });
  mkdirSync(REPORT_ROOT, { recursive: true, mode: 0o700 });
  const probePath = resolve(REPORT_ROOT, `api-${runId}.ndjson`);
  const requestProbePath = resolve(REPORT_ROOT, `requests-${runId}.ndjson`);
  const cpuProfileIntervalUs = parseCpuProfileInterval(process.env[CPU_PROFILE_INTERVAL_ENVIRONMENT]);
  const cpuProfile =
    cpuProfileIntervalUs === null
      ? null
      : { path: resolve(REPORT_ROOT, `cpu-${runId}.cpuprofile`), samplingIntervalUs: cpuProfileIntervalUs };
  if (cpuProfile === null) delete process.env[CPU_PROFILE_PATH_ENVIRONMENT];
  else process.env[CPU_PROFILE_PATH_ENVIRONMENT] = cpuProfile.path;
  Object.assign(process.env, {
    PORT: String(port),
    PERF_PROBE_FILE: probePath,
    PERF_REQUEST_PROBE_FILE: requestProbePath,
    PLATFORM_OUTBOX_WORKER_ENABLED: 'false',
    CLASSROOM_CALLBACK_PROCESSOR_ENABLED: 'false',
  });
  const child = spawn(
    process.execPath,
    ['--import', resolve(PROJECT_ROOT, 'scripts/performance/probe.mjs'), resolve(PROJECT_ROOT, 'scripts/performance/api-bootstrap.mjs')],
    { cwd: PROJECT_ROOT, env: process.env, stdio: 'inherit' },
  );
  const apiManifest = {
    pid: child.pid,
    runId,
    port,
    probePath,
    requestProbePath,
    cpuProfile,
    serviceName,
    source,
    processResourceConstraints: getProcessResourceConstraints(),
    runtime: getRuntimeIdentity(),
    harnessFingerprint: getHarnessFingerprint(),
    databaseFingerprint: createFingerprint({
      host: process.env.DB_HOST,
      port: process.env.DB_PORT,
      name: process.env.DB_NAME,
      schema: process.env.DB_SCHEMA,
    }),
  };
  writeFileSync(resolve(REPORT_ROOT, 'current-api.json'), JSON.stringify(apiManifest), { mode: 0o600 });
  process.stdout.write(`Performance API starting at http://127.0.0.1:${port}/graphql; PID ${child.pid}\n`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
  await new Promise((resolveExit, reject) => {
    child.on('error', reject);
    child.on('exit', (code) => {
      process.exitCode = code ?? 0;
      resolveExit();
    });
  });
}

async function runApiLauncher() {
  if (!values.socket) throw new Error('--socket is required.');
  const launcher = await startApiLauncher({ socketPath: values.socket });
  process.stdout.write(`Performance API launcher listening on ${values.socket}\n`);
  await new Promise((resolveStop) => {
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, resolveStop);
  });
  await launcher.close();
}

async function runSuite() {
  if (!values.suite || values.scenario || values.baseline) throw new Error('Use --suite with a suite file. Each entry owns its baseline.');
  const suitePath = resolve(PROJECT_ROOT, values.suite);
  const suite = JSON.parse(readFileSync(suitePath, 'utf8'));
  if (!Array.isArray(suite.scenarios) || suite.scenarios.length === 0 || suite.scenarios.length > 100)
    throw new Error('A suite requires between 1 and 100 scenarios.');
  for (const entry of suite.scenarios) {
    if (
      !entry ||
      typeof entry.scenario !== 'string' ||
      !existsSync(resolve(PROJECT_ROOT, entry.scenario)) ||
      (entry.baseline !== undefined && (typeof entry.baseline !== 'string' || !existsSync(resolve(PROJECT_ROOT, entry.baseline))))
    )
      throw new Error('Each suite entry requires an existing scenario path and an optional existing baseline path.');
  }
  const outputDirectory = resolve(REPORT_ROOT, `suite-${randomUUID()}`);
  mkdirSync(outputDirectory, { recursive: true, mode: 0o700 });
  const results = [];
  for (const [index, entry] of suite.scenarios.entries()) {
    const pointerPath = resolve(outputDirectory, `scenario-${index + 1}-pointer.json`);
    const args = [];
    if (process.execArgv.includes('--expose-gc')) args.push('--expose-gc');
    args.push(
      resolve(PROJECT_ROOT, 'scripts/performance/cli.mjs'),
      'run',
      '--scenario',
      resolve(PROJECT_ROOT, entry.scenario),
      '--label',
      `${values.label}-${index + 1}`,
      '--env-file',
      values['env-file'],
      '--grafana',
      values.grafana,
      '--result-pointer',
      pointerPath,
    );
    if (values['db-env-file']) args.push('--db-env-file', values['db-env-file']);
    if (values.dataset) args.push('--dataset', values.dataset);
    if (values.criteria) args.push('--criteria', values.criteria);
    if (values['point-estimate']) args.push('--point-estimate');
    if (entry.baseline) args.push('--baseline', resolve(PROJECT_ROOT, entry.baseline));
    process.stdout.write(`Running suite scenario ${index + 1}/${suite.scenarios.length}\n`);
    const child = spawn(process.execPath, args, { cwd: PROJECT_ROOT, env: process.env, stdio: 'inherit' });
    let wasInterrupted = false;
    const interrupt = (signal) => {
      wasInterrupted = true;
      child.kill(signal);
    };
    process.once('SIGINT', interrupt);
    process.once('SIGTERM', interrupt);
    const exitCode = await new Promise((resolveExit, reject) => {
      child.once('error', reject);
      child.once('exit', (code) => resolveExit(code ?? 1));
    });
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
    let status = exitCode === 0 ? 'pass' : 'fail';
    let resultPath = null;
    let reason;
    if (existsSync(pointerPath)) {
      try {
        resultPath = JSON.parse(readFileSync(pointerPath, 'utf8')).result;
        const report = JSON.parse(readFileSync(resultPath, 'utf8'));
        if (report.evaluation && ['inconclusive', 'incomparable', 'insufficient_data', 'fail'].includes(report.evaluation.status))
          status = report.evaluation.status;
      } catch {
        status = 'fail';
        reason = 'RESULT_POINTER_INVALID';
      }
    }
    results.push({ scenario: entry.scenario, baseline: entry.baseline, exitCode, resultPath, status, reason });
    if (wasInterrupted) break;
  }
  const summary = createSuiteSummary({ results, expectedCount: suite.scenarios.length });
  writePrivateJson(resolve(outputDirectory, 'suite.json'), summary);
  process.stdout.write(`${JSON.stringify({ result: resolve(outputDirectory, 'suite.json'), ...summary }, null, 2)}\n`);
  if (summary.status !== 'pass') process.exitCode = 1;
}

async function runRepeatedExperiment() {
  if (!values.scenario) throw new Error('--scenario is required.');
  if (values['candidate-only'] && values['baseline-root']) throw new Error('--candidate-only cannot use --baseline-root.');
  const scenario = JSON.parse(readFileSync(resolve(PROJECT_ROOT, values.scenario), 'utf8'));
  const measurementTarget = values['measurement-target'];
  const blockSize = Number(values['block-size']);
  validateFixedWindowCombination({ measurementTarget, scenario, blockSize, candidateOnly: values['candidate-only'] });
  const verification = values.criteria ? JSON.parse(readFileSync(values.criteria, 'utf8')) : scenario.verification;
  validateVerification(verification, { mode: scenario.mode, memoryMode: scenario.memoryMode });
  if (values['candidate-only'] && Object.keys(verification.regression ?? {}).length > 0)
    throw new Error('Candidate-only experiments require absolute criteria.');
  const statistics = {
    confidence: Number(values.confidence),
    resamples: Number(values.resamples),
    seed: Number(values.seed),
    minimumRounds: Number(values['minimum-rounds']),
    precisionPercent: Number(values['precision-percent']),
    equivalencePercent: Number(values['equivalence-percent'] ?? values['precision-percent']),
  };
  evaluateExperiment({ verification, ...statistics });
  const experiment = await runExperiment({
    scenarioPath: values.scenario,
    baselineRoot: values['candidate-only'] ? null : values['baseline-root'],
    candidateRoot: values['candidate-root'],
    environmentFile: values['env-file'],
    dbEnvironmentFile: values['db-env-file'],
    datasetId: values.dataset,
    label: values.label,
    rounds: Number(values.rounds),
    iterations: Number(values.iterations),
    warmup: Number(values.warmup),
    blockSize,
    measurementTarget,
    controlDelayMs: Number(values['control-delay-ms']),
    controlWorkPercent: Number(values['control-work-percent']),
    errorRateMax: verification.absolute?.errorRateMax ?? 0,
    grafanaUrl: values.grafana,
    apiLauncherSocket: values['api-launcher'],
    ...statistics,
  });
  const statisticalEvaluation = experiment.manifest.complete
    ? evaluateExperiment({
        baselineRuns: values['candidate-only'] ? [] : experiment.baselineRuns,
        candidateRuns: experiment.candidateRuns,
        verification,
        ...statistics,
      })
    : { status: 'insufficient_data', checks: [], reasons: ['experiment did not complete'], failures: experiment.manifest.failures };
  experiment.manifest.verification = verification;
  experiment.manifest.statistics = statistics;
  if (experiment.manifest.complete) {
    experiment.manifest.measurementQuality = calculateExperimentQuality({
      baselineRuns: experiment.baselineRuns,
      candidateRuns: experiment.candidateRuns,
      ...(blockSize > 0 ? { blockSchedule: experiment.manifest.blockSchedule } : {}),
      maximumDriftPercent: Number(values['max-drift-percent']),
      minimumDurationMs: Number(values['min-duration-ms']),
      comparisonTarget: measurementTarget,
      confidence: statistics.confidence,
      resamples: statistics.resamples,
      seed: statistics.seed,
      minimumRounds: statistics.minimumRounds,
    });
  }
  const evaluation = calculateQualityAdjustedEvaluation({
    evaluation: statisticalEvaluation,
    quality: experiment.manifest.measurementQuality,
  });
  experiment.manifest.evaluation = evaluation;
  writeFileSync(resolve(experiment.outputDirectory, 'manifest.json'), `${JSON.stringify(experiment.manifest, null, 2)}\n`, { mode: 0o600 });
  writePrivateJson(resolve(experiment.outputDirectory, 'evaluation.json'), evaluation);
  const markdown = [
    `# ${scenario.name} 반복 측정`,
    '',
    `판정은 **${evaluation.status.toUpperCase()}**입니다.`,
    `측정 품질은 ${experiment.manifest.measurementQuality?.status ?? '확인 불가'}입니다.`,
    `측정 대상은 ${measurementTarget}입니다.`,
    `앞뒤 시간 안정성은 ${experiment.manifest.measurementQuality?.comparison?.temporalStability?.status ?? '해당 없음'}입니다.`,
    '',
    `독립 실행 ${values.rounds}회에 각각 준비 ${values.warmup}회와 측정 ${values.iterations}회를 배정했습니다.`,
    `신뢰수준은 ${statistics.confidence * 100}%이고 bootstrap 재표집은 ${statistics.resamples}회입니다.`,
    `후보 실행의 검증용 추가 대기는 ${values['control-delay-ms']}ms입니다.`,
    `후보 실행의 검증용 추가 CPU 작업은 실행 시간의 ${values['control-work-percent']}%입니다.`,
    '',
    '| 지표 | 추정값 | 신뢰구간 | 상한 기준 | 판정 |',
    '| --- | --- | --- | --- | --- |',
    ...(evaluation.checks ?? []).map(
      (check) =>
        `| ${check.name} | ${check.pointEstimate ?? '관측 결과 참조'} | ${check.ci ? `${check.ci.lower} ~ ${check.ci.upper}` : '해당 없음'} | ${check.limit} | ${check.status.toUpperCase()} |`,
    ),
    '',
    ...(evaluation.reasons ?? []).map((reason) => `- ${reason}`),
    ...(evaluation.checks ?? []).filter((check) => check.reason).map((check) => `- ${check.name} — ${check.reason}`),
    ...(evaluation.checks ?? [])
      .filter((check) => check.changeDirection)
      .map(
        (check) =>
          `- ${check.name} 변화 방향은 ${check.changeDirection}이며 신뢰구간 반폭은 ${check.precision?.halfWidthPercent ?? '확인 불가'}%p입니다.`,
      ),
    '',
    '실행 묶음 전체를 재표집하여 p95를 계산합니다. 같은 회차의 A/B에는 동일한 가중치를 적용합니다.',
    '구간의 상한이 허용 기준 이하면 PASS, 하한이 기준을 초과하면 FAIL, 기준과 겹치면 INCONCLUSIVE입니다.',
    '신뢰구간은 이번 로컬 환경과 입력의 반복 변동을 추정합니다. SQL 수와 오류율은 관측값 기준으로 판정합니다.',
    '',
  ];
  writeFileSync(resolve(experiment.outputDirectory, 'report.md'), markdown.join('\n'), { mode: 0o600, flag: 'wx' });
  process.stdout.write(`${JSON.stringify({ result: resolve(experiment.outputDirectory, 'manifest.json'), evaluation }, null, 2)}\n`);
  if (evaluation.status !== 'pass') process.exitCode = 1;
}

async function runCalibration() {
  if (!values.scenario) throw new Error('--scenario is required.');
  const scenario = JSON.parse(readFileSync(resolve(PROJECT_ROOT, values.scenario), 'utf8'));
  if (scenario.mode !== 'usecase') throw new Error('Calibration with proportional CPU control requires a UseCase scenario.');
  const measurementTarget = values['measurement-target'];
  const blockSize = Number(values['block-size']);
  validateFixedWindowCombination({ measurementTarget, scenario, blockSize, candidateOnly: values['candidate-only'] });
  const verification = values.criteria ? JSON.parse(readFileSync(values.criteria, 'utf8')) : scenario.verification;
  validateVerification(verification, { mode: scenario.mode, memoryMode: scenario.memoryMode });
  const statistics = {
    confidence: Number(values.confidence),
    resamples: Number(values.resamples),
    seed: Number(values.seed),
    minimumRounds: Number(values['minimum-rounds']),
    precisionPercent: Number(values['precision-percent']),
  };
  const qualityOptions = {
    maximumDriftPercent: Number(values['max-drift-percent']),
    minimumDurationMs: Number(values['min-duration-ms']),
    comparisonTarget: measurementTarget,
    confidence: statistics.confidence,
    resamples: statistics.resamples,
    seed: statistics.seed,
    minimumRounds: statistics.minimumRounds,
  };
  const profiles = values['calibration-profiles']
    ? JSON.parse(readFileSync(values['calibration-profiles'], 'utf8'))
    : [
        { warmup: 1000, iterations: 3000, rounds: 3 },
        { warmup: 3000, iterations: 6000, rounds: 3 },
        { warmup: 6000, iterations: 10000, rounds: 3 },
      ];
  const result = await calibrateExperiment({
    experimentOptions: {
      scenarioPath: values.scenario,
      candidateRoot: values['candidate-root'],
      environmentFile: values['env-file'],
      dbEnvironmentFile: values['db-env-file'],
      datasetId: values.dataset,
      grafanaUrl: values.grafana,
      blockSize,
    },
    profiles,
    qualityOptions,
    validationRounds: Number(values['validation-rounds']),
    validationBatches: Number(values['validation-batches']),
    detectableEffectPercent: Number(values['target-effect-percent']),
    initialControlWorkPercent: Number(values['initial-control-work-percent']),
    controlPilotRounds: Number(values['control-pilot-rounds']),
    verification,
    statistics,
  });
  process.stdout.write(
    `${JSON.stringify({ result: resolve(result.outputDirectory, 'manifest.json'), status: result.manifest.status, measurementTarget: result.manifest.protocol.measurementTarget, selectedProfile: result.manifest.selectedProfile, failures: result.manifest.failures }, null, 2)}\n`,
  );
  if (result.manifest.status !== 'validated') process.exitCode = 1;
}

function getSavedExperimentContext({ result, resultPath, calibrationPath }) {
  if (result.kind !== 'performance-experiment' || !result.complete) return result;
  if (!calibrationPath) {
    if (!result.statistics)
      throw new Error('Saved experiment lacks evaluation metadata. Provide --calibration with its parent calibration manifest.');
    return result;
  }
  const calibration = JSON.parse(readFileSync(calibrationPath, 'utf8'));
  if (calibration.kind !== 'performance-calibration') throw new Error('Invalid calibration context for the saved experiment.');
  const controlPilots = calibration.controlPilots ?? [];
  const validationPhases = calibration.validationBatches?.flatMap((batch) => [batch.aa, batch.control]) ?? [
    calibration.validation?.aa,
    calibration.validation?.control,
  ];
  const phases = [...(calibration.pilots ?? []), ...controlPilots, ...validationPhases];
  const phase = phases.find((entry) => typeof entry?.resultPath === 'string' && resolve(entry.resultPath) === resolve(resultPath));
  if (!phase?.complete || !phase.quality || !calibration.protocol?.statistics)
    throw new Error('Calibration context does not contain the completed experiment and its evaluation metadata.');
  const statistics = calibration.protocol.statistics;
  const latency = phase.evaluation?.checks?.find((check) => check.name === 'latencyP95IncreasePercentMax');
  return {
    verification: calibration.protocol.verification,
    statistics: {
      ...statistics,
      confidence: latency?.confidence ?? statistics.confidence,
      resamples: latency?.resamples ?? statistics.resamples,
      seed: latency?.seed ?? statistics.seed,
      minimumRounds: controlPilots.includes(phase) ? calibration.protocol.controlPilotRounds : statistics.minimumRounds,
      equivalencePercent: calibration.protocol.detectableEffectPercent ?? statistics.equivalencePercent,
    },
    measurementQuality: phase.quality,
  };
}

function checkSavedResult() {
  if (!values.result) throw new Error('--result is required.');
  const result = JSON.parse(readFileSync(values.result, 'utf8'));
  const context = getSavedExperimentContext({ result, resultPath: values.result, calibrationPath: values.calibration });
  let verification = context.verification;
  if (values.scenario) verification = JSON.parse(readFileSync(values.scenario, 'utf8')).verification;
  if (values.criteria) verification = JSON.parse(readFileSync(values.criteria, 'utf8'));
  if (!verification) throw new Error('Provide --criteria, --scenario or a result containing verification criteria.');
  const baseline = values.baseline ? JSON.parse(readFileSync(values.baseline, 'utf8')) : undefined;
  let evaluation;
  if (result.kind === 'performance-experiment') {
    if (!result.complete) evaluation = { status: 'insufficient_data', checks: [], reasons: ['experiment did not complete'] };
    else {
      const statisticalEvaluation = evaluateExperiment({
        baselineRuns:
          result.protocol.baselineRoot === null ? [] : result.baselineResults.map((path) => JSON.parse(readFileSync(path, 'utf8'))),
        candidateRuns: result.candidateResults.map((path) => JSON.parse(readFileSync(path, 'utf8'))),
        verification,
        ...context.statistics,
      });
      evaluation = calculateQualityAdjustedEvaluation({ evaluation: statisticalEvaluation, quality: context.measurementQuality });
    }
  } else evaluation = evaluateSingleRun({ result, baseline, verification, pointEstimate: values['point-estimate'] });
  if (values.output) writePrivateJson(resolve(PROJECT_ROOT, values.output), { verification, evaluation });
  process.stdout.write(`${JSON.stringify(evaluation, null, 2)}\n`);
  if (evaluation.status !== 'pass') process.exitCode = 1;
}

function writeCpuProfileReport() {
  if (!values.result) throw new Error('--result is required.');
  const topCount = Number(values.top);
  if (!Number.isSafeInteger(topCount) || topCount < 1 || topCount > 500) throw new Error('--top must be an integer between 1 and 500.');
  const resultPath = resolve(values.result);
  const result = JSON.parse(readFileSync(resultPath, 'utf8'));
  if (!result.apiCpuProfile) throw new Error(`The result was not measured with ${CPU_PROFILE_INTERVAL_ENVIRONMENT} on the managed API.`);
  const { profile, anchor } = readCpuProfile(result.apiCpuProfile.path);
  const summary = calculateCpuProfileSummary({
    profile,
    anchor,
    startedAtMs: result.startedAtMs,
    finishedAtMs: result.finishedAtMs,
    requestCount: result.summary.successes,
    topCount,
  });
  const processMetrics = result.processMetrics ?? null;
  const processCpuMs = processMetrics === null ? null : processMetrics.cpuUserMs + processMetrics.cpuSystemMs;
  const outputDirectory = resolve(resultPath, '..');
  const summaryPath = resolve(outputDirectory, 'cpu-profile-summary.json');
  const markdownPath = resolve(outputDirectory, 'cpu-profile-summary.md');
  writePrivateJson(summaryPath, { ...summary, processCpuMs, profilePath: result.apiCpuProfile.path });
  writeFileSync(markdownPath, toCpuProfileMarkdown({ summary, title: `${result.scenarioName} (${result.label})`, processCpuMs }), {
    mode: 0o600,
    flag: 'wx',
  });
  process.stdout.write(
    `${JSON.stringify({ summary: summaryPath, report: markdownPath, activeMsPerRequest: summary.activeMsPerRequest, requestCount: summary.requestCount }, null, 2)}\n`,
  );
}

async function main() {
  validateCommandOptionOwnership(positionals[0]);
  validateMeasurementTargetValue(positionals[0]);
  validateLocalUrl(values.grafana);
  switch (positionals[0]) {
    case 'doctor':
      process.stdout.write(`${JSON.stringify(await verifyObservability({ grafanaUrl: values.grafana }), null, 2)}\n`);
      break;
    case 'build': {
      executeTool('pnpm', ['install', '--frozen-lockfile']);
      executeTool('pnpm', ['--filter', '@sample/*', 'run', 'build']);
      executeTool('pnpm', ['install', '--frozen-lockfile']);
      executeTool('pnpm', [
        'exec',
        'tsc',
        '-p',
        '.config/typescript/tsconfig.build.json',
        '--outDir',
        'build/performance',
        '--tsBuildInfoFile',
        'build/performance.tsbuildinfo',
      ]);
      executeTool('pnpm', [
        'exec',
        'tsc-alias',
        '-p',
        '.config/typescript/tsconfig.build.json',
        '--outDir',
        'build/performance',
        '--resolve-full-paths',
      ]);
      mkdirSync(BUILD_ROOT, { recursive: true });
      writeFileSync(resolve(BUILD_ROOT, 'manifest.json'), JSON.stringify(getSourceIdentity()));
      break;
    }
    case 'api':
      await startApi();
      break;
    case 'api-launcher':
      await runApiLauncher();
      break;
    case 'run':
      await runScenario();
      break;
    case 'suite':
      await runSuite();
      break;
    case 'experiment':
      await runRepeatedExperiment();
      break;
    case 'calibrate':
      await runCalibration();
      break;
    case 'check':
      checkSavedResult();
      break;
    case 'profile':
      writeCpuProfileReport();
      break;
    case 'compare': {
      if (!values.baseline || !values.candidate) throw new Error('--baseline and --candidate are required.');
      const baseline = JSON.parse(readFileSync(values.baseline, 'utf8')),
        candidate = JSON.parse(readFileSync(values.candidate, 'utf8'));
      const comparison = compareRuns({
        baseline,
        candidate,
        pointEstimate: values['point-estimate'],
        thresholds: {
          maxP95RegressionPercent: Number(values['p95-regression']),
          maxHeapRegressionPercent: Number(values['heap-regression']),
          maxErrorRate: Number(values['max-error-rate']),
        },
      });
      process.stdout.write(`${JSON.stringify(comparison, null, 2)}\n`);
      if (comparison.status !== 'pass') process.exitCode = 1;
      break;
    }
    default:
      process.stdout.write(
        'Usage: pnpm exec node [--expose-gc] scripts/performance/cli.mjs doctor|build|api|api-launcher|run|suite|experiment|calibrate|check|profile|compare\nSee scripts/performance/README.md for scenarios and measurement boundaries.\n',
      );
  }
}

try {
  await main();
} catch (error) {
  process.stderr.write(`Harness failed: ${error.message}\n`);
  process.exitCode = 1;
}
if (positionals[0] === 'run') process.exit(process.exitCode ?? 0);
