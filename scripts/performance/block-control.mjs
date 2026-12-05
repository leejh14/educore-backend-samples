import { clearTimeout, setTimeout } from 'node:timers';
import { performance } from 'node:perf_hooks';
import process from 'node:process';

const DEFAULT_TIMEOUT_MS = 120000;
const INVALID_CONTROL = 'Invalid performance block control message';

function makeError(message) {
  return new Error(message);
}

function sendMessage(channel, message) {
  return new Promise((resolve, reject) => {
    try {
      channel.send(message, (error) => {
        if (error) reject(error);
        else resolve();
      });
    } catch (error) {
      reject(error);
    }
  });
}

export function createBlockController({ child, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  if (
    child === null ||
    typeof child !== 'object' ||
    typeof child.on !== 'function' ||
    typeof child.off !== 'function' ||
    typeof child.send !== 'function' ||
    !Number.isFinite(timeoutMs) ||
    timeoutMs <= 0
  )
    throw new TypeError(INVALID_CONTROL);

  let ready = false;
  let closed = false;
  let finishing = false;
  let terminalError;
  let pending;

  function removeListeners() {
    child.off('message', onMessage);
    child.off('error', onError);
    child.off('exit', onExit);
    child.off('disconnect', onDisconnect);
  }

  function clearPending(error, value) {
    if (!pending) return;
    const current = pending;
    pending = undefined;
    clearTimeout(current.timer);
    if (error) current.reject(error);
    else current.resolve(value);
  }

  function fail(error) {
    terminalError ??= error instanceof Error ? error : makeError('Performance child process failed');
    clearPending(terminalError);
    removeListeners();
  }

  function onMessage(message) {
    if (message?.type === 'performance-ready') {
      if (ready) return;
      ready = true;
      if (pending?.type === 'ready') clearPending(undefined, undefined);
      else if (pending) fail(makeError('Unexpected performance-ready message'));
      return;
    }
    if (message?.type === 'performance-block-complete') {
      if (!['warmup', 'measure'].includes(pending?.type)) {
        fail(makeError('Unexpected performance-block-complete message'));
        return;
      }
      if (
        message.phase !== pending.phase ||
        message.block?.phase !== pending.phase ||
        message.sequence !== pending.sequence ||
        message.block?.sequence !== pending.sequence
      ) {
        fail(makeError('Performance block sequence mismatch'));
        return;
      }
      clearPending(undefined, message.block);
      return;
    }
    if (message?.type === 'performance-finished') {
      if (!finishing) fail(makeError('Performance child finished before parent finish command'));
      else if (pending?.type === 'finish-send') clearPending(undefined, undefined);
    }
  }

  function onError(error) {
    fail(error);
  }

  function onExit(code, signal) {
    if (code !== 0 || !finishing) fail(makeError(`Performance child exited early (${signal ?? code})`));
  }

  function onDisconnect() {
    if (finishing) return;
    const error = makeError('Performance child disconnected');
    error.code = 'CHILD_IPC_DISCONNECTED';
    fail(error);
  }

  child.on('message', onMessage);
  child.on('error', onError);
  child.on('exit', onExit);
  child.on('disconnect', onDisconnect);

  function ensureOpen() {
    if (closed) throw makeError('Performance block controller is closed');
    if (terminalError) throw terminalError;
  }

  function waitFor({ type, phase, sequence, message }) {
    ensureOpen();
    if (pending) throw makeError('A performance block request is already pending');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        fail(makeError(`Performance child ${type} timed out`));
      }, timeoutMs);
      pending = { type, phase, sequence, resolve, reject, timer };
      if (message) {
        const request = pending;
        void sendMessage(child, message)
          .then(() => {
            if (type === 'finish-send' && pending === request) clearPending(undefined, undefined);
          })
          .catch((error) => fail(error));
      }
    });
  }

  async function waitUntilReady() {
    ensureOpen();
    if (ready) return;
    await waitFor({ type: 'ready' });
  }

  async function requestBlock({ phase, sequence, count }) {
    ensureOpen();
    if (!ready) throw new TypeError('Performance child is not ready');
    if (!Number.isSafeInteger(sequence) || sequence < 1 || !Number.isSafeInteger(count) || count < 1) throw new TypeError(INVALID_CONTROL);
    const type = phase === 'warmup' ? 'performance-warmup' : 'performance-measure';
    return waitFor({ type: phase, phase, sequence, message: { type, sequence, count } });
  }

  async function warmup({ sequence, count }) {
    return requestBlock({ phase: 'warmup', sequence, count });
  }

  async function measure({ sequence, count }) {
    return requestBlock({ phase: 'measure', sequence, count });
  }

  async function finish() {
    ensureOpen();
    if (!ready) throw new TypeError('Performance child is not ready');
    if (finishing) throw makeError('Performance child finish was already requested');
    if (pending) throw makeError('A performance block request is already pending');
    finishing = true;
    try {
      await waitFor({ type: 'finish-send', message: { type: 'performance-finish' } });
    } catch (error) {
      finishing = false;
      throw error;
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    clearPending(makeError('Performance block controller closed'));
    removeListeners();
  }

  return { waitUntilReady, warmup, measure, finish, close };
}

export async function runControlledBlocks({
  iterations,
  blockSize,
  warmup = 0,
  executeBlock,
  executeWarmup,
  onMeasurementStart,
  channel = process,
}) {
  if (
    !Number.isSafeInteger(iterations) ||
    iterations < 1 ||
    !Number.isSafeInteger(blockSize) ||
    blockSize < 1 ||
    !Number.isSafeInteger(warmup) ||
    warmup < 0 ||
    typeof executeBlock !== 'function' ||
    (warmup > 0 && typeof executeWarmup !== 'function') ||
    (onMeasurementStart !== undefined && typeof onMeasurementStart !== 'function') ||
    channel === null ||
    typeof channel.on !== 'function' ||
    typeof channel.off !== 'function' ||
    typeof channel.send !== 'function'
  )
    throw new TypeError(INVALID_CONTROL);

  const blocks = [];
  let activeDurationMs = 0;
  let completedIterations = 0;
  let completedWarmup = 0;
  let measurementStarted = false;
  let lastSequence = 0;
  let busy = false;
  let settled = false;
  let rejectRun;
  let resolveRun;
  const result = new Promise((resolve, reject) => {
    resolveRun = resolve;
    rejectRun = reject;
  });

  function cleanup() {
    channel.off('message', onMessage);
    channel.off('disconnect', onDisconnect);
  }

  function fail(error) {
    if (settled) return;
    settled = true;
    cleanup();
    rejectRun(error instanceof Error ? error : makeError('Performance parent process failed'));
  }

  function onDisconnect() {
    fail(makeError('Performance parent disconnected'));
  }

  async function handleMessage(message) {
    if (settled) return;
    if (busy) {
      fail(makeError('Concurrent performance block command'));
      return;
    }
    busy = true;
    try {
      if (message?.type === 'performance-finish') {
        if (completedWarmup !== warmup || completedIterations !== iterations)
          throw makeError('Performance parent finished before all iterations');
        await sendMessage(channel, { type: 'performance-finished' });
        if (settled) return;
        cleanup();
        if (typeof channel.disconnect === 'function') channel.disconnect();
        settled = true;
        resolveRun({ blocks, activeDurationMs });
        return;
      }
      const isWarmup = message?.type === 'performance-warmup';
      if (!isWarmup && message?.type !== 'performance-measure') throw makeError(INVALID_CONTROL);
      if (isWarmup ? measurementStarted || completedWarmup >= warmup : completedWarmup !== warmup)
        throw makeError('Performance warmup and measurement phases are out of order');
      const { sequence, count } = message;
      const phase = isWarmup ? 'warmup' : 'measure';
      const completed = isWarmup ? completedWarmup : completedIterations;
      const targetIterations = isWarmup ? warmup : iterations;
      const remainingIterations = targetIterations - completed;
      if (
        !Number.isSafeInteger(sequence) ||
        sequence <= lastSequence ||
        !Number.isSafeInteger(count) ||
        count < 1 ||
        count > blockSize ||
        count > remainingIterations
      )
        throw makeError(INVALID_CONTROL);

      if (!isWarmup && !measurementStarted) {
        if (onMeasurementStart) await onMeasurementStart();
        if (settled) return;
        measurementStarted = true;
      }
      const startedAtMonotonicMs = performance.now();
      const startedAtMs = performance.timeOrigin + startedAtMonotonicMs;
      await (isWarmup ? executeWarmup(count) : executeBlock(count));
      if (settled) return;
      const finishedAtMonotonicMs = performance.now();
      const finishedAtMs = performance.timeOrigin + finishedAtMonotonicMs;
      if (!Number.isFinite(startedAtMs) || !Number.isFinite(finishedAtMs) || finishedAtMonotonicMs < startedAtMonotonicMs)
        throw makeError('Invalid performance block timestamps');
      const block = {
        phase,
        sequence,
        start: completed,
        end: completed + count,
        startedAtMs,
        finishedAtMs,
      };
      if (isWarmup) completedWarmup += count;
      else {
        blocks.push(block);
        activeDurationMs += finishedAtMonotonicMs - startedAtMonotonicMs;
        completedIterations += count;
      }
      lastSequence = sequence;
      await sendMessage(channel, { type: 'performance-block-complete', phase, sequence, block });
    } catch (error) {
      fail(error);
      return;
    } finally {
      busy = false;
    }
  }

  function onMessage(message) {
    void handleMessage(message);
  }

  channel.on('message', onMessage);
  channel.on('disconnect', onDisconnect);
  try {
    await sendMessage(channel, { type: 'performance-ready' });
  } catch (error) {
    fail(error);
  }
  return result;
}
