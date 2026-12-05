import { performance } from 'node:perf_hooks';

export function executeValidationWork({ baseElapsedMs, percent }) {
  if (!Number.isFinite(baseElapsedMs) || baseElapsedMs < 0 || !Number.isFinite(percent) || percent < 0 || percent > 100)
    throw new TypeError('Validation work requires nonnegative elapsed time and a percentage between 0 and 100.');
  if (percent === 0) return 0;
  const startedAt = performance.now();
  const durationMs = Math.min((baseElapsedMs * percent) / 100, 1000);
  let elapsedMs;
  // Timers round sub-millisecond delays, so the control performs real bounded CPU work.
  do {
    elapsedMs = performance.now() - startedAt;
  } while (elapsedMs < durationMs);
  return elapsedMs;
}
