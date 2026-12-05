import process from 'node:process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const BUILD_ROOT = resolve(process.cwd(), 'build/performance/src');
const INITIALIZATION_ERROR = 'Performance API background-work isolation is incomplete';
const DEFAULT_DEV_ORIGINS = [
  'http://localhost:3000',
  'http://localhost:5173',
  'http://localhost:8003',
  'http://127.0.0.1:8003',
  'http://localhost:8005',
  'http://127.0.0.1:8005',
  'https://trtc.test',
  'http://trtc.test',
];

const { closeTelemetry } = await import('./instrumentation.mjs');

const require = createRequire(import.meta.url);
const { Test } = require('@nestjs/testing');
const { ValidationPipe } = require('@nestjs/common');
const { SchedulerRegistry } = require('@nestjs/schedule');
const { setupGracefulShutdown } = require('@tygra/nestjs-graceful-shutdown');
const { GraphQLError } = require('graphql');
const { PublicApiModule } = require(resolve(BUILD_ROOT, 'runtimes/public-api/public-api.module.js'));
const { toCorsOrigins } = require(resolve(BUILD_ROOT, 'config/trusted-origins.config.js'));
const { checkDevelopmentEnvironment } = require(resolve(BUILD_ROOT, 'shared/utils/environment.util.js'));
const { winstonLogger } = require(resolve(BUILD_ROOT, 'shared/logger/winston.config.js'));
const { ErrorCode } = require(resolve(BUILD_ROOT, 'shared/presentation/graphql/enums/error-code.enum.gql.js'));
const { mapToHttpStatusCode } = require(resolve(BUILD_ROOT, 'shared/presentation/graphql/enums/error-code.mapper.js'));
const { GraphileWorkerRunnerService } = require(resolve(BUILD_ROOT, 'shared/infrastructure/job-queue/graphile-worker-runner.service.js'));
const { NotificationReconcilerSchedulerService } = require(
  resolve(BUILD_ROOT, 'domains/notification/infrastructure/workers/notification-reconciler-scheduler.service.js'),
);
const { LeasedDomainEventOutboxProcessor } = require(
  resolve(BUILD_ROOT, 'shared/infrastructure/outbox/leased-domain-event-outbox-processor.js'),
);
const { ZombieConsultationRoomCleanupProcessor } = require(
  resolve(BUILD_ROOT, 'domains/consultation/infrastructure/schedulers/zombie-consultation-room-cleanup.processor.js'),
);
const { ZombieClassroomCleanupProcessor } = require(
  resolve(BUILD_ROOT, 'domains/course/infrastructure/schedulers/zombie-classroom-cleanup.processor.js'),
);
const { GuestClassroomReservationRecoveryProcessor } = require(
  resolve(BUILD_ROOT, 'domains/course/runtime/guest-classroom-reservation-recovery.processor.js'),
);
const { TrtcMasterBotBootstrapService } = require(
  resolve(BUILD_ROOT, 'domains/course/infrastructure/trtc/trtc-master-bot-bootstrap.service.js'),
);
const { SCHEDULE_MODULE_OPTIONS } = require('@nestjs/schedule/dist/schedule.constants');

const DISABLED_SCHEDULE_OPTIONS = Object.freeze({ cronJobs: false, intervals: false, timeouts: false });
const DISABLED_WORKER = Object.freeze({
  registerHandler() {},
  registerIsolatedHandler() {},
  registerCronTask() {},
  getRunner: () => null,
});
const DISABLED_PROVIDER = Object.freeze({});
const OVERRIDES = [
  [SCHEDULE_MODULE_OPTIONS, DISABLED_SCHEDULE_OPTIONS],
  [GraphileWorkerRunnerService, DISABLED_WORKER],
  [NotificationReconcilerSchedulerService, DISABLED_PROVIDER],
  [LeasedDomainEventOutboxProcessor, DISABLED_PROVIDER],
  [ZombieConsultationRoomCleanupProcessor, DISABLED_PROVIDER],
  [ZombieClassroomCleanupProcessor, DISABLED_PROVIDER],
  [GuestClassroomReservationRecoveryProcessor, DISABLED_PROVIDER],
  [TrtcMasterBotBootstrapService, DISABLED_PROVIDER],
];

const builder = Test.createTestingModule({ imports: [PublicApiModule] });
for (const [token, value] of OVERRIDES) builder.overrideProvider(token).useValue(value);
const moduleRef = await builder.compile();
for (const [token, value] of OVERRIDES) {
  if (moduleRef.get(token, { strict: false }) !== value) throw new Error(INITIALIZATION_ERROR);
}
const isDev = checkDevelopmentEnvironment(process.env.NODE_ENV);
const origins = (process.env.TRUSTED_ORIGINS ?? '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);
if (isDev || origins.length === 0) {
  for (const origin of DEFAULT_DEV_ORIGINS) {
    if (!origins.includes(origin)) origins.push(origin);
  }
}
const app = moduleRef.createNestApplication({
  logger: winstonLogger,
  bodyParser: false,
  cors: { credentials: true, origin: toCorsOrigins({ origins, isProduction: process.env.NODE_ENV === 'production' }) },
});
app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS ?? 2));
app.useGlobalPipes(
  new ValidationPipe({
    transform: true,
    ...(isDev && {
      exceptionFactory: (errors) => {
        const validationErrors = errors.map((error) => ({ property: error.property, constraints: error.constraints, value: error.value }));
        throw new GraphQLError('Validation failed', {
          extensions: { code: ErrorCode.VALIDATION_ERROR, statusCode: mapToHttpStatusCode(ErrorCode.VALIDATION_ERROR), validationErrors },
        });
      },
    }),
  }),
);
setupGracefulShutdown({ app });
await app.init();
const registry = app.get(SchedulerRegistry);
if (registry.getCronJobs().size > 0 || registry.getIntervals().length > 0 || registry.getTimeouts().length > 0) {
  await app.close();
  throw new Error(INITIALIZATION_ERROR);
}
await app.listen(Number(process.env.PORT ?? 3334), '127.0.0.1');
winstonLogger.log(`Performance API ready at http://127.0.0.1:${process.env.PORT ?? 3334}/graphql`, 'PerformanceHarness');
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    await closeTelemetry();
  });
}
