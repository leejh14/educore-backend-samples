import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { BUILD_ROOT, validateLocalUrl } from './config.mjs';
import { executeValidationWork } from './validation-control.mjs';

export async function createGraphqlAdapter(scenario) {
  const { parse, getOperationAST } = await import('graphql');
  const document = parse(scenario.query);
  const operation = getOperationAST(document, scenario.operationName);
  if (!operation || operation.operation !== 'query')
    throw new Error('Exactly one selected GraphQL query is required; mutations are not supported.');
  const endpoint = validateLocalUrl(scenario.endpoint ?? 'http://127.0.0.1:3334/graphql');
  const payload = JSON.stringify({ query: scenario.query, operationName: scenario.operationName, variables: scenario.variables ?? {} });
  return {
    async execute() {
      const traceId = randomBytes(16).toString('hex');
      const headers = new globalThis.Headers(scenario.headers ?? {});
      headers.set('content-type', 'application/json');
      headers.set('traceparent', `00-${traceId}-${randomBytes(8).toString('hex')}-01`);
      const response = await globalThis.fetch(endpoint, {
        method: 'POST',
        redirect: 'error',
        headers,
        body: payload,
        signal: globalThis.AbortSignal.timeout(scenario.workload.timeoutMs),
      });
      const result = await response.json();
      if (
        !response.ok ||
        (Array.isArray(result.errors) && result.errors.length > 0) ||
        !Object.hasOwn(result, 'data') ||
        result.data === null
      ) {
        const error = new Error('GRAPHQL_REQUEST_FAILED');
        error.traceId = traceId;
        throw error;
      }
      return { result: result.data, traceId };
    },
    async close() {},
  };
}

export async function createUseCaseAdapter(scenario) {
  await import('reflect-metadata');
  const [{ Test }, core, { MikroORM: PostgreSqlMikroORM }, { ReflectMetadataProvider }] = await Promise.all([
    import('@nestjs/testing'),
    import('@mikro-orm/core'),
    import('@mikro-orm/postgresql'),
    import('@mikro-orm/decorators/legacy'),
  ]);
  const fromBuild = (path) => import(pathToFileURL(resolve(BUILD_ROOT, 'src', path)).href);
  const { ALL_ORM_ENTITIES } = await fromBuild('shared/infrastructure/persistence/all-orm-entities.js');
  const orm = await PostgreSqlMikroORM.init({
    entities: ALL_ORM_ENTITIES,
    metadataProvider: ReflectMetadataProvider,
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    dbName: process.env.DB_NAME,
    schema: process.env.DB_SCHEMA,
    driverOptions: { options: '-c default_transaction_read_only=on -c timezone=UTC -c statement_timeout=30000' },
    pool: { min: 1, max: Math.min(scenario.workload.concurrency, 8) },
    debug: false,
  });
  let application;
  try {
    const { PublicApiModule } = await fromBuild('runtimes/public-api/public-api.module.js');
    const { GracefulShutdownService } = await import('@tygra/nestjs-graceful-shutdown/build/main/lib/graceful-shutdown.service.js');
    // compile resolves the real provider graph without starting application lifecycle workers or HTTP listeners.
    application = await Test.createTestingModule({ imports: [PublicApiModule] })
      .overrideProvider(core.MikroORM)
      .useValue(orm)
      .overrideProvider(GracefulShutdownService)
      .useValue({})
      .compile();
    const { winstonLogger } = await fromBuild('shared/logger/winston.config.js');
    const exports = await fromBuild(scenario.module);
    const useCase = application.get(exports[scenario.export], { strict: false });
    const { trace, TraceFlags } = await import('@opentelemetry/api');
    const tracer = trace.getTracer('sample-performance-harness');
    const connection = orm.em.getConnection();
    const execute = connection.execute.bind(connection);
    const { AsyncLocalStorage } = await import('node:async_hooks');
    const measurements = new AsyncLocalStorage();
    const diagnosticCaptures = new AsyncLocalStorage();
    connection.execute = async (...args) => {
      const measurement = measurements.getStore();
      const capture = diagnosticCaptures.getStore();
      if (capture) {
        capture.total += 1;
        if (capture.queries.length < capture.limit) capture.queries.push({ sql: args[0], parameters: args[1] ?? [] });
      }
      const startedAt = performance.now();
      try {
        return await execute(...args);
      } finally {
        if (measurement) {
          measurement.sqlCount += 1;
          measurement.sqlDurationMs += performance.now() - startedAt;
          measurement.sqlMaxParameters = Math.max(measurement.sqlMaxParameters, Array.isArray(args[1]) ? args[1].length : 0);
        }
      }
    };
    return {
      async execute() {
        const sql = { sqlCount: 0, sqlDurationMs: 0, sqlMaxParameters: 0 };
        return measurements.run(sql, () =>
          core.RequestContext.create(orm.em, async () => {
            if (scenario.tenantId) core.RequestContext.getEntityManager().setFilterParams('tenant', { tenantId: scenario.tenantId });
            return tracer.startActiveSpan(`usecase.${scenario.export}`, async (span) => {
              const startedAt = performance.now();
              try {
                if (scenario.validationDelayMs > 0) await delay(scenario.validationDelayMs);
                const result = await useCase.execute(scenario.input ?? {});
                const baseElapsedMs = performance.now() - startedAt;
                const controlElapsedMs = executeValidationWork({ baseElapsedMs, percent: scenario.validationWorkPercent ?? 0 });
                const elapsedMs = performance.now() - startedAt;
                winstonLogger.log('Performance harness query completed', 'PerformanceHarness');
                return {
                  result,
                  elapsedMs,
                  startedAtMs: performance.timeOrigin + startedAt,
                  baseElapsedMs,
                  controlElapsedMs,
                  traceId: span.spanContext().traceId,
                  traceSampled: (span.spanContext().traceFlags & TraceFlags.SAMPLED) === TraceFlags.SAMPLED,
                  ...sql,
                };
              } catch (error) {
                span.setStatus({ code: 2, message: 'QUERY_FAILED' });
                error.traceId = span.spanContext().traceId;
                error.traceSampled = (span.spanContext().traceFlags & TraceFlags.SAMPLED) === TraceFlags.SAMPLED;
                throw error;
              } finally {
                span.end();
              }
            });
          }),
        );
      },
      async diagnose() {
        const maxQueries = scenario.diagnostics.maxQueries ?? 20;
        const timeoutMs = scenario.diagnostics.timeoutMs ?? 5000;
        const capture = { queries: [], total: 0, limit: maxQueries };
        await diagnosticCaptures.run(capture, () =>
          core.RequestContext.create(orm.em, async () => {
            if (scenario.tenantId) core.RequestContext.getEntityManager().setFilterParams('tenant', { tenantId: scenario.tenantId });
            await useCase.execute(scenario.input ?? {});
          }),
        );
        const diagnosticOrm = await PostgreSqlMikroORM.init({
          entities: ALL_ORM_ENTITIES,
          metadataProvider: ReflectMetadataProvider,
          host: process.env.DB_HOST,
          port: Number(process.env.DB_PORT),
          user: process.env.DB_USERNAME,
          password: process.env.DB_PASSWORD,
          dbName: process.env.DB_NAME,
          schema: process.env.DB_SCHEMA,
          driverOptions: { options: '-c default_transaction_read_only=on -c timezone=UTC' },
          pool: { min: 1, max: 1 },
          debug: false,
        });
        try {
          const { collectSqlDiagnostics } = await import('./sql-diagnostics.mjs');
          const diagnostic = await collectSqlDiagnostics({
            queries: capture.queries,
            maxQueries,
            timeoutMs,
            execute: async (sql, parameters) =>
              diagnosticOrm.em.fork().transactional(async (em) => {
                await em.execute('SET TRANSACTION READ ONLY');
                await em.execute(`SET LOCAL statement_timeout = ${timeoutMs}`);
                return em.execute(sql, parameters);
              }),
          });
          diagnostic.capturedCount = capture.total;
          diagnostic.limited = capture.total > maxQueries;
          if (diagnostic.limited && diagnostic.status === 'complete') diagnostic.status = 'partial';
          return diagnostic;
        } finally {
          capture.queries.length = 0;
          await diagnosticOrm.close();
        }
      },
      async close() {
        await application.close();
        await orm.close();
      },
    };
  } catch (error) {
    if (application) await application.close();
    await orm.close();
    throw error;
  }
}

function toCanonicalEntry(entry) {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return entry;
  return Object.fromEntries(Object.entries(entry).sort(([left], [right]) => (left < right ? -1 : Number(left > right))));
}

/**
 * Hashes a result for the stable-result check. Scenarios whose server completes object fields in a varying order can
 * ignore key order; the default keeps the original serialization so signatures of saved results stay comparable.
 */
export function createResultHash(value, { shouldIgnoreKeyOrder = false } = {}) {
  return createHash('sha256')
    .update(
      JSON.stringify(value, (_key, entry) => {
        if (entry instanceof Map) return [...entry.entries()].sort();
        return shouldIgnoreKeyOrder ? toCanonicalEntry(entry) : entry;
      }),
    )
    .digest('hex');
}
