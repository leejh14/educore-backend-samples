import process from 'node:process';
import inspector from 'node:inspector';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const CPU_PROFILE_INTERVAL_ENVIRONMENT = 'PERF_CPU_PROFILE_INTERVAL_US';
export const CPU_PROFILE_PATH_ENVIRONMENT = 'PERF_CPU_PROFILE_PATH';
export const MIN_CPU_PROFILE_INTERVAL_US = 100;
export const MAX_CPU_PROFILE_INTERVAL_US = 100000;
const CPU_PROFILE_FILE_MODE = 0o600;
const MICROSECONDS_PER_MILLISECOND = 1000;
const DEFAULT_TOP_FUNCTION_COUNT = 30;
const PERCENT = 100;
const INVALID_INTERVAL = `${CPU_PROFILE_INTERVAL_ENVIRONMENT} must be an integer between ${MIN_CPU_PROFILE_INTERVAL_US} and ${MAX_CPU_PROFILE_INTERVAL_US}.`;
const PROFILE_NOT_FLUSHED =
  'The API CPU profile has not been written yet. Stop the performance API so it can flush the profile, then retry.';
const INVALID_PROFILE = 'The CPU profile or its clock anchor is invalid.';
const PROFILE_WINDOW_UNCOVERED = 'The CPU profile does not cover the measured window of this result.';

// V8 reports these pseudo-frames instead of JavaScript functions; they are kept apart from code categories.
const IDLE_FRAME = '(idle)';
const GARBAGE_COLLECTOR_FRAME = '(garbage collector)';
const PROGRAM_FRAME = '(program)';
const ROOT_FRAME = '(root)';
const CATEGORY_IDLE = 'idle';
const CATEGORY_GARBAGE_COLLECTOR = 'gc';
const CATEGORY_PROGRAM = 'program';
const CATEGORY_NATIVE = 'native';
const CATEGORY_NODE_CORE = 'node-core';
const CATEGORY_OTHER = 'other';
const NODE_MODULES_SEGMENT = '/node_modules/';
const APP_SOURCE_SEGMENT = '/build/performance/src/';
const LIBRARY_SEGMENT = '/libs/';
const APP_GROUP_DEPTH_BY_ROOT = new Map([
  ['domains', 2],
  ['shared', 2],
]);

/** Returns the sampling interval requested for the managed API, or null when CPU profiling is off. */
export function parseCpuProfileInterval(value) {
  if (value === undefined || value === '') return null;
  const intervalUs = Number(value);
  if (!Number.isSafeInteger(intervalUs) || intervalUs < MIN_CPU_PROFILE_INTERVAL_US || intervalUs > MAX_CPU_PROFILE_INTERVAL_US)
    throw new Error(INVALID_INTERVAL);
  return intervalUs;
}

export function toCpuProfileAnchorPath(profilePath) {
  return `${profilePath}.anchor.json`;
}

/**
 * Starts the V8 sampling profiler inside the current process and writes the profile when the process exits.
 * V8 timestamps use a monotonic clock that differs from Date.now(), so the epoch time at profiler start is stored
 * beside the profile and later used to select the samples of a measured window.
 */
export function startCpuProfiler({ profilePath, intervalUs }) {
  const session = new inspector.Session();
  session.connect();
  session.post('Profiler.enable');
  session.post('Profiler.setSamplingInterval', { interval: intervalUs });
  let startedAtEpochMs = null;
  // An in-process inspector session answers synchronously, so the anchor is taken right after V8 starts sampling.
  session.post('Profiler.start', () => {
    startedAtEpochMs = Date.now();
  });
  let isWritten = false;
  const writeProfile = () => {
    if (isWritten) return;
    isWritten = true;
    let profile = null;
    session.post('Profiler.stop', (error, response) => {
      if (error) {
        process.stderr.write(`CPU profile could not be stopped: ${error.message}\n`);
        return;
      }
      profile = response.profile;
    });
    session.disconnect();
    if (profile === null || startedAtEpochMs === null) return;
    writeFileSync(profilePath, JSON.stringify(profile), { mode: CPU_PROFILE_FILE_MODE, flag: 'wx' });
    writeFileSync(
      toCpuProfileAnchorPath(profilePath),
      JSON.stringify({ startedAtEpochMs, profileStartTimeUs: profile.startTime, samplingIntervalUs: intervalUs }),
      { mode: CPU_PROFILE_FILE_MODE, flag: 'wx' },
    );
  };
  // Only synchronous work runs during 'exit'; the inspector stop and file writes are synchronous.
  process.once('exit', writeProfile);
  return { writeProfile };
}

export function readCpuProfile(profilePath) {
  const anchorPath = toCpuProfileAnchorPath(profilePath);
  if (!existsSync(profilePath) || !existsSync(anchorPath)) throw new Error(PROFILE_NOT_FLUSHED);
  return { profile: JSON.parse(readFileSync(profilePath, 'utf8')), anchor: JSON.parse(readFileSync(anchorPath, 'utf8')) };
}

function toSourcePath(url) {
  if (url.startsWith('file://')) return fileURLToPath(url);
  return url;
}

function findPackageName(sourcePath) {
  const index = sourcePath.lastIndexOf(NODE_MODULES_SEGMENT);
  if (index < 0) return null;
  const segments = sourcePath.slice(index + NODE_MODULES_SEGMENT.length).split('/');
  if (segments[0].startsWith('@')) return `${segments[0]}/${segments[1]}`;
  return segments[0];
}

function findAppGroup(sourcePath) {
  const index = sourcePath.lastIndexOf(APP_SOURCE_SEGMENT);
  if (index < 0) return null;
  const segments = sourcePath.slice(index + APP_SOURCE_SEGMENT.length).split('/');
  const depth = APP_GROUP_DEPTH_BY_ROOT.get(segments[0]) ?? 1;
  return `app:${segments.slice(0, Math.min(depth, segments.length - 1)).join('/') || segments[0]}`;
}

function findLibraryGroup(sourcePath) {
  const index = sourcePath.lastIndexOf(LIBRARY_SEGMENT);
  if (index < 0) return null;
  return `lib:${sourcePath.slice(index + LIBRARY_SEGMENT.length).split('/')[0]}`;
}

/**
 * Assigns a frame to the code that owns it: a V8 pseudo-frame, Node.js core, an npm package, an application area
 * under the compiled `src`, or a workspace library. Package names are taken from the last `node_modules` segment so
 * pnpm's nested store layout resolves to the real package.
 */
export function classifyCallFrame(callFrame) {
  if (callFrame.functionName === IDLE_FRAME) return CATEGORY_IDLE;
  if (callFrame.functionName === GARBAGE_COLLECTOR_FRAME) return CATEGORY_GARBAGE_COLLECTOR;
  if (callFrame.functionName === PROGRAM_FRAME || callFrame.functionName === ROOT_FRAME) return CATEGORY_PROGRAM;
  if (callFrame.url === '') return CATEGORY_NATIVE;
  if (callFrame.url.startsWith('node:')) return CATEGORY_NODE_CORE;
  const sourcePath = toSourcePath(callFrame.url);
  const packageName = findPackageName(sourcePath);
  if (packageName !== null) return packageName;
  return findAppGroup(sourcePath) ?? findLibraryGroup(sourcePath) ?? CATEGORY_OTHER;
}

function toFrameLocation(callFrame) {
  if (callFrame.url === '') return '(native)';
  const sourcePath = toSourcePath(callFrame.url);
  const packageIndex = sourcePath.lastIndexOf(NODE_MODULES_SEGMENT);
  const appIndex = sourcePath.lastIndexOf(APP_SOURCE_SEGMENT);
  let location = sourcePath;
  if (packageIndex >= 0) location = sourcePath.slice(packageIndex + NODE_MODULES_SEGMENT.length);
  else if (appIndex >= 0) location = `src/${sourcePath.slice(appIndex + APP_SOURCE_SEGMENT.length)}`;
  return `${location}:${callFrame.lineNumber + 1}`;
}

function validateProfile({ profile, anchor }) {
  if (
    profile === null ||
    typeof profile !== 'object' ||
    !Array.isArray(profile.nodes) ||
    !Array.isArray(profile.samples) ||
    !Array.isArray(profile.timeDeltas) ||
    profile.samples.length !== profile.timeDeltas.length ||
    !Number.isFinite(profile.startTime) ||
    !Number.isFinite(profile.endTime) ||
    anchor === null ||
    typeof anchor !== 'object' ||
    !Number.isFinite(anchor.startedAtEpochMs) ||
    anchor.profileStartTimeUs !== profile.startTime
  )
    throw new Error(INVALID_PROFILE);
}

function createAccumulator() {
  return new Map();
}

function addDuration({ accumulator, key, durationUs }) {
  accumulator.set(key, (accumulator.get(key) ?? 0) + durationUs);
}

function toMilliseconds(durationUs) {
  return durationUs / MICROSECONDS_PER_MILLISECOND;
}

function toRankedEntries({ accumulator, activeUs, requestCount, limit }) {
  return [...accumulator.entries()]
    .sort((left, right) => right[1] - left[1])
    .slice(0, limit)
    .map(([name, durationUs]) => ({
      name,
      ms: toMilliseconds(durationUs),
      percentOfActive: activeUs > 0 ? (durationUs / activeUs) * PERCENT : null,
      msPerRequest: requestCount > 0 ? toMilliseconds(durationUs) / requestCount : null,
    }));
}

/**
 * Summarizes the CPU samples taken inside one measured window. Self time charges each sample to the frame that was
 * running; inclusive time charges it once to every category and function on the stack, which shows the cost of a
 * library or resolver including everything it called. Idle samples are excluded from the active time denominator.
 */
export function calculateCpuProfileSummary({
  profile,
  anchor,
  startedAtMs,
  finishedAtMs,
  requestCount,
  topCount = DEFAULT_TOP_FUNCTION_COUNT,
}) {
  validateProfile({ profile, anchor });
  const nodesById = new Map(profile.nodes.map((node) => [node.id, node]));
  const parentIdsById = new Map();
  for (const node of profile.nodes) {
    for (const childId of node.children ?? []) parentIdsById.set(childId, node.id);
  }
  const categoriesById = new Map(profile.nodes.map((node) => [node.id, classifyCallFrame(node.callFrame)]));
  const windowStartUs = (startedAtMs - anchor.startedAtEpochMs) * MICROSECONDS_PER_MILLISECOND + profile.startTime;
  const windowEndUs = (finishedAtMs - anchor.startedAtEpochMs) * MICROSECONDS_PER_MILLISECOND + profile.startTime;
  if (windowStartUs < profile.startTime || windowEndUs > profile.endTime) throw new Error(PROFILE_WINDOW_UNCOVERED);
  const selfByCategory = createAccumulator();
  const inclusiveByCategory = createAccumulator();
  const selfByFunction = createAccumulator();
  const inclusiveByAppFunction = createAccumulator();
  const categoryByFunction = new Map();
  let sampledUs = 0;
  let sampleCount = 0;
  let timestampUs = profile.startTime;
  for (let index = 0; index < profile.samples.length; index += 1) {
    timestampUs += profile.timeDeltas[index];
    if (timestampUs < windowStartUs || timestampUs >= windowEndUs) continue;
    // A sample stands for the time until the next sample; the last sample ends at the profile end.
    const nextTimestampUs = index + 1 < profile.samples.length ? timestampUs + profile.timeDeltas[index + 1] : profile.endTime;
    const durationUs = Math.max(0, Math.min(nextTimestampUs, windowEndUs) - timestampUs);
    const nodeId = profile.samples[index];
    const category = categoriesById.get(nodeId) ?? CATEGORY_OTHER;
    sampledUs += durationUs;
    sampleCount += 1;
    addDuration({ accumulator: selfByCategory, key: category, durationUs });
    const node = nodesById.get(nodeId);
    if (node === undefined) continue;
    const functionKey = `${node.callFrame.functionName || '(anonymous)'} ${toFrameLocation(node.callFrame)}`;
    addDuration({ accumulator: selfByFunction, key: functionKey, durationUs });
    categoryByFunction.set(functionKey, category);
    const stackCategories = new Set();
    const stackAppFunctions = new Set();
    for (let currentId = nodeId; currentId !== undefined; currentId = parentIdsById.get(currentId)) {
      const currentCategory = categoriesById.get(currentId);
      stackCategories.add(currentCategory);
      if (!currentCategory.startsWith('app:')) continue;
      const callFrame = nodesById.get(currentId).callFrame;
      stackAppFunctions.add(`${callFrame.functionName || '(anonymous)'} ${toFrameLocation(callFrame)}`);
    }
    for (const stackCategory of stackCategories) addDuration({ accumulator: inclusiveByCategory, key: stackCategory, durationUs });
    for (const appFunction of stackAppFunctions) addDuration({ accumulator: inclusiveByAppFunction, key: appFunction, durationUs });
  }
  const idleUs = selfByCategory.get(CATEGORY_IDLE) ?? 0;
  const activeUs = sampledUs - idleUs;
  const ranked = (accumulator, limit) => toRankedEntries({ accumulator, activeUs, requestCount, limit });
  const activeCategories = (accumulator) => {
    const filtered = new Map(accumulator);
    filtered.delete(CATEGORY_IDLE);
    filtered.delete(CATEGORY_PROGRAM);
    return filtered;
  };
  return {
    window: { startedAtMs, finishedAtMs, sampleCount, sampledMs: toMilliseconds(sampledUs) },
    samplingIntervalUs: anchor.samplingIntervalUs ?? null,
    requestCount,
    activeMs: toMilliseconds(activeUs),
    idleMs: toMilliseconds(idleUs),
    activeMsPerRequest: requestCount > 0 ? toMilliseconds(activeUs) / requestCount : null,
    selfByCategory: ranked(selfByCategory, Number.MAX_SAFE_INTEGER),
    inclusiveByCategory: ranked(activeCategories(inclusiveByCategory), Number.MAX_SAFE_INTEGER),
    topSelfFunctions: ranked(selfByFunction, topCount).map((entry) => ({ ...entry, category: categoryByFunction.get(entry.name) })),
    topInclusiveAppFunctions: ranked(inclusiveByAppFunction, topCount),
  };
}

function formatMilliseconds(value) {
  return value === null ? 'n/a' : value.toFixed(2);
}

function formatPercent(value) {
  return value === null ? 'n/a' : `${value.toFixed(1)}%`;
}

function toMarkdownRows(entries) {
  return entries.map(
    (entry) =>
      `| ${entry.name.replaceAll('|', '\\|')} | ${formatMilliseconds(entry.ms)} | ${formatPercent(entry.percentOfActive)} | ${formatMilliseconds(entry.msPerRequest)} |`,
  );
}

export function toCpuProfileMarkdown({ summary, title, processCpuMs }) {
  const header = ['| Name | ms | % of active | ms/request |', '| --- | ---: | ---: | ---: |'];
  return [
    `# CPU profile: ${title}`,
    '',
    `- Window: ${formatMilliseconds(summary.window.sampledMs)} ms sampled, ${summary.window.sampleCount} samples, interval ${summary.samplingIntervalUs ?? 'n/a'} µs`,
    `- Requests: ${summary.requestCount}`,
    `- Active main-thread CPU: ${formatMilliseconds(summary.activeMs)} ms (${formatMilliseconds(summary.activeMsPerRequest)} ms/request); idle ${formatMilliseconds(summary.idleMs)} ms`,
    `- Process CPU from the API probe (user+system, all threads): ${processCpuMs === null ? 'n/a' : `${formatMilliseconds(processCpuMs)} ms (${formatMilliseconds(summary.requestCount > 0 ? processCpuMs / summary.requestCount : null)} ms/request)`}`,
    '',
    '## Self time by category',
    '',
    ...header,
    ...toMarkdownRows(summary.selfByCategory),
    '',
    '## Inclusive time by category',
    '',
    ...header,
    ...toMarkdownRows(summary.inclusiveByCategory),
    '',
    '## Top functions by self time',
    '',
    ...header,
    ...toMarkdownRows(summary.topSelfFunctions),
    '',
    '## Top application functions by inclusive time',
    '',
    ...header,
    ...toMarkdownRows(summary.topInclusiveAppFunctions),
    '',
    '## Measurement boundaries',
    '',
    '- The V8 profiler samples only the JavaScript main thread. GC helper threads, libuv threadpool work and kernel time are outside the samples, so active time is lower than process CPU.',
    '- `program` is native time V8 cannot attribute to a JavaScript frame. `gc` is main-thread garbage collection.',
    '- Inclusive time counts a sample once per category or function on its stack, so inclusive rows overlap and do not add up to the active time.',
    '- Profiling adds overhead. Compare profiled runs only with other profiled runs at the same interval.',
    '',
  ].join('\n');
}
