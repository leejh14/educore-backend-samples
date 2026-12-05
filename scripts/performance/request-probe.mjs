const MAX_PENDING_REQUESTS = 10000;
const SERVER_SPAN_KIND = 1;
const INVALID_PROBE = 'Request probe requires an onRequest callback';
const NANOSECONDS_PER_SECOND = 1_000_000_000;
const NANOSECONDS_PER_MILLISECOND = 1_000_000;

function checkPostgresQuery(span) {
  const scope = span.instrumentationScope?.name ?? span.instrumentationLibrary?.name ?? '';
  if (scope !== '@opentelemetry/instrumentation-pg') return false;
  const name = typeof span.name === 'string' ? span.name : '';
  if (/^pg-pool\.connect/i.test(name)) return false;
  const attributes = span.attributes ?? {};
  return (
    /^pg\.query(?::|$)/i.test(name) ||
    ['db.operation.name', 'db.operation', 'db.query.text', 'db.statement'].some(
      (key) => typeof attributes[key] === 'string' && attributes[key].length > 0,
    )
  );
}

function calculateDurationMs(span) {
  const duration = span.duration;
  if (
    !Array.isArray(duration) ||
    duration.length !== 2 ||
    !Number.isSafeInteger(duration[0]) ||
    !Number.isSafeInteger(duration[1]) ||
    duration[0] < 0 ||
    duration[1] < 0 ||
    duration[1] >= NANOSECONDS_PER_SECOND
  )
    return null;
  const milliseconds = duration[0] * 1000 + duration[1] / NANOSECONDS_PER_MILLISECOND;
  return Number.isFinite(milliseconds) ? milliseconds : null;
}

export function createRequestProbe({ onRequest }) {
  if (typeof onRequest !== 'function') throw new TypeError(INVALID_PROBE);
  const requestsByTraceId = new Map();
  let isShutdown = false;
  return {
    onStart(span) {
      if (isShutdown) return;
      const { traceId, spanId } = span.spanContext();
      if (span.kind === SERVER_SPAN_KIND && !requestsByTraceId.has(traceId)) {
        if (requestsByTraceId.size >= MAX_PENDING_REQUESTS) return;
        requestsByTraceId.set(traceId, {
          rootSpanId: spanId,
          activeSqlSpanIds: new Set(),
          finishedSqlSpanIds: new Set(),
          sqlCount: 0,
          sqlDurationMs: 0,
          isComplete: true,
        });
        return;
      }
      const request = requestsByTraceId.get(traceId);
      if (request === undefined || !checkPostgresQuery(span)) return;
      if (!request.finishedSqlSpanIds.has(spanId)) request.activeSqlSpanIds.add(spanId);
    },
    onEnd(span) {
      if (isShutdown) return;
      const { traceId, spanId } = span.spanContext();
      const request = requestsByTraceId.get(traceId);
      if (request === undefined) return;
      if (spanId === request.rootSpanId) {
        requestsByTraceId.delete(traceId);
        onRequest({
          traceId,
          atMs: Date.now(),
          sqlCount: request.sqlCount,
          sqlDurationMs: request.sqlDurationMs,
          complete: request.isComplete && request.activeSqlSpanIds.size === 0,
        });
        return;
      }
      if (request.finishedSqlSpanIds.has(spanId)) return;
      if (!request.activeSqlSpanIds.delete(spanId)) {
        if (checkPostgresQuery(span)) request.isComplete = false;
        return;
      }
      request.finishedSqlSpanIds.add(spanId);
      const duration = calculateDurationMs(span);
      if (duration === null) {
        request.isComplete = false;
        return;
      }
      request.sqlCount += 1;
      request.sqlDurationMs += duration;
    },
    async forceFlush() {},
    async shutdown() {
      isShutdown = true;
      requestsByTraceId.clear();
    },
  };
}
