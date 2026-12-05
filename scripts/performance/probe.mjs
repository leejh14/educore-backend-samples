import { setInterval, clearInterval } from 'node:timers';
import process from 'node:process';
import { appendFileSync } from 'node:fs';
import { performance, PerformanceObserver, monitorEventLoopDelay } from 'node:perf_hooks';
import {
  CPU_PROFILE_INTERVAL_ENVIRONMENT,
  CPU_PROFILE_PATH_ENVIRONMENT,
  parseCpuProfileInterval,
  startCpuProfiler,
} from './cpu-profile.mjs';

export function createProcessProbe() {
  const samples = [];
  const gcEvents = [];
  const startedAt = performance.now();
  const startedCpu = process.cpuUsage();
  let gcCount = 0;
  let gcDurationMs = 0;
  let memoryObservationDurationMs = 0;
  const eventLoop = monitorEventLoopDelay({ resolution: 10 });
  const recordGcEntries = (entries) => {
    for (const entry of entries) {
      if (entry.startTime < startedAt) continue;
      gcCount += 1;
      gcDurationMs += entry.duration;
      gcEvents.push({ startedAtMs: performance.timeOrigin + entry.startTime, durationMs: entry.duration });
    }
  };
  const observer = new PerformanceObserver((list) => recordGcEntries(list.getEntries()));
  observer.observe({ entryTypes: ['gc'] });
  eventLoop.enable();
  const observe = () => {
    const observedAt = performance.now();
    const memory = process.memoryUsage();
    const observationDurationMs = performance.now() - observedAt;
    memoryObservationDurationMs += observationDurationMs;
    samples.push({
      atMs: performance.timeOrigin + observedAt,
      heapUsedBytes: memory.heapUsed,
      rssBytes: memory.rss,
      observationDurationMs,
    });
  };
  observe();
  const timer = setInterval(observe, 10);
  timer.unref();
  return {
    stop() {
      clearInterval(timer);
      observe();
      recordGcEntries(observer.takeRecords());
      observer.disconnect();
      eventLoop.disable();
      const cpu = process.cpuUsage(startedCpu);
      return {
        scope: 'process',
        samplingIntervalMs: 10,
        durationMs: performance.now() - startedAt,
        memoryObservationDurationMs,
        heapUsedPeakBytes: samples.reduce((peak, sample) => Math.max(peak, sample.heapUsedBytes), 0),
        rssPeakBytes: samples.reduce((peak, sample) => Math.max(peak, sample.rssBytes), 0),
        cpuUserMs: cpu.user / 1000,
        cpuSystemMs: cpu.system / 1000,
        gcCount,
        gcDurationMs,
        gcEvents,
        eventLoopDelayP95Ms: eventLoop.percentile(95) / 1e6,
        samples,
      };
    },
  };
}

// A separate server process prevents load-generator allocations from being reported as API memory.
if (process.env.PERF_PROBE_FILE) {
  const probePath = process.env.PERF_PROBE_FILE;
  // The managed API sets the profile path only for its own child process, so the runner never profiles itself.
  const cpuProfilePath = process.env[CPU_PROFILE_PATH_ENVIRONMENT];
  if (cpuProfilePath)
    startCpuProfiler({ profilePath: cpuProfilePath, intervalUs: parseCpuProfileInterval(process.env[CPU_PROFILE_INTERVAL_ENVIRONMENT]) });
  let gcCount = 0;
  let gcDurationMs = 0;
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      gcCount += 1;
      gcDurationMs += entry.duration;
    }
  });
  observer.observe({ entryTypes: ['gc'] });
  const eventLoop = monitorEventLoopDelay({ resolution: 10 });
  eventLoop.enable();
  const timer = setInterval(() => {
    const memory = process.memoryUsage();
    appendFileSync(
      probePath,
      `${JSON.stringify({
        atMs: Date.now(),
        pid: process.pid,
        heapUsedBytes: memory.heapUsed,
        rssBytes: memory.rss,
        cpu: process.cpuUsage(),
        gcCount,
        gcDurationMs,
        eventLoopDelayP95Ms: eventLoop.percentile(95) / 1e6,
      })}\n`,
      { mode: 0o600 },
    );
    eventLoop.reset();
  }, 50);
  timer.unref();
}
