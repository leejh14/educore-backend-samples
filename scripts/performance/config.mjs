import { URL } from 'node:url';
import process from 'node:process';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdirSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { validateVerification } from './verification.mjs';

export const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const BUILD_ROOT = resolve(PROJECT_ROOT, 'build/performance');
export const REPORT_ROOT = resolve(PROJECT_ROOT, 'reports/performance');
export const INSTRUMENTATIONS = 'http,pg,graphql,nestjs-core,dataloader,winston,runtime-node';
const RUNNER_CPU_AFFINITY_READ_ERROR = 'Could not read the performance runner CPU affinity from /proc/self/status.';
const PROCESS_CPU_AFFINITY_READ_ERROR = 'Could not read the performance process CPU affinity from /proc/self/status.';
const PROCESS_PARALLELISM_READ_ERROR = 'Could not read the performance process available parallelism.';
const CGROUP_V2_ROOT = '/sys/fs/cgroup';
const TENANT_HEADER_NAME = 'x-tenant-id';

function findLinuxCpusAllowedList() {
  const status = readFileSync('/proc/self/status', 'utf8');
  return /^Cpus_allowed_list:\s*([^\s]+)$/mu.exec(status)?.[1] ?? null;
}

export function getRunnerCpuConstraints() {
  const runnerProcessAvailableParallelism = os.availableParallelism();
  if (!Number.isSafeInteger(runnerProcessAvailableParallelism) || runnerProcessAvailableParallelism < 1)
    throw new Error('Could not read the performance runner available parallelism.');

  let runnerProcessLinuxCpusAllowedList = null;
  if (process.platform === 'linux') {
    runnerProcessLinuxCpusAllowedList = findLinuxCpusAllowedList();
    if (runnerProcessLinuxCpusAllowedList === null) throw new Error(RUNNER_CPU_AFFINITY_READ_ERROR);
  }

  return { runnerProcessAvailableParallelism, runnerProcessLinuxCpusAllowedList };
}

function findCgroupLimit({ cgroupDirectory, fileName }) {
  const path = resolve(cgroupDirectory, fileName);
  if (!existsSync(path)) return null;
  return readFileSync(path, 'utf8').trim();
}

/**
 * Returns the CPU and memory limits that constrain the current process. A Kubernetes CPU limit is a
 * cgroup quota rather than an affinity mask, so both values are recorded.
 */
export function getProcessResourceConstraints() {
  const availableParallelism = os.availableParallelism();
  if (!Number.isSafeInteger(availableParallelism) || availableParallelism < 1) throw new Error(PROCESS_PARALLELISM_READ_ERROR);
  const visibleCpuCount = os.cpus().length;
  if (process.platform !== 'linux')
    return { availableParallelism, visibleCpuCount, linuxCpusAllowedList: null, linuxCgroupCpuMax: null, linuxCgroupMemoryMax: null };

  const linuxCpusAllowedList = findLinuxCpusAllowedList();
  if (linuxCpusAllowedList === null) throw new Error(PROCESS_CPU_AFFINITY_READ_ERROR);
  const cgroupPath = /^0::(\/.*)$/mu.exec(readFileSync('/proc/self/cgroup', 'utf8'))?.[1];
  // cgroup v1 hosts expose limits in per-controller hierarchies, which this harness does not interpret.
  if (cgroupPath === undefined)
    return { availableParallelism, visibleCpuCount, linuxCpusAllowedList, linuxCgroupCpuMax: null, linuxCgroupMemoryMax: null };
  const cgroupDirectory = resolve(CGROUP_V2_ROOT, `.${cgroupPath}`);
  return {
    availableParallelism,
    visibleCpuCount,
    linuxCpusAllowedList,
    linuxCgroupCpuMax: findCgroupLimit({ cgroupDirectory, fileName: 'cpu.max' }),
    linuxCgroupMemoryMax: findCgroupLimit({ cgroupDirectory, fileName: 'memory.max' }),
  };
}

/**
 * Returns the runtime fields that identify the process executing the measured code. The managed API records its own
 * values because a split API container may run a different Node.js build or logging configuration than the runner.
 */
export function getRuntimeIdentity() {
  return {
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    cpuModel: os.cpus()[0]?.model ?? 'unknown',
    cpuCount: os.cpus().length,
    logLevel: process.env.LOG_LEVEL ?? 'debug',
  };
}

/** Reads the tenant header with HTTP case-insensitive semantics, matching how the GraphQL adapter sends it. */
export function findTenantHeader(headers) {
  if (headers === undefined || headers === null) return undefined;
  return new globalThis.Headers(headers).get(TENANT_HEADER_NAME) ?? undefined;
}

/** A synchronous overrun can finish before the deadline timer runs, so completion also compares measured time. */
export function checkDeadlineExceeded({ elapsedMs, timeoutMs }) {
  return elapsedMs >= timeoutMs;
}

export function createFingerprint(value) {
  function normalize(current) {
    if (Array.isArray(current)) return current.map(normalize);
    if (current !== null && typeof current === 'object') {
      return Object.fromEntries(
        Object.keys(current)
          .sort()
          .map((key) => [key, normalize(current[key])]),
      );
    }
    return current;
  }
  return createHash('sha256')
    .update(JSON.stringify(normalize(value)))
    .digest('hex');
}

export function validateLocalUrl(value) {
  const url = new URL(value);
  if (
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password
  ) {
    throw new Error('Only loopback HTTP endpoints without URL credentials are supported.');
  }
  return url;
}

export function loadLocalEnvironment(path) {
  const envPath = resolve(PROJECT_ROOT, path);
  const values = dotenv.parse(readFileSync(envPath));
  Object.assign(process.env, values);
  if (!['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST)) throw new Error('DB_HOST must be a loopback host.');
  if (process.env.REDIS_HOST && !['localhost', '127.0.0.1', '::1'].includes(process.env.REDIS_HOST))
    throw new Error('REDIS_HOST must be a loopback host.');
  if (process.env.NODE_ENV === 'production') throw new Error('Production environments are not supported.');
  process.env.TZ = 'UTC';
  return envPath;
}

export function configureTelemetry({ serviceName, runId, version, traceSampleRatio = 1 }) {
  if (!Number.isFinite(traceSampleRatio) || traceSampleRatio < 0 || traceSampleRatio > 1) throw new Error('Invalid traceSampleRatio.');
  const endpoint = process.env.PERF_OTLP_ENDPOINT ?? 'http://127.0.0.1:4317';
  validateLocalUrl(endpoint);
  Object.assign(process.env, {
    OTEL_SDK_DISABLED: 'false',
    OTEL_SERVICE_NAME: serviceName,
    OTEL_SERVICE_VERSION: version,
    OTEL_EXPORTER_OTLP_ENDPOINT: endpoint,
    OTEL_NODE_ENABLED_INSTRUMENTATIONS: INSTRUMENTATIONS,
    OTEL_NODE_DISABLED_INSTRUMENTATIONS: '',
    OTEL_TRACES_SAMPLER: traceSampleRatio === 1 ? 'always_on' : 'parentbased_traceidratio',
    OTEL_TRACES_SAMPLER_ARG: String(traceSampleRatio),
    OTEL_METRIC_EXPORT_INTERVAL: '1000',
    OTEL_BSP_SCHEDULE_DELAY: '200',
    OTEL_BLRP_SCHEDULE_DELAY: '200',
    OTEL_RESOURCE_ATTRIBUTES: `deployment.environment.name=local-perf,service.instance.id=${runId}`,
  });
}

/**
 * Git pathspecs hashed into the build source identity. The backend build compiles `src/**` and follows imports to
 * the root ORM configuration and the scripts it loads, so those files are listed even though they live outside `src`.
 */
export const SOURCE_IDENTITY_PATHS = Object.freeze([
  'src',
  'mikro-orm.config.ts',
  'scripts/migration-branch-guard.ts',
  'scripts/unqualified-ts-migration-generator.ts',
  'package.json',
  'pnpm-lock.yaml',
  '.config/typescript',
  'tsconfig.json',
  '../libs',
  '../pnpm-workspace.yaml',
]);

export function getSourceIdentity() {
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: PROJECT_ROOT, encoding: 'utf8' }).trim();
  const paths = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', ...SOURCE_IDENTITY_PATHS], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
  })
    .split('\0')
    .filter(Boolean);
  const digest = createHash('sha256');
  for (const path of [...new Set(paths)].sort()) {
    digest.update(`${path}\0`);
    digest.update(existsSync(resolve(PROJECT_ROOT, path)) ? readFileSync(resolve(PROJECT_ROOT, path)) : '<deleted>');
    digest.update('\0');
  }
  return { revision, fingerprint: digest.digest('hex') };
}

export function getHarnessFingerprint() {
  const directory = resolve(PROJECT_ROOT, 'scripts/performance');
  return createFingerprint(
    readdirSync(directory)
      .filter((path) => path.endsWith('.mjs'))
      .sort()
      .map((path) => ({ path, source: readFileSync(resolve(directory, path), 'utf8') })),
  );
}

export function validateBuild() {
  const manifestPath = resolve(BUILD_ROOT, 'manifest.json');
  if (!existsSync(manifestPath)) throw new Error('Run the harness build command first.');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (manifest.fingerprint !== getSourceIdentity().fingerprint)
    throw new Error('Source or dependencies changed. Rebuild the performance target.');
  return manifest;
}

export function writePrivateJson(path, value) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
}

export function resolveEnvironmentReferences(value) {
  if (typeof value === 'string') {
    const match = /^\$\{([A-Z][A-Z0-9_]*)\}$/.exec(value);
    if (!match) return value;
    const resolved = process.env[match[1]];
    if (resolved === undefined || resolved.length === 0) throw new Error(`Missing environment variable: ${match[1]}`);
    return resolved;
  }
  if (Array.isArray(value)) return value.map(resolveEnvironmentReferences);
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, resolveEnvironmentReferences(entry)]));
  return value;
}

export function validateScenario(raw) {
  const scenario = resolveEnvironmentReferences(raw);
  if (!['graphql', 'usecase'].includes(scenario.mode)) throw new Error('mode must be graphql or usecase.');
  if (typeof scenario.name !== 'string' || !/^[a-z0-9-]+$/.test(scenario.name)) throw new Error('Scenario name must be kebab-case.');
  const traceSampleRatio = scenario.traceSampleRatio ?? 1;
  if (!Number.isFinite(traceSampleRatio) || traceSampleRatio < 0 || traceSampleRatio > 1) throw new Error('Invalid traceSampleRatio.');
  if (scenario.mode === 'graphql' && traceSampleRatio !== 1) throw new Error('GraphQL request SQL probing requires complete tracing.');
  const workload = { warmup: 5, iterations: 30, concurrency: 1, timeoutMs: 30000, ...scenario.workload };
  if (
    workload.blockSize !== undefined &&
    (!Number.isInteger(workload.blockSize) || workload.blockSize < 0 || workload.blockSize > workload.iterations)
  )
    throw new Error('Invalid workload.blockSize.');
  if (workload.blockSize > 0 && (scenario.mode !== 'usecase' || workload.concurrency !== 1))
    throw new Error('Interleaved blocks require a serial UseCase scenario.');
  for (const [key, limit] of Object.entries({ warmup: 10000, iterations: 10000, concurrency: 32, timeoutMs: 120000 })) {
    if (!Number.isInteger(workload[key]) || workload[key] < (key === 'warmup' ? 0 : 1) || workload[key] > limit)
      throw new Error(`Invalid workload.${key}`);
  }
  const memoryMode = scenario.memoryMode ?? (scenario.mode === 'usecase' ? 'natural' : 'process');
  if (!['natural', 'forced-gc', 'process'].includes(memoryMode)) throw new Error('Invalid memoryMode.');
  if (scenario.mode === 'graphql' && memoryMode !== 'process')
    throw new Error('HTTP requests cannot attribute process heap to individual requests.');
  if (workload.concurrency > 1 && memoryMode !== 'process') throw new Error('Concurrent runs require process memory mode.');
  if (scenario.verification !== undefined) validateVerification(scenario.verification, { mode: scenario.mode, memoryMode });
  if (scenario.diagnostics !== undefined) {
    const diagnostics = scenario.diagnostics;
    if (
      diagnostics === null ||
      typeof diagnostics !== 'object' ||
      Array.isArray(diagnostics) ||
      Object.keys(diagnostics).some((key) => !['sql', 'maxQueries', 'timeoutMs'].includes(key)) ||
      typeof diagnostics.sql !== 'boolean'
    )
      throw new Error('Invalid diagnostics configuration.');
    if (diagnostics.sql && scenario.mode !== 'usecase') throw new Error('SQL plans require a UseCase scenario.');
    for (const [key, maximum] of [
      ['maxQueries', 100],
      ['timeoutMs', 30000],
    ]) {
      if (diagnostics[key] !== undefined && (!Number.isInteger(diagnostics[key]) || diagnostics[key] < 1 || diagnostics[key] > maximum))
        throw new Error(`Invalid diagnostics.${key}`);
    }
  }
  if (scenario.mode === 'usecase') {
    if (
      typeof scenario.module !== 'string' ||
      !scenario.module.startsWith('domains/') ||
      !scenario.module.includes('/application/use-cases/queries/') ||
      !scenario.module.endsWith('.js') ||
      scenario.module.includes('..')
    )
      throw new Error('Only compiled Query UseCase paths are accepted.');
    if (typeof scenario.export !== 'string' || !scenario.export.endsWith('UseCase')) throw new Error('A Query UseCase export is required.');
  } else {
    validateLocalUrl(scenario.endpoint ?? 'http://127.0.0.1:3334/graphql');
    if (typeof scenario.query !== 'string') throw new Error('A GraphQL query is required.');
  }
  return { ...scenario, workload, memoryMode, traceSampleRatio };
}
