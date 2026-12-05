import { setTimeout } from 'node:timers';
import { URL, URLSearchParams } from 'node:url';
import process from 'node:process';
const DATASOURCE_UIDS = ['tempo', 'prometheus', 'loki'];
const MAX_TRACE_CONCURRENCY = 4;
const MAX_INGESTION_WAIT_MS = 15000;
const RETRY_DELAY_MS = 250;
const MAX_LOGS = 1000;
const DEFAULT_MAX_TRACE_SAMPLES = 100;
const MAX_TRACE_SAMPLES = 1000;
const DEFAULT_TIMEOUT_MS = 15000;
const INVALID_CONFIGURATION = 'Invalid observability configuration';
const TRACE_ID_PATTERN = /^[a-f0-9]{32}$/;
const METRIC_NAME_PATTERN =
  '(nodejs_heap_size_used_bytes|nodejs_heap_size_total_bytes|nodejs_gc_duration_seconds.*|nodejs_eventloop_lag.*|nodejs_eventloop_delay_.*_seconds|nodejs_eventloop_utilization_ratio|v8js_gc_duration_seconds.*|v8js_memory_heap_.*)';

function validateGrafanaUrl(grafanaUrl) {
  const url = new URL(grafanaUrl);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.username !== '' ||
    url.password !== ''
  ) {
    throw new TypeError(INVALID_CONFIGURATION);
  }
  return url;
}

async function fetchGrafana({ baseUrl, path, timeoutMs }) {
  const url = new URL(path, baseUrl);
  const headers = { Accept: 'application/json' };
  const token = process.env.PERF_GRAFANA_TOKEN;
  if (token !== undefined && token !== '') headers.Authorization = `Bearer ${token}`;
  return globalThis.fetch(url, {
    method: 'GET',
    redirect: 'error',
    headers,
    signal: globalThis.AbortSignal.timeout(Math.max(1, Math.ceil(timeoutMs))),
  });
}

function getAttribute(attributes, key) {
  const attribute = (attributes ?? []).find((entry) => entry.key === key);
  return attribute?.value?.stringValue ?? attribute?.value?.string_value;
}

function calculateSpanDurationMs(span) {
  try {
    const start = BigInt(span.startTimeUnixNano ?? span.start_time_unix_nano);
    const end = BigInt(span.endTimeUnixNano ?? span.end_time_unix_nano);
    if (end < start) return null;
    const duration = Number(end - start) / 1000000;
    return Number.isFinite(duration) ? duration : null;
  } catch {
    return null;
  }
}

function parseTrace({ payload, traceId, serviceName }) {
  const resources = payload.resourceSpans ?? payload.resource_spans ?? payload.batches ?? [];
  const spans = [];
  for (const resource of resources) {
    if (getAttribute(resource.resource?.attributes, 'service.name') !== serviceName) continue;
    const scopes =
      resource.scopeSpans ?? resource.scope_spans ?? resource.instrumentationLibrarySpans ?? resource.instrumentation_library_spans ?? [];
    for (const scope of scopes) {
      const scopeName = scope.scope?.name ?? scope.instrumentationLibrary?.name ?? scope.instrumentation_library?.name ?? '';
      for (const span of scope.spans ?? []) spans.push({ span, scopeName });
    }
  }
  const graphqlDurations = [];
  const sqlDurations = [];
  let sqlCount = 0;
  for (const { span, scopeName } of spans) {
    const duration = calculateSpanDurationMs(span);
    const name = typeof span.name === 'string' ? span.name : '';
    if (/^(graphql\.execute|execute graphql|graphql execute)$/i.test(name) && duration !== null) graphqlDurations.push(duration);
    const database = getAttribute(span.attributes, 'db.system.name') ?? getAttribute(span.attributes, 'db.system');
    const isPostgres = database === 'postgresql' || database === 'postgres' || /(^|[/.@-])pg($|[/.@-])|instrumentation-pg/i.test(scopeName);
    const operation = getAttribute(span.attributes, 'db.operation.name') ?? getAttribute(span.attributes, 'db.operation');
    const isQuery =
      /^pg\.query(?::|$)/i.test(name) ||
      /^(select|insert|update|delete|merge|with|create|alter|drop|begin|commit|rollback|savepoint|release|show|set|explain)(?:\s|$)/i.test(
        name,
      ) ||
      (typeof operation === 'string' && operation.length > 0);
    if (!isPostgres || !isQuery || /^pg-pool\.connect/i.test(name)) continue;
    sqlCount += 1;
    if (duration !== null) sqlDurations.push(duration);
  }
  if (spans.length === 0) return { traceId, found: false, graphqlDurationMs: null, sqlCount: null, sqlDurationMs: null };
  return {
    traceId,
    found: true,
    graphqlDurationMs: graphqlDurations.length > 0 ? Math.max(...graphqlDurations) : null,
    sqlCount: sqlCount > 0 ? sqlCount : null,
    sqlDurationMs: sqlCount > 0 && sqlDurations.length === sqlCount ? sqlDurations.reduce((sum, duration) => sum + duration, 0) : null,
  };
}

async function collectTrace({ baseUrl, traceId, serviceName, deadline }) {
  let code = 'tempo_trace_missing';
  while (Date.now() < deadline) {
    try {
      const response = await fetchGrafana({
        baseUrl,
        path: `/api/datasources/proxy/uid/tempo/api/traces/${traceId}`,
        timeoutMs: deadline - Date.now(),
      });
      if (response.ok) {
        const payload = await response.json();
        const request = parseTrace({ payload, traceId, serviceName });
        return { request, code: request.found ? null : 'tempo_service_spans_missing' };
      }
      if (response.status !== 404) {
        code = 'tempo_request_failed';
        break;
      }
    } catch {
      code = 'tempo_request_failed';
      break;
    }
    const delay = Math.min(RETRY_DELAY_MS, deadline - Date.now());
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
  }
  return { request: { traceId, found: false, graphqlDurationMs: null, sqlCount: null, sqlDurationMs: null }, code };
}

function toQueryString(value) {
  return JSON.stringify(value);
}

async function collectMetrics({ baseUrl, serviceName, serviceInstanceId, startedAtMs, finishedAtMs, timeoutMs }) {
  const selector = `__name__=~${toQueryString(METRIC_NAME_PATTERN)}`;
  const serviceSelectors = [`job=${toQueryString(serviceName)}`, `service_name=${toQueryString(serviceName)}`];
  const instanceSelectors =
    serviceInstanceId === undefined
      ? ['']
      : [`instance=${toQueryString(serviceInstanceId)}`, `service_instance_id=${toQueryString(serviceInstanceId)}`];
  const query = serviceSelectors
    .flatMap((serviceSelector) =>
      instanceSelectors.map((instanceSelector) => `{${[selector, serviceSelector, instanceSelector].filter(Boolean).join(',')}}`),
    )
    .join(' or ');
  const params = new URLSearchParams({ query, start: String(startedAtMs / 1000), end: String(finishedAtMs / 1000), step: '1' });
  try {
    const response = await fetchGrafana({ baseUrl, path: `/api/datasources/proxy/uid/prometheus/api/v1/query_range?${params}`, timeoutMs });
    if (!response.ok) return { status: 'unavailable', series: [], code: 'prometheus_request_failed' };
    const payload = await response.json();
    if (payload.status !== 'success' || !Array.isArray(payload.data?.result))
      return { status: 'unavailable', series: [], code: 'prometheus_response_invalid' };
    const series = payload.data.result.map((entry) => ({
      name: entry.metric?.__name__ ?? '',
      labels: Object.fromEntries(
        [
          'job',
          'service_name',
          'instance',
          'service_instance_id',
          'heap_space',
          'heap_space_name',
          'space',
          'gc',
          'gc_type',
          'kind',
          'type',
        ]
          .filter((key) => typeof entry.metric?.[key] === 'string')
          .map((key) => [key, entry.metric[key]]),
      ),
      values: (entry.values ?? [])
        .filter(
          (value) => Array.isArray(value) && value.length === 2 && Number.isFinite(Number(value[0])) && Number.isFinite(Number(value[1])),
        )
        .map((value) => [Number(value[0]), Number(value[1])]),
    }));
    return { status: series.length > 0 ? 'available' : 'empty', series, code: null };
  } catch {
    return { status: 'unavailable', series: [], code: 'prometheus_request_failed' };
  }
}

async function collectLogs({ baseUrl, serviceName, traceIds, startedAtMs, finishedAtMs, timeoutMs }) {
  if (traceIds.length === 0) return { status: 'not_requested', count: null, traceIds: [], truncated: false, timestamps: [], code: null };
  const query = `{service_name=${toQueryString(serviceName)}} | trace_id=~${toQueryString(traceIds.join('|'))}`;
  const params = new URLSearchParams({
    query,
    start: String(BigInt(Math.trunc(startedAtMs)) * 1000000n),
    end: String((BigInt(Math.trunc(finishedAtMs)) + 1n) * 1000000n - 1n),
    limit: String(MAX_LOGS),
  });
  try {
    const response = await fetchGrafana({ baseUrl, path: `/api/datasources/proxy/uid/loki/loki/api/v1/query_range?${params}`, timeoutMs });
    if (!response.ok)
      return { status: 'unavailable', count: null, traceIds: [], truncated: false, timestamps: [], code: 'loki_request_failed' };
    const payload = await response.json();
    if (payload.status !== 'success' || !Array.isArray(payload.data?.result))
      return { status: 'unavailable', count: null, traceIds: [], truncated: false, timestamps: [], code: 'loki_response_invalid' };
    const timestamps = [];
    const matchedTraceIds = new Set();
    let unmatchedCount = 0;
    for (const stream of payload.data.result) {
      for (const [timestamp, , metadata] of stream.values ?? []) {
        const traceId = metadata?.trace_id ?? stream.stream?.trace_id;
        if (typeof traceId !== 'string' || !traceIds.includes(traceId)) {
          unmatchedCount += 1;
          continue;
        }
        timestamps.push(String(timestamp));
        matchedTraceIds.add(traceId);
      }
    }
    return {
      status: unmatchedCount > 0 ? 'partial' : timestamps.length > 0 ? 'available' : 'empty',
      count: timestamps.length,
      traceIds: [...matchedTraceIds],
      truncated: timestamps.length + unmatchedCount >= MAX_LOGS,
      timestamps,
      code: null,
    };
  } catch {
    return { status: 'unavailable', count: null, traceIds: [], truncated: false, timestamps: [], code: 'loki_request_failed' };
  }
}

export async function verifyObservability({ grafanaUrl }) {
  const baseUrl = validateGrafanaUrl(grafanaUrl);
  const paths = ['/api/health', '/api/datasources'];
  const responses = await Promise.all(
    paths.map(async (path) => {
      try {
        const response = await fetchGrafana({ baseUrl, path, timeoutMs: DEFAULT_TIMEOUT_MS });
        if (!response.ok) return null;
        return await response.json();
      } catch {
        return null;
      }
    }),
  );
  const [health, datasources] = responses;
  return {
    available: health !== null && Array.isArray(datasources),
    version: typeof health?.version === 'string' ? health.version : null,
    datasourceUids: Array.isArray(datasources) ? DATASOURCE_UIDS.filter((uid) => datasources.some((source) => source.uid === uid)) : [],
  };
}

export async function collectTelemetry({
  grafanaUrl,
  serviceName,
  serviceInstanceId,
  startedAtMs,
  finishedAtMs,
  traceIds,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxTraceSamples = DEFAULT_MAX_TRACE_SAMPLES,
}) {
  const baseUrl = validateGrafanaUrl(grafanaUrl);
  if (
    typeof serviceName !== 'string' ||
    serviceName.length === 0 ||
    (serviceInstanceId !== undefined && (typeof serviceInstanceId !== 'string' || serviceInstanceId.length === 0)) ||
    !Number.isFinite(startedAtMs) ||
    !Number.isFinite(finishedAtMs) ||
    startedAtMs < 0 ||
    finishedAtMs < startedAtMs ||
    !Number.isFinite(timeoutMs) ||
    timeoutMs <= 0 ||
    !Number.isInteger(maxTraceSamples) ||
    maxTraceSamples < 1 ||
    maxTraceSamples > MAX_TRACE_SAMPLES ||
    !Array.isArray(traceIds) ||
    traceIds.some((traceId) => typeof traceId !== 'string' || !TRACE_ID_PATTERN.test(traceId))
  )
    throw new TypeError(INVALID_CONFIGURATION);
  const allTraceIds = [...new Set(traceIds)];
  const totalRequests = allTraceIds.length;
  const requested = Math.min(totalRequests, maxTraceSamples);
  const selectedTraceIds =
    requested === totalRequests
      ? allTraceIds
      : requested === 1
        ? [allTraceIds[Math.floor((totalRequests - 1) / 2)]]
        : Array.from({ length: requested }, (_, index) => allTraceIds[Math.round((index * (totalRequests - 1)) / (requested - 1))]);
  const sampling = requested === totalRequests ? 'all' : 'systematic';
  const deadline = Date.now() + Math.min(timeoutMs, MAX_INGESTION_WAIT_MS);
  const requests = new Array(requested);
  const traceErrors = [];
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(MAX_TRACE_CONCURRENCY, requested) }, async () => {
    while (nextIndex < requested) {
      const index = nextIndex;
      nextIndex += 1;
      const result = await collectTrace({ baseUrl, traceId: selectedTraceIds[index], serviceName, deadline });
      requests[index] = result.request;
      if (result.code !== null) traceErrors.push(result.code);
    }
  });
  const [metrics, logs] = await Promise.all([
    collectMetrics({ baseUrl, serviceName, serviceInstanceId, startedAtMs, finishedAtMs, timeoutMs }),
    collectLogs({ baseUrl, serviceName, traceIds: selectedTraceIds, startedAtMs, finishedAtMs, timeoutMs }),
    Promise.all(workers),
  ]);
  const found = requests.filter((request) => request.found).length;
  const errors = [...new Set([...traceErrors, metrics.code, logs.code].filter((code) => code !== null))];
  const isUnavailable = found === 0 && metrics.status === 'unavailable' && logs.status === 'unavailable';
  const isComplete =
    totalRequests > 0 &&
    requested === totalRequests &&
    found === requested &&
    metrics.status === 'available' &&
    logs.status === 'available';
  return {
    status: isUnavailable ? 'unavailable' : isComplete ? 'complete' : 'partial',
    traces: {
      totalRequests,
      requested,
      sampling,
      selectedTraceIds,
      found,
      coverage: requested === 0 ? null : found / requested,
      coverageScope: 'selected',
      populationCoverage: null,
      requests,
    },
    metrics: { status: metrics.status, series: metrics.series },
    logs: { status: logs.status, count: logs.count, traceIds: logs.traceIds, truncated: logs.truncated, timestamps: logs.timestamps },
    errors,
  };
}
