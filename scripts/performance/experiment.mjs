import { createHash, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { URL } from 'node:url';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { isAbsolute, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { clearTimeout as clearTimer, setTimeout as setTimer } from 'node:timers';
import { PROJECT_ROOT, REPORT_ROOT, validateLocalUrl } from './config.mjs';
import { createBlockController } from './block-control.mjs';
import { startLauncherApiChild } from './api-launcher.mjs';

const STARTUP_TIMEOUT_MS = 60000;
const STOP_TIMEOUT_MS = 5000;
const POLL_INTERVAL_MS = 200;
const INVALID_OPTIONS = 'Invalid performance experiment options';
export const FIXED_WINDOW_REQUIREMENT_MESSAGE = 'fixed-window requires a paired, serial UseCase experiment with interleaved blocks.';
export const MEASUREMENT_TARGET_STABLE_WINDOW = 'stable-window';
export const MEASUREMENT_TARGET_FIXED_WINDOW = 'fixed-window';
export const MEASUREMENT_TARGETS = Object.freeze([MEASUREMENT_TARGET_STABLE_WINDOW, MEASUREMENT_TARGET_FIXED_WINDOW]);

export function buildExperimentOrder(rounds, hasBaseline = true) {
  if (!Number.isInteger(rounds) || rounds < 1) throw new Error(INVALID_OPTIONS);
  return Array.from({ length: rounds }, (_, index) => {
    if (!hasBaseline) return ['candidate'];
    return index % 2 === 0 ? ['baseline', 'candidate'] : ['candidate', 'baseline'];
  });
}

function getHarnessDigest(root) {
  const directory = resolve(root, 'scripts/performance');
  const digest = createHash('sha256');
  for (const name of readdirSync(directory)
    .filter((entry) => entry.endsWith('.mjs'))
    .sort()) {
    digest
      .update(name)
      .update('\0')
      .update(readFileSync(resolve(directory, name)))
      .update('\0');
  }
  return digest.digest('hex');
}

function writeManifest(path, manifest) {
  writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
}

function startChild({ root, args, logPath, controlled = false }) {
  const descriptor = openSync(logPath, 'wx', 0o600);
  let child;
  try {
    child = spawn(process.execPath, ['--expose-gc', resolve(root, 'scripts/performance/cli.mjs'), ...args], {
      cwd: root,
      env: process.env,
      detached: process.platform !== 'win32',
      stdio: controlled ? ['ignore', descriptor, descriptor, 'ipc'] : ['ignore', descriptor, descriptor],
    });
  } finally {
    closeSync(descriptor);
  }
  const completed = new Promise((resolveExit) => {
    let settled = false;
    let processError;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      resolveExit(outcome);
    };
    child.once('error', (error) => {
      if (child.pid === undefined) {
        finish({ code: null, signal: null, error: 'SPAWN_FAILED', errorCode: error.code ?? null, errorMessage: error.message });
      } else processError = error;
    });
    child.once('exit', (code, signal) => {
      const outcome = { code, signal };
      if (processError) outcome.processError = { code: processError.code ?? null, message: processError.message };
      finish(outcome);
    });
  });
  return { child, completed };
}

async function startApiChild({ root, args, logPath, apiLauncherSocket }) {
  if (apiLauncherSocket === undefined) return startChild({ root, args, logPath });
  try {
    return await startLauncherApiChild({ socketPath: apiLauncherSocket, root, args, logPath });
  } catch (error) {
    throw new Error('API_START_FAILED', { cause: error });
  }
}

function getErrorDetails(error) {
  if (error instanceof Error) {
    const details = { name: error.name, message: error.message };
    if (typeof error.code === 'string') details.code = error.code;
    if (error.cause instanceof Error) details.cause = getErrorDetails(error.cause);
    return details;
  }
  return { name: typeof error, message: String(error) };
}

function getChildExitError(outcome) {
  const message =
    outcome.errorMessage ??
    outcome.processError?.message ??
    `Performance child exited before becoming ready (code ${outcome.code}, signal ${outcome.signal})`;
  const error = new Error(message);
  error.code = outcome.errorCode ?? outcome.error ?? outcome.processError?.code ?? 'CHILD_EXITED_BEFORE_READY';
  return error;
}

function getChildProcessError(error) {
  if (error?.code !== 'EPIPE') return error;
  const disconnectedError = new Error('Performance child disconnected', { cause: error });
  disconnectedError.code = 'CHILD_IPC_DISCONNECTED';
  return disconnectedError;
}

function updateChildOutcome({ processHandle, outcome }) {
  if (!processHandle.event) return;
  const entry = processHandle.event[processHandle.eventType];
  if (!entry) return;
  entry.exitedAt = new Date().toISOString();
  entry.exitCode = outcome.code;
  entry.signal = outcome.signal;
  if (outcome.error) {
    entry.spawnError = { code: outcome.errorCode, message: outcome.errorMessage };
  }
  if (outcome.processError) entry.processError = outcome.processError;
  if (processHandle.signalFailures?.length) entry.signalFailures = processHandle.signalFailures;
}

export function buildBlockOrder({ blocks, seed, hasBaseline = true }) {
  if (!Number.isInteger(blocks) || blocks < 1 || !Number.isSafeInteger(seed)) throw new Error(INVALID_OPTIONS);
  let state = seed >>> 0;
  const order = [];
  for (let index = 0; index < blocks; index += 2) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const first = state < 0x80000000 ? ['baseline', 'candidate'] : ['candidate', 'baseline'];
    order.push(hasBaseline ? first : ['candidate']);
    if (index + 1 < blocks) order.push(hasBaseline ? [...first].reverse() : ['candidate']);
  }
  return order;
}

async function runInterleavedRound({ options, index, roots, scenario, outputDirectory, active, manifest, persist, isInterrupted }) {
  const sides = manifest.order[index];
  const handles = new Map();
  const results = {};
  const order = buildBlockOrder({
    blocks: Math.ceil(options.iterations / options.blockSize),
    seed: options.seed + index,
    hasBaseline: roots.baseline !== null,
  });
  const warmupOrder =
    options.warmup > 0
      ? buildBlockOrder({
          blocks: Math.ceil(options.warmup / options.blockSize),
          seed: options.seed + index + 1,
          hasBaseline: roots.baseline !== null,
        })
      : [];
  const round = { round: index + 1, order, warmupOrder, warmupBlocks: [], blocks: [] };
  manifest.blockSchedule.push(round);
  persist();
  let roundError;
  let cleanupError;
  let startingEvent;
  try {
    for (const side of sides) {
      if (isInterrupted()) throw new Error('INTERRUPTED');
      const prefix = `round-${index + 1}-${side}`;
      const scenarioFile = resolve(outputDirectory, `${prefix}-scenario.json`);
      const pointer = resolve(outputDirectory, `${prefix}-pointer.json`);
      const logPath = resolve(outputDirectory, `${prefix}-run.log`);
      writeFileSync(scenarioFile, JSON.stringify(scenario), { mode: 0o600, flag: 'wx' });
      const args = [
        'run',
        '--scenario',
        scenarioFile,
        '--label',
        `${options.label}-${index + 1}-${side}`,
        '--env-file',
        options.environmentFile,
        '--grafana',
        options.grafanaUrl,
        '--result-pointer',
        pointer,
        '--validation-delay-ms',
        String(side === 'candidate' ? options.controlDelayMs : 0),
        '--validation-work-percent',
        String(side === 'candidate' ? options.controlWorkPercent : 0),
      ];
      if (options.dbEnvironmentFile !== undefined) args.push('--db-env-file', options.dbEnvironmentFile);
      if (options.datasetId !== undefined) args.push('--dataset', options.datasetId);
      const event = {
        round: index + 1,
        side,
        startedAt: new Date().toISOString(),
        api: null,
        run: { pid: null, spawnedAt: null, logPath },
      };
      manifest.events.push(event);
      startingEvent = event;
      persist();
      const run = startChild({ root: roots[side], args, logPath, controlled: true });
      run.event = event;
      run.eventType = 'run';
      event.run.pid = run.child.pid ?? null;
      event.run.spawnedAt = new Date().toISOString();
      active.add(run);
      const controller = createBlockController({ child: run.child });
      handles.set(side, { run, controller, pointer, event });
      persist();
      try {
        await Promise.race([
          controller.waitUntilReady(),
          run.completed.then((outcome) => {
            throw getChildExitError(outcome);
          }),
        ]);
      } catch (error) {
        const completedEarly = await Promise.race([run.completed, delay(POLL_INTERVAL_MS).then(() => null)]);
        const failure =
          completedEarly && (completedEarly.error || completedEarly.code !== 0)
            ? getChildExitError(completedEarly)
            : getChildProcessError(error);
        event.run.failure = getErrorDetails(failure);
        persist();
        throw failure;
      }
      startingEvent = undefined;
    }
    let sequence = 0;
    async function executeSchedule({ phase, blockOrder, iterations, blocks }) {
      for (const [blockIndex, blockSides] of blockOrder.entries()) {
        const count = Math.min(options.blockSize, iterations - blockIndex * options.blockSize);
        for (const side of blockSides) {
          if (isInterrupted()) throw new Error('INTERRUPTED');
          sequence += 1;
          const handle = handles.get(side);
          let block;
          let parentStartedAtMonotonicMs;
          let parentFinishedAtMonotonicMs;
          try {
            parentStartedAtMonotonicMs = performance.now();
            block = await handle.controller[phase]({ sequence, count });
            parentFinishedAtMonotonicMs = performance.now();
          } catch (error) {
            const failure = getChildProcessError(error);
            handle.event.run.failure = getErrorDetails(failure);
            persist();
            throw failure;
          }
          blocks.push({ side, ...block, parentStartedAtMonotonicMs, parentFinishedAtMonotonicMs });
        }
      }
      persist();
    }
    await executeSchedule({ phase: 'warmup', blockOrder: warmupOrder, iterations: options.warmup, blocks: round.warmupBlocks });
    await executeSchedule({ phase: 'measure', blockOrder: order, iterations: options.iterations, blocks: round.blocks });
    for (const handle of handles.values()) {
      try {
        await handle.controller.finish();
      } catch (error) {
        handle.event.run.failure = getErrorDetails(error);
        persist();
        throw error;
      }
    }
    for (const [side, handle] of handles) {
      const outcome = await handle.run.completed;
      active.delete(handle.run);
      updateChildOutcome({ processHandle: handle.run, outcome });
      if (isInterrupted()) throw new Error('INTERRUPTED');
      if (outcome.error || outcome.code !== 0) {
        handle.event.run.failure = outcome.error
          ? { name: 'Error', message: outcome.errorMessage ?? outcome.error, code: outcome.errorCode ?? outcome.error }
          : { name: 'Error', message: `Performance child exited (${outcome.signal ?? outcome.code})`, code: 'RUN_FAILED' };
        persist();
        throw new Error('RUN_FAILED');
      }
      if (!existsSync(handle.pointer)) throw new Error('RESULT_POINTER_MISSING');
      const path = JSON.parse(readFileSync(handle.pointer, 'utf8')).result;
      if (typeof path !== 'string' || !existsSync(path)) throw new Error('RESULT_POINTER_INVALID');
      const report = JSON.parse(readFileSync(path, 'utf8'));
      handle.event.run.resultPath = path;
      manifest[`${side}Results`][index] = path;
      results[side] = report;
      persist();
    }
  } catch (error) {
    roundError = error;
    if (startingEvent && !startingEvent.run.failure) startingEvent.run.failure = getErrorDetails(error);
  } finally {
    for (const handle of handles.values()) {
      try {
        handle.controller.close();
      } catch (error) {
        handle.event.run.cleanupFailure = getErrorDetails(error);
        cleanupError ??= error;
      }
    }
    for (const handle of handles.values()) {
      if (active.has(handle.run)) {
        try {
          const outcome = await stopChild(handle.run);
          active.delete(handle.run);
          updateChildOutcome({ processHandle: handle.run, outcome });
        } catch (error) {
          handle.event.run.cleanupFailure = getErrorDetails(error);
          cleanupError ??= error;
        }
      }
      persist();
    }
  }
  if (roundError) throw roundError;
  if (cleanupError) throw cleanupError;
  return results;
}

function signalChild(child, signal) {
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return false;
  try {
    return child.kill(signal);
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
}

async function stopChild(processHandle) {
  if (!processHandle) return undefined;
  const findChildExitOutcome = async () => {
    let timeout;
    const deadline = new Promise((resolveDeadline) => {
      timeout = setTimer(() => resolveDeadline(null), STOP_TIMEOUT_MS);
    });
    const stopped = await Promise.race([processHandle.completed, deadline]);
    clearTimer(timeout);
    return stopped;
  };
  const updateSignalFailures = (signal, error) => {
    processHandle.signalFailures ??= [];
    processHandle.signalFailures.push({ signal, ...getErrorDetails(error) });
  };
  try {
    signalChild(processHandle.child, 'SIGTERM');
  } catch (error) {
    updateSignalFailures('SIGTERM', error);
  }
  const stopped = await findChildExitOutcome();
  if (stopped !== null) return stopped;
  try {
    const wasSent = signalChild(processHandle.child, 'SIGKILL');
    if (!wasSent) throw new Error('SIGKILL was not sent to the performance child');
  } catch (error) {
    updateSignalFailures('SIGKILL', error);
    const stoppedAfterSignalFailure = await findChildExitOutcome();
    if (stoppedAfterSignalFailure !== null) return stoppedAfterSignalFailure;
    throw new Error('Performance child did not exit after SIGKILL failed', { cause: error });
  }
  const stoppedAfterKill = await findChildExitOutcome();
  if (stoppedAfterKill !== null) return stoppedAfterKill;
  throw new Error('Performance child did not exit after SIGKILL');
}

function checkProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
}

async function waitForApiExit({ pid, groupId }) {
  const started = Date.now();
  while (checkProcessAlive(pid) && Date.now() - started < STOP_TIMEOUT_MS) await delay(POLL_INTERVAL_MS);
  if (!checkProcessAlive(pid)) return;
  if (process.platform !== 'win32') {
    try {
      process.kill(-groupId, 'SIGKILL');
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }
  const killedAt = Date.now();
  while (checkProcessAlive(pid) && Date.now() - killedAt < STOP_TIMEOUT_MS) await delay(POLL_INTERVAL_MS);
  if (checkProcessAlive(pid)) throw new Error('API_STOP_FAILED');
}

async function waitForApi({ processHandle, logPath, endpoint, isInterrupted }) {
  const started = Date.now();
  let hasMarker = false;
  while (Date.now() - started < STARTUP_TIMEOUT_MS) {
    if (isInterrupted()) throw new Error('INTERRUPTED');
    if (processHandle.child.exitCode !== null || processHandle.child.signalCode !== null || processHandle.isDisconnected === true)
      throw new Error('API_START_FAILED');
    if (!hasMarker) hasMarker = readFileSync(logPath, 'utf8').includes('Performance API ready');
    if (hasMarker) {
      try {
        const response = await globalThis.fetch(new URL('/health/ready', endpoint), { signal: globalThis.AbortSignal.timeout(1000) });
        if (response.ok) return;
      } catch {
        // Readiness may become available after the server starts listening.
      }
    }
    await delay(POLL_INTERVAL_MS);
  }
  throw new Error('API_START_TIMEOUT');
}

export async function runExperiment({
  scenarioPath,
  baselineRoot = PROJECT_ROOT,
  candidateRoot = PROJECT_ROOT,
  environmentFile = '.env.local',
  dbEnvironmentFile,
  datasetId,
  label = 'experiment',
  rounds = 10,
  iterations = 500,
  warmup = 100,
  blockSize = 0,
  controlDelayMs = 0,
  controlWorkPercent = 0,
  grafanaUrl = 'http://127.0.0.1:3001',
  confidence = 0.95,
  resamples = 5000,
  seed = 20261111,
  onStarted,
  errorRateMax,
  measurementTarget = MEASUREMENT_TARGET_STABLE_WINDOW,
  apiLauncherSocket,
}) {
  if (
    typeof scenarioPath !== 'string' ||
    typeof candidateRoot !== 'string' ||
    (baselineRoot !== null && typeof baselineRoot !== 'string') ||
    typeof environmentFile !== 'string' ||
    !/^[a-zA-Z0-9_-]+$/.test(label) ||
    !Number.isInteger(iterations) ||
    iterations < 1 ||
    iterations > 10000 ||
    !Number.isInteger(warmup) ||
    warmup < 0 ||
    warmup > 10000 ||
    !Number.isInteger(blockSize) ||
    blockSize < 0 ||
    blockSize > iterations ||
    !Number.isInteger(controlDelayMs) ||
    controlDelayMs < 0 ||
    controlDelayMs > 1000 ||
    !Number.isFinite(controlWorkPercent) ||
    controlWorkPercent < 0 ||
    controlWorkPercent > 100 ||
    (controlDelayMs > 0 && controlWorkPercent > 0) ||
    (errorRateMax !== undefined && (!Number.isFinite(errorRateMax) || errorRateMax < 0 || errorRateMax > 1)) ||
    !MEASUREMENT_TARGETS.includes(measurementTarget) ||
    typeof confidence !== 'number' ||
    !Number.isFinite(confidence) ||
    confidence <= 0 ||
    confidence >= 1 ||
    !Number.isInteger(resamples) ||
    resamples < 1 ||
    !Number.isSafeInteger(seed) ||
    (apiLauncherSocket !== undefined && (typeof apiLauncherSocket !== 'string' || !isAbsolute(apiLauncherSocket)))
  )
    throw new Error(INVALID_OPTIONS);
  validateLocalUrl(grafanaUrl);
  const order = buildExperimentOrder(rounds, baselineRoot !== null);
  const roots = { baseline: baselineRoot === null ? null : resolve(baselineRoot), candidate: resolve(candidateRoot) };
  const scenario = JSON.parse(readFileSync(resolve(PROJECT_ROOT, scenarioPath), 'utf8'));
  if (
    !['usecase', 'graphql'].includes(scenario.mode) ||
    (scenario.mode === 'graphql' && (controlDelayMs !== 0 || controlWorkPercent !== 0 || blockSize > 0)) ||
    (blockSize > 0 && (scenario.workload?.concurrency ?? 1) !== 1) ||
    (apiLauncherSocket !== undefined && scenario.mode !== 'graphql')
  )
    throw new Error(INVALID_OPTIONS);
  if (
    measurementTarget === MEASUREMENT_TARGET_FIXED_WINDOW &&
    (baselineRoot === null || scenario.mode !== 'usecase' || blockSize < 1 || (scenario.workload?.concurrency ?? 1) !== 1)
  )
    throw new Error(FIXED_WINDOW_REQUIREMENT_MESSAGE);
  if (roots.baseline && getHarnessDigest(roots.baseline) !== getHarnessDigest(roots.candidate))
    throw new Error('Experiment harness differs between worktrees');
  const requestErrorLimit = errorRateMax ?? scenario.verification?.absolute?.errorRateMax ?? 0;
  scenario.verification = { absolute: { errorRateMax: requestErrorLimit } };
  delete scenario.diagnostics;
  scenario.workload = { ...scenario.workload, warmup, iterations, blockSize };
  const endpoint = scenario.mode === 'graphql' ? validateLocalUrl(scenario.endpoint ?? 'http://127.0.0.1:3334/graphql') : null;
  const port = endpoint ? Number(endpoint.port || (endpoint.protocol === 'https:' ? 443 : 80)) : null;
  if (endpoint && (endpoint.protocol !== 'http:' || port < 1024 || port > 65535)) throw new Error(INVALID_OPTIONS);
  const outputDirectory = resolve(REPORT_ROOT, `experiment-${label}-${randomUUID()}`);
  mkdirSync(outputDirectory, { recursive: true, mode: 0o700 });
  const manifestPath = resolve(outputDirectory, 'manifest.json');
  const manifest = {
    schemaVersion: 1,
    kind: 'performance-experiment',
    complete: false,
    rounds,
    order,
    baselineResults: Array(rounds).fill(null),
    candidateResults: Array(rounds).fill(null),
    failures: [],
    events: [],
    blockSchedule: [],
    protocol: {
      scenarioPath: resolve(PROJECT_ROOT, scenarioPath),
      baselineRoot: roots.baseline,
      candidateRoot: roots.candidate,
      datasetId: datasetId ?? scenario.dataset?.id ?? null,
      iterations,
      warmup,
      blockSize,
      controlDelayMs,
      controlWorkPercent,
      blockTimingClock: blockSize > 0 ? 'parent-monotonic' : null,
      measurementTarget,
      errorRateMax: requestErrorLimit,
      confidence,
      resamples,
      seed,
      grafanaUrl,
      apiLauncherSocket: apiLauncherSocket ?? null,
    },
  };
  const baselineRuns = Array(rounds).fill(null);
  const candidateRuns = Array(rounds).fill(null);
  const persist = () => writeManifest(manifestPath, manifest);
  persist();
  if (onStarted) onStarted(outputDirectory);
  let interrupted = false;
  const active = new Set();
  const onSignal = () => {
    interrupted = true;
    for (const handle of active) {
      try {
        signalChild(handle.child, 'SIGTERM');
      } catch (error) {
        const entry = handle.event?.[handle.eventType];
        if (entry) entry.signalFailure = getErrorDetails(error);
        manifest.complete = false;
        manifest.failures.push({ code: 'CHILD_SIGNAL_FAILED', ...getErrorDetails(error) });
      }
    }
    persist();
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  try {
    for (let index = 0; index < rounds; index += 1) {
      if (blockSize > 0) {
        process.stdout.write(`Interleaved experiment round ${index + 1}/${rounds}\n`);
        const results = await runInterleavedRound({
          options: {
            label,
            iterations,
            warmup,
            blockSize,
            seed,
            environmentFile,
            dbEnvironmentFile,
            datasetId,
            grafanaUrl,
            controlDelayMs,
            controlWorkPercent,
          },
          index,
          roots,
          scenario,
          outputDirectory,
          active,
          manifest,
          persist,
          isInterrupted: () => interrupted,
        });
        baselineRuns[index] = results.baseline ?? null;
        candidateRuns[index] = results.candidate;
        continue;
      }
      for (const side of order[index]) {
        if (interrupted) throw new Error('INTERRUPTED');
        process.stdout.write(`Experiment round ${index + 1}/${rounds}: ${side}\n`);
        const root = roots[side];
        const prefix = `round-${index + 1}-${side}`;
        const scenarioFile = resolve(outputDirectory, `${prefix}-scenario.json`);
        const pointer = resolve(outputDirectory, `${prefix}-pointer.json`);
        writeFileSync(scenarioFile, JSON.stringify(scenario), { mode: 0o600, flag: 'wx' });
        const environmentArgs = ['--env-file', environmentFile, '--grafana', grafanaUrl];
        if (dbEnvironmentFile !== undefined) environmentArgs.push('--db-env-file', dbEnvironmentFile);
        const event = { round: index + 1, side, startedAt: new Date().toISOString(), api: null, run: null };
        manifest.events.push(event);
        persist();
        let api;
        let sideError;
        let apiCleanupError;
        try {
          if (endpoint) {
            const apiLog = resolve(outputDirectory, `${prefix}-api.log`);
            try {
              api = await startApiChild({
                root,
                args: ['api', ...environmentArgs, '--port', String(port)],
                logPath: apiLog,
                apiLauncherSocket,
              });
            } catch (error) {
              event.api = { pid: null, logPath: apiLog, launchFailure: getErrorDetails(error.cause ?? error) };
              persist();
              throw error;
            }
            api.event = event;
            api.eventType = 'api';
            active.add(api);
            event.api = { pid: api.child.pid ?? null, spawnedAt: new Date().toISOString(), logPath: apiLog };
            persist();
            await waitForApi({ processHandle: api, logPath: apiLog, endpoint, isInterrupted: () => interrupted });
            const apiManifest = JSON.parse(readFileSync(resolve(root, 'reports/performance/current-api.json'), 'utf8'));
            if (!Number.isInteger(apiManifest.pid) || typeof apiManifest.runId !== 'string') throw new Error('API_START_FAILED');
            event.api.processInstanceId = apiManifest.runId;
            event.api.serverPid = apiManifest.pid;
            event.api.readyAt = new Date().toISOString();
            persist();
          }
          const args = [
            'run',
            '--scenario',
            scenarioFile,
            '--label',
            `${label}-${index + 1}-${side}`,
            ...environmentArgs,
            '--result-pointer',
            pointer,
            '--validation-delay-ms',
            String(side === 'candidate' ? controlDelayMs : 0),
            '--validation-work-percent',
            String(side === 'candidate' ? controlWorkPercent : 0),
          ];
          if (datasetId !== undefined) args.push('--dataset', datasetId);
          const logPath = resolve(outputDirectory, `${prefix}-run.log`);
          const run = startChild({ root, args, logPath });
          run.event = event;
          run.eventType = 'run';
          active.add(run);
          event.run = { pid: run.child.pid ?? null, spawnedAt: new Date().toISOString(), logPath };
          persist();
          const outcome = await run.completed;
          active.delete(run);
          updateChildOutcome({ processHandle: run, outcome });
          if (interrupted) throw new Error('INTERRUPTED');
          if (outcome.error || outcome.code !== 0) {
            event.run.failure = outcome.error
              ? { name: 'Error', message: outcome.errorMessage ?? outcome.error, code: outcome.errorCode ?? outcome.error }
              : { name: 'Error', message: `Performance child exited (${outcome.signal ?? outcome.code})`, code: 'RUN_FAILED' };
            persist();
            throw new Error('RUN_FAILED');
          }
          if (!existsSync(pointer)) throw new Error('RESULT_POINTER_MISSING');
          const resultPath = JSON.parse(readFileSync(pointer, 'utf8')).result;
          if (typeof resultPath !== 'string' || !existsSync(resultPath)) throw new Error('RESULT_POINTER_INVALID');
          const report = JSON.parse(readFileSync(resultPath, 'utf8'));
          event.run.pointerAt = new Date().toISOString();
          event.run.resultPath = resultPath;
          if (side === 'baseline') {
            manifest.baselineResults[index] = resultPath;
            baselineRuns[index] = report;
          } else {
            manifest.candidateResults[index] = resultPath;
            candidateRuns[index] = report;
          }
          persist();
        } catch (error) {
          sideError = error;
          if (event.run && !event.run.failure) event.run.failure = getErrorDetails(error);
          persist();
        } finally {
          if (api) {
            try {
              const outcome = await stopChild(api);
              active.delete(api);
              updateChildOutcome({ processHandle: api, outcome });
            } catch (error) {
              event.api.cleanupFailure = getErrorDetails(error);
              apiCleanupError = error;
            }
            if (event.api.serverPid) {
              try {
                await waitForApiExit({ pid: event.api.serverPid, groupId: api.child.pid });
              } catch (error) {
                event.api.cleanupFailure = getErrorDetails(error);
                apiCleanupError ??= error;
              }
            }
            persist();
          }
        }
        if (sideError) throw sideError;
        if (apiCleanupError) throw apiCleanupError;
      }
    }
    manifest.complete = true;
  } catch (error) {
    manifest.complete = false;
    const knownFailures = [
      'INTERRUPTED',
      'API_START_FAILED',
      'API_START_TIMEOUT',
      'API_STOP_FAILED',
      'RUN_FAILED',
      'RESULT_POINTER_MISSING',
      'RESULT_POINTER_INVALID',
    ];
    const message = error instanceof Error ? error.message : String(error);
    const errorCode = error instanceof Error && typeof error.code === 'string' ? error.code : null;
    const failureCode = knownFailures.includes(message) ? message : (errorCode ?? 'EXPERIMENT_FAILED');
    const failure = { code: failureCode };
    if (failureCode !== message) Object.assign(failure, getErrorDetails(error));
    manifest.failures.push(failure);
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    let hasCleanupFailure = false;
    for (const handle of active) {
      try {
        const outcome = await stopChild(handle);
        active.delete(handle);
        updateChildOutcome({ processHandle: handle, outcome });
      } catch (error) {
        hasCleanupFailure = true;
        if (handle.event) {
          const entry = handle.event[handle.eventType];
          if (entry) entry.cleanupFailure = getErrorDetails(error);
        }
        manifest.failures.push({ code: 'CHILD_CLEANUP_FAILED', ...getErrorDetails(error) });
      }
    }
    if (hasCleanupFailure) manifest.complete = false;
    persist();
  }
  return { outputDirectory, manifest, baselineRuns, candidateRuns };
}
