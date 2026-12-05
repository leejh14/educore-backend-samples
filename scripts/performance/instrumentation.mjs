import process from 'node:process';
import { appendFileSync } from 'node:fs';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-grpc';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-grpc';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-grpc';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchLogRecordProcessor } from '@opentelemetry/sdk-logs';
import { PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { NodeSDK, tracing } from '@opentelemetry/sdk-node';
import { validateLocalUrl } from './config.mjs';
import { createRequestProbe } from './request-probe.mjs';

const ENDPOINT = validateLocalUrl(process.env.OTEL_EXPORTER_OTLP_ENDPOINT).href;
// Explicit intervals keep short benchmarks observable; the production reader exports once per minute.
const METRIC_READER = new PeriodicExportingMetricReader({
  exporter: new OTLPMetricExporter({ url: ENDPOINT }),
  exportIntervalMillis: 1000,
  exportTimeoutMillis: 1000,
});
const SDK = new NodeSDK({
  resource: resourceFromAttributes({
    'service.name': process.env.OTEL_SERVICE_NAME,
    'service.version': process.env.OTEL_SERVICE_VERSION,
  }),
  spanProcessors: [
    new tracing.BatchSpanProcessor(new OTLPTraceExporter({ url: ENDPOINT }), { scheduledDelayMillis: 200 }),
    createRequestProbe({
      onRequest: (request) => {
        if (process.env.PERF_REQUEST_PROBE_FILE)
          appendFileSync(process.env.PERF_REQUEST_PROBE_FILE, `${JSON.stringify(request)}\n`, { mode: 0o600 });
      },
    }),
  ],
  metricReader: METRIC_READER,
  logRecordProcessors: [new BatchLogRecordProcessor(new OTLPLogExporter({ url: ENDPOINT }), { scheduledDelayMillis: 200 })],
  instrumentations: [getNodeAutoInstrumentations({ '@opentelemetry/instrumentation-graphql': { enabled: false } })],
});
SDK.start();

export async function flushTelemetry() {
  await METRIC_READER.forceFlush();
}

export async function closeTelemetry() {
  await SDK.shutdown();
}
