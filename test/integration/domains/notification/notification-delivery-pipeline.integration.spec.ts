import { DistributedLockModule } from '@sample/distributed-lock';
import { TrtcModule } from '@sample/trtc';
import { MikroORM, RequestContext } from '@mikro-orm/core';
import { ReflectMetadataProvider } from '@mikro-orm/decorators/legacy';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import type { EntityManager } from '@mikro-orm/postgresql';
import { PostgreSqlDriver } from '@mikro-orm/postgresql';
import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type { TestingModule } from '@nestjs/testing';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { StartedTestContainer } from 'testcontainers';
import { v7 as uuidv7 } from 'uuid';

import { IdentityApplicationModule } from '@domains/identity/application/identity.application.module';
import type { ProcessNotificationEventInputDto } from '@domains/notification/application/dto/inputs/process-notification-event.input.dto';
import { NotificationApplicationModule } from '@domains/notification/application/notification.application.module';
import { DispatchDeliveryPlanUseCase } from '@domains/notification/application/use-cases/orchestrators/dispatch-delivery-plan.use-case';
import { ProcessDeliveryChunkUseCase } from '@domains/notification/application/use-cases/orchestrators/process-delivery-chunk.use-case';
import { ProcessNotificationEventUseCase } from '@domains/notification/application/use-cases/orchestrators/process-notification-event.use-case';
import {
  DELIVERY_JOB_SCHEDULER_SERVICE,
  NOTIFICATION_FAN_OUT_SCHEDULER_SERVICE,
  NOTIFICATION_PROVIDER_SERVICE,
  WORKER_JOB_QUERY_SERVICE,
} from '@domains/notification/domain/constants';
import { AttemptResult } from '@domains/notification/domain/enums/attempt-result.enum';
import { DeliveryPlanRecipientStatus } from '@domains/notification/domain/enums/delivery-plan-recipient-status.enum';
import { DeliveryPlanStatus } from '@domains/notification/domain/enums/delivery-plan-status.enum';
import { NotificationCategory } from '@domains/notification/domain/enums/notification-category.enum';
import { NotificationEventType } from '@domains/notification/domain/enums/notification-event-type.enum';
import { NotificationStatus } from '@domains/notification/domain/enums/notification-status.enum';
import type { IDeliveryJobSchedulerService } from '@domains/notification/domain/services/delivery-job-scheduler.service.interface';
import type {
  INotificationFanOutSchedulerService,
  NotificationFanOutDeliveryRequest,
} from '@domains/notification/domain/services/notification-fan-out-scheduler.service.interface';
import type {
  INotificationProviderService,
  SendBatchNotificationParams,
} from '@domains/notification/domain/services/notification-provider.service.interface';
import { PLATFORM_OUTBOX_PUBLISHER } from '@shared/domain/constants';
import { TENANT_FILTER, TENANT_FILTER_NAME } from '@shared/infrastructure/filters/tenant.filter';
import { GRAPHILE_JOB_CLIENT } from '@shared/infrastructure/job-queue/job-queue.constants';
import { InboxEntryStatus } from '@shared/infrastructure/messaging/inbox/inbox-entry.orm-entity';
import { DomainEventOutboxModule } from '@shared/infrastructure/outbox/domain-event-outbox.module';
import { REDIS_CLIENT } from '@shared/infrastructure/redis/redis.constants';
import { RedisModule } from '@shared/infrastructure/redis/redis.module';
import { TenantContextModule } from '@shared/infrastructure/tenant-context.module';

import { PlatformDataQueriesModule } from '../../../../src/runtimes/public-api/platform-data-queries.module';
import { ResourceAuthorizationModule } from '../../../../src/runtimes/public-api/resource-authorization.module';
import { ALL_ENTITIES } from '../../setup/all-entities';
import { refreshSchemaWithSequences, startPostgresContainer, startRedisContainer } from '../../setup/create-test-app';
import { updateTestPostgresPool } from '../../setup/test-postgres-pool';
import { createTestSagaRoot } from '../../setup/test-saga-registration';

// ─── 테스트 상수 ────────────────────────────────────────────────────

const TEST_TENANT_ID = '00000000-0000-0000-0000-000000000001';

@Global()
@Module({
  providers: [{ provide: PLATFORM_OUTBOX_PUBLISHER, useValue: { publish: jest.fn().mockResolvedValue(undefined) } }],
  exports: [PLATFORM_OUTBOX_PUBLISHER],
})
class MockPlatformModule {}

// ─── Mock 팩토리 ────────────────────────────────────────────────────

interface CapturedScheduleDispatch {
  deliveryPlanId: string;
  runAt: Date;
}

function createFanOutSchedulerMock(): jest.Mocked<INotificationFanOutSchedulerService> & {
  capturedRequests: NotificationFanOutDeliveryRequest[];
} {
  const captured: NotificationFanOutDeliveryRequest[] = [];
  return {
    capturedRequests: captured,
    scheduleBatch: jest.fn().mockImplementation(async (requests: NotificationFanOutDeliveryRequest[]) => {
      captured.push(...requests);
    }),
    rescheduleFailedChunk: jest.fn().mockResolvedValue(undefined),
  };
}

function createDeliveryJobSchedulerMock(): jest.Mocked<IDeliveryJobSchedulerService> & {
  capturedDispatches: CapturedScheduleDispatch[];
} {
  const captured: CapturedScheduleDispatch[] = [];
  return {
    capturedDispatches: captured,
    scheduleDispatch: jest.fn().mockImplementation(async (params: CapturedScheduleDispatch) => {
      captured.push(params);
    }),
    cancelDispatch: jest.fn().mockResolvedValue(undefined),
  };
}

function createNotificationProviderMock(): jest.Mocked<INotificationProviderService> {
  return {
    send: jest.fn().mockImplementation(async () => ({
      providerMessageId: `msg-${uuidv7()}`,
      httpStatus: 202,
    })),
    sendBatch: jest.fn().mockImplementation(async (params: SendBatchNotificationParams) => ({
      results: params.recipients.map((r) => ({
        recipientId: r.recipientId,
        success: true,
        providerMessageId: `msg-${r.recipientId}`,
        errorCode: null,
        errorMessage: null,
        isRetryable: false,
      })),
    })),
  };
}

// ─── GraphileJobClient stub ─────────────────────────────────────────

function createGraphileJobClientStub(em: EntityManager): unknown {
  return {
    addJob: jest.fn().mockResolvedValue(undefined),
    removeJob: jest.fn().mockResolvedValue(undefined),
    getEntityManager: () => em,
    getCurrentTenantId: () => TEST_TENANT_ID,
  };
}

// ─── WorkerJobQueryService stub ─────────────────────────────────────

function createWorkerJobQueryServiceStub(): unknown {
  return {
    listJobs: jest.fn().mockResolvedValue([]),
    getMetrics: jest.fn().mockResolvedValue({ total: 0, byTask: [] }),
  };
}

// ═════════════════════════════════════════════════════════════════════
//  통합 테스트
// ═════════════════════════════════════════════════════════════════════

/**
 * Notification Delivery Pipeline 통합 테스트
 *
 * 이벤트 수신 → 청크 처리 → 배송 디스패치까지
 * 전체 파이프라인을 실제 DB(Testcontainers)에서 검증한다.
 *
 * Graphile Worker와 실제 Provider 발송은 mock으로 대체하되,
 * 나머지 모든 계층(Inbox, Repository, TransitionService 등)은
 * 실제 구현체를 사용한다.
 */
describe('Notification Delivery Pipeline (통합 테스트)', () => {
  let container: StartedPostgreSqlContainer;
  let redisContainer: StartedTestContainer;
  let module: TestingModule;
  let orm: MikroORM<PostgreSqlDriver>;
  let em: EntityManager;

  let fanOutScheduler: ReturnType<typeof createFanOutSchedulerMock>;
  let deliveryJobScheduler: ReturnType<typeof createDeliveryJobSchedulerMock>;
  let providerService: jest.Mocked<INotificationProviderService>;

  let processEventUseCase: ProcessNotificationEventUseCase;
  let processChunkUseCase: ProcessDeliveryChunkUseCase;
  let dispatchUseCase: DispatchDeliveryPlanUseCase;

  // ─── Setup ──────────────────────────────────────────────────────

  beforeAll(async () => {
    [container, redisContainer] = await Promise.all([startPostgresContainer(), startRedisContainer()]);

    process.env.REDIS_HOST = redisContainer.getHost();
    process.env.REDIS_PORT = String(redisContainer.getMappedPort(6379));

    fanOutScheduler = createFanOutSchedulerMock();
    deliveryJobScheduler = createDeliveryJobSchedulerMock();
    providerService = createNotificationProviderMock();

    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        MikroOrmModule.forRoot({
          driverOptions: { onPoolCreated: updateTestPostgresPool },
          driver: PostgreSqlDriver,
          metadataProvider: ReflectMetadataProvider,
          host: container.getHost(),
          port: container.getMappedPort(5432),
          user: container.getUsername(),
          password: container.getPassword(),
          dbName: container.getDatabase(),
          entities: ALL_ENTITIES,
          implicitTransactions: false,
          allowGlobalContext: true,
          filters: {
            [TENANT_FILTER_NAME]: {
              ...TENANT_FILTER,
              default: false,
            },
          },
          debug: false,
        }),
        RedisModule,
        DistributedLockModule.register(REDIS_CLIENT),
        TrtcModule.register({ sdkAppId: 1, appSecretKey: 'test-secret' }),
        MockPlatformModule,
        PlatformDataQueriesModule,
        DomainEventOutboxModule,
        TenantContextModule,
        IdentityApplicationModule,
        ResourceAuthorizationModule,
        NotificationApplicationModule,
        ...createTestSagaRoot([MockPlatformModule, NotificationApplicationModule]),
      ],
    })
      .overrideProvider(NOTIFICATION_FAN_OUT_SCHEDULER_SERVICE)
      .useValue(fanOutScheduler)
      .overrideProvider(DELIVERY_JOB_SCHEDULER_SERVICE)
      .useValue(deliveryJobScheduler)
      .overrideProvider(NOTIFICATION_PROVIDER_SERVICE)
      .useValue(providerService)
      .overrideProvider(GRAPHILE_JOB_CLIENT)
      .useFactory({ factory: () => createGraphileJobClientStub(em) })
      .overrideProvider(WORKER_JOB_QUERY_SERVICE)
      .useValue(createWorkerJobQueryServiceStub())
      .compile();

    orm = module.get(MikroORM);
    await refreshSchemaWithSequences(orm);
    em = orm.em;

    processEventUseCase = module.get(ProcessNotificationEventUseCase);
    processChunkUseCase = module.get(ProcessDeliveryChunkUseCase);
    dispatchUseCase = module.get(DispatchDeliveryPlanUseCase);
  }, 60_000);

  beforeEach(async () => {
    em.setFilterParams(TENANT_FILTER_NAME, { tenantId: TEST_TENANT_ID });
    fanOutScheduler.capturedRequests.length = 0;
    deliveryJobScheduler.capturedDispatches.length = 0;
    jest.clearAllMocks();

    await em.execute(
      `INSERT INTO tenants (id, name, slug, site_base_url, status, timezone, created_at, updated_at)
       VALUES (?, '테스트학교', 'test-tenant', 'https://school.example', 'ACTIVE', 'Asia/Seoul', NOW(), NOW())
       ON CONFLICT (id) DO NOTHING`,
      [TEST_TENANT_ID],
    );

    await em.execute(
      `INSERT INTO notification_templates (id, tenant_id, template_key, channel, locale, subject, body_template, variables_schema, is_active, created_at, updated_at)
       VALUES (?, NULL, 'SIGNUP_COMPLETE', 'IN_APP', 'ko', '회원가입 완료', '{{userName}}님, 가입을 축하합니다.', NULL, true, NOW(), NOW())
       ON CONFLICT DO NOTHING`,
      [uuidv7()],
    );
  });

  afterEach(async () => {
    if (!em) return;
    await em.execute(`
      DO $$
      DECLARE r RECORD;
      BEGIN
        FOR r IN (SELECT tablename FROM pg_tables WHERE schemaname = 'public') LOOP
          EXECUTE 'TRUNCATE TABLE ' || quote_ident(r.tablename) || ' CASCADE';
        END LOOP;
      END $$;
    `);
    em.clear();
  }, 30_000);

  afterAll(async () => {
    if (orm) await orm.close(true);
    if (module) await module.close();
    if (redisContainer) await redisContainer.stop();
    if (container) await container.stop();
  }, 30_000);

  // ─── Helpers ────────────────────────────────────────────────────

  /**
   * Graphile Worker 실행 환경을 모사한다.
   * 프로덕션에서 GraphileWorkerRunnerService.withRequestContext()가
   * RequestContext.create()로 task를 감싸는 것과 동일한 역할.
   *
   * DeliveryPlanTransitionService.getEntityManager()가 RequestContext에서
   * forked EM을 가져와야 올바른 트랜잭션 격리가 보장된다.
   */
  async function withWorkerContext<T>(fn: () => Promise<T>): Promise<T> {
    return RequestContext.create(em, async () => {
      const fork = RequestContext.getEntityManager() as EntityManager;
      fork.setFilterParams(TENANT_FILTER_NAME, { tenantId: TEST_TENANT_ID });
      return fn();
    });
  }

  function buildEventInput(overrides?: Partial<ProcessNotificationEventInputDto>): ProcessNotificationEventInputDto {
    return {
      eventId: uuidv7(),
      eventType: NotificationEventType.SIGNUP_COMPLETE,
      sourceEntityType: 'USER',
      sourceEntityId: uuidv7(),
      link: '/welcome',
      category: NotificationCategory.SYSTEM,
      payload: { userName: '테스트사용자' },
      meta: null,
      anchorAt: null,
      timezone: 'Asia/Seoul',
      recipientIds: [uuidv7()],
      recipientRole: 'STUDENT',
      recipientAddress: null,
      ...overrides,
    };
  }

  /**
   * dueAt 기반 atomicClaim이 성공하도록 delivery_plan의 due_at을 과거로 보정한다.
   * CreateBatchDeliveryPlanUseCase에서 scheduleKey=NOW이면 dueAt=now()가 되는데,
   * atomicClaim 쿼리의 `due_at::timestamptz <= NOW()` 조건과 밀리초 단위 타이밍 이슈를 방지한다.
   */
  async function nudgeDueAtToPast(planId: string): Promise<void> {
    await em.execute(`UPDATE notification_delivery_plans SET due_at = NOW() - INTERVAL '10 seconds' WHERE id = ?`, [planId]);
  }

  // ─── 테스트 케이스 ─────────────────────────────────────────────

  describe('전체 파이프라인: 이벤트 수신 → 청크 처리 → 디스패치', () => {
    it('테넌트 템플릿의 변경된 문구를 알림에 저장한다', async () => {
      await em.execute(
        `INSERT INTO notification_templates (id, tenant_id, template_key, channel, locale, subject, body_template, variables_schema, is_active, created_at, updated_at)
         VALUES (?, ?, 'SIGNUP_COMPLETE', 'IN_APP', 'ko', '학교 제목', '학교 문구: {{userName}}', NULL, true, NOW(), NOW())`,
        [uuidv7(), TEST_TENANT_ID],
      );
      const input = buildEventInput();
      await withWorkerContext(() => processEventUseCase.execute(input));
      expect(fanOutScheduler.capturedRequests[0]).toMatchObject({ title: '학교 제목', body: '학교 문구: 테스트사용자' });
      await withWorkerContext(() => processChunkUseCase.execute({ items: fanOutScheduler.capturedRequests }));
      const [saved]: Array<{ title: string; body: string }> = await em.execute(
        'SELECT title, body FROM notifications WHERE tenant_id = ?',
        [TEST_TENANT_ID],
      );
      expect(saved).toEqual({ title: '학교 제목', body: '학교 문구: 테스트사용자' });
    });

    it('템플릿이 없으면 발송을 예약하거나 처리 완료로 기록하지 않는다', async () => {
      await em.execute("DELETE FROM notification_templates WHERE template_key = 'SIGNUP_COMPLETE'");
      const input = buildEventInput();
      await expect(withWorkerContext(() => processEventUseCase.execute(input))).rejects.toThrow();
      expect(fanOutScheduler.scheduleBatch).not.toHaveBeenCalled();
      const [inboxRow]: Array<{ status: string }> = await em.execute('SELECT status FROM inbox_entries WHERE event_id = ?', [
        input.eventId,
      ]);
      expect(inboxRow.status).not.toBe(InboxEntryStatus.PROCESSED);
      const [count]: Array<{ count: string }> = await em.execute('SELECT count(*) AS count FROM notifications WHERE tenant_id = ?', [
        TEST_TENANT_ID,
      ]);
      expect(Number(count.count)).toBe(0);
    });

    it('이벤트가 수신되면 Inbox에 기록되고 fan-out 요청이 스케줄된다', async () => {
      const input = buildEventInput();

      const result = await withWorkerContext(() => processEventUseCase.execute(input));

      expect(result.skipped).toBe(false);
      expect(result.processedEventId).toBeDefined();
      expect(result.totalRecipients).toBe(1);
      expect(fanOutScheduler.scheduleBatch).toHaveBeenCalledTimes(1);
      expect(fanOutScheduler.capturedRequests).toHaveLength(1);
      expect(fanOutScheduler.capturedRequests[0].recipientId).toBe(input.recipientIds![0]);

      const [inboxRow] = await em.execute(`SELECT status, event_type FROM inbox_entries WHERE event_id = ?`, [input.eventId]);
      expect(inboxRow.status).toBe(InboxEntryStatus.PROCESSED);
      expect(inboxRow.event_type).toBe('SIGNUP_COMPLETE');
    });

    it('동일 이벤트 중복 수신 시 Inbox dedupe로 스킵된다', async () => {
      const input = buildEventInput();

      await withWorkerContext(() => processEventUseCase.execute(input));
      const secondResult = await withWorkerContext(() => processEventUseCase.execute(input));

      expect(secondResult.skipped).toBe(true);
      expect(fanOutScheduler.scheduleBatch).toHaveBeenCalledTimes(1);
    });

    it('fan-out된 요청을 청크 처리하면 Notification과 DeliveryPlan이 생성된다', async () => {
      const recipientId = uuidv7();
      const input = buildEventInput({ recipientIds: [recipientId] });

      await withWorkerContext(() => processEventUseCase.execute(input));

      const items = fanOutScheduler.capturedRequests.map((req) => ({
        ...req,
        recipientAddressRef: req.recipientAddressRef ?? null,
        recipientAddress: req.recipientAddress ?? null,
      }));
      await withWorkerContext(() => processChunkUseCase.execute({ items }));

      const notifications: Array<{ id: string; recipient_id: string; status: string; type: string }> = await em.execute(
        `SELECT id, recipient_id, status, type FROM notifications WHERE tenant_id = ?`,
        [TEST_TENANT_ID],
      );
      expect(notifications).toHaveLength(1);
      expect(notifications[0].recipient_id).toBe(recipientId);
      expect(notifications[0].status).toBe(NotificationStatus.ACTIVE);
      expect(notifications[0].type).toBe('SIGNUP_COMPLETE');

      const plans: Array<{ id: string; status: string; recipient_count: number }> = await em.execute(
        `SELECT id, status, recipient_count FROM notification_delivery_plans WHERE tenant_id = ?`,
        [TEST_TENANT_ID],
      );
      expect(plans.length).toBeGreaterThanOrEqual(1);
      expect(plans[0].status).toBe(DeliveryPlanStatus.READY);
      expect(plans[0].recipient_count).toBe(1);

      const recipients: Array<{ plan_id: string; recipient_id: string; status: string }> = await em.execute(
        `SELECT plan_id, recipient_id, status FROM delivery_plan_recipients WHERE tenant_id = ?`,
        [TEST_TENANT_ID],
      );
      expect(recipients).toHaveLength(1);
      expect(recipients[0].recipient_id).toBe(recipientId);
      expect(recipients[0].status).toBe(DeliveryPlanRecipientStatus.PENDING);
    });

    it('DeliveryPlan을 디스패치하면 COMPLETED로 전이되고 attempt가 기록된다', async () => {
      const recipientId = uuidv7();
      const input = buildEventInput({ recipientIds: [recipientId] });

      // Phase 1: 이벤트 처리
      await withWorkerContext(() => processEventUseCase.execute(input));

      // Phase 2: 청크 처리
      const items = fanOutScheduler.capturedRequests.map((req) => ({
        ...req,
        recipientAddressRef: req.recipientAddressRef ?? null,
        recipientAddress: req.recipientAddress ?? null,
      }));
      await withWorkerContext(() => processChunkUseCase.execute({ items }));

      const [plan]: Array<{ id: string }> = await em.execute(`SELECT id FROM notification_delivery_plans WHERE tenant_id = ?`, [
        TEST_TENANT_ID,
      ]);

      await nudgeDueAtToPast(plan.id);

      // Phase 3: 디스패치
      await withWorkerContext(() => dispatchUseCase.execute({ deliveryPlanId: plan.id }));

      // ── DeliveryPlan 상태 검증 ──
      const [updatedPlan]: Array<{ status: string; success_count: number; failure_count: number; completed_at: string | null }> =
        await em.execute(`SELECT status, success_count, failure_count, completed_at FROM notification_delivery_plans WHERE id = ?`, [
          plan.id,
        ]);
      expect(updatedPlan.status).toBe(DeliveryPlanStatus.COMPLETED);
      expect(updatedPlan.success_count).toBe(1);
      expect(updatedPlan.failure_count).toBe(0);
      expect(updatedPlan.completed_at).not.toBeNull();

      // ── DeliveryPlanRecipient 상태 검증 ──
      const [updatedRecipient]: Array<{ status: string; provider_message_id: string | null }> = await em.execute(
        `SELECT status, provider_message_id FROM delivery_plan_recipients WHERE plan_id = ?`,
        [plan.id],
      );
      expect(updatedRecipient.status).toBe(DeliveryPlanRecipientStatus.SENT);
      expect(updatedRecipient.provider_message_id).toBeDefined();

      // ── DeliveryAttempt 검증 ──
      const attempts: Array<{ plan_id: string; attempt_no: number; result: string | null }> = await em.execute(
        `SELECT plan_id, attempt_no, result FROM notification_delivery_attempts WHERE plan_id = ?`,
        [plan.id],
      );
      expect(attempts).toHaveLength(1);
      expect(attempts[0].attempt_no).toBe(1);
      expect(attempts[0].result).toBe(AttemptResult.SUCCESS);

      // ── Provider sendBatch 호출 검증 ──
      expect(providerService.sendBatch).toHaveBeenCalledTimes(1);
    });
  });

  describe('복수 수신자 파이프라인', () => {
    it('3명의 수신자가 있으면 Notification 3건과 단일 DeliveryPlan이 생성된다', async () => {
      const recipientIds = [uuidv7(), uuidv7(), uuidv7()];
      const input = buildEventInput({ recipientIds });

      await withWorkerContext(() => processEventUseCase.execute(input));
      expect(fanOutScheduler.capturedRequests).toHaveLength(3);

      const items = fanOutScheduler.capturedRequests.map((req) => ({
        ...req,
        recipientAddressRef: req.recipientAddressRef ?? null,
        recipientAddress: req.recipientAddress ?? null,
      }));
      await withWorkerContext(() => processChunkUseCase.execute({ items }));

      const notifications: Array<{ id: string }> = await em.execute(`SELECT id FROM notifications WHERE tenant_id = ?`, [TEST_TENANT_ID]);
      expect(notifications).toHaveLength(3);

      const plans: Array<{ id: string; recipient_count: number }> = await em.execute(
        `SELECT id, recipient_count FROM notification_delivery_plans WHERE tenant_id = ?`,
        [TEST_TENANT_ID],
      );
      expect(plans).toHaveLength(1);
      expect(plans[0].recipient_count).toBe(3);

      const recipients: Array<{ id: string }> = await em.execute(`SELECT id FROM delivery_plan_recipients WHERE plan_id = ?`, [
        plans[0].id,
      ]);
      expect(recipients).toHaveLength(3);
    });

    it('복수 수신자 디스패치 시 sendBatch에 모든 수신자가 전달되고 전원 SENT가 된다', async () => {
      const recipientIds = [uuidv7(), uuidv7()];
      const input = buildEventInput({ recipientIds });

      await withWorkerContext(() => processEventUseCase.execute(input));
      const items = fanOutScheduler.capturedRequests.map((req) => ({
        ...req,
        recipientAddressRef: req.recipientAddressRef ?? null,
        recipientAddress: req.recipientAddress ?? null,
      }));
      await withWorkerContext(() => processChunkUseCase.execute({ items }));

      const [plan]: Array<{ id: string }> = await em.execute(`SELECT id FROM notification_delivery_plans WHERE tenant_id = ?`, [
        TEST_TENANT_ID,
      ]);
      await nudgeDueAtToPast(plan.id);

      await withWorkerContext(() => dispatchUseCase.execute({ deliveryPlanId: plan.id }));

      const sentRecipients: Array<{ status: string }> = await em.execute(
        `SELECT status FROM delivery_plan_recipients WHERE plan_id = ? ORDER BY created_at`,
        [plan.id],
      );
      expect(sentRecipients).toHaveLength(2);
      expect(sentRecipients.every((r) => r.status === DeliveryPlanRecipientStatus.SENT)).toBe(true);

      expect(providerService.sendBatch).toHaveBeenCalledWith(
        expect.objectContaining({
          recipients: expect.arrayContaining([expect.objectContaining({ recipientId: expect.any(String) })]),
        }),
      );
    });
  });

  describe('Notification dedupe', () => {
    it('기존 Notification이 DONE 상태여도 동일 dedupeKey 요청은 충돌 없이 스킵된다', async () => {
      const recipientId = uuidv7();
      const sourceEntityId = uuidv7();

      const firstInput = buildEventInput({ recipientIds: [recipientId], sourceEntityId });
      await withWorkerContext(() => processEventUseCase.execute(firstInput));
      await withWorkerContext(() =>
        processChunkUseCase.execute({
          items: fanOutScheduler.capturedRequests.map((req) => ({
            ...req,
            recipientAddressRef: req.recipientAddressRef ?? null,
            recipientAddress: req.recipientAddress ?? null,
          })),
        }),
      );

      const [existing]: Array<{ id: string }> = await em.execute(`SELECT id FROM notifications WHERE tenant_id = ? AND recipient_id = ?`, [
        TEST_TENANT_ID,
        recipientId,
      ]);
      expect(existing).toBeDefined();

      await em.execute(`UPDATE notifications SET status = ?, done_at = NOW(), updated_at = NOW() WHERE id = ?`, [
        NotificationStatus.DONE,
        existing.id,
      ]);

      fanOutScheduler.capturedRequests.length = 0;

      const secondInput = buildEventInput({
        eventId: uuidv7(),
        recipientIds: [recipientId],
        sourceEntityId,
      });
      await withWorkerContext(() => processEventUseCase.execute(secondInput));

      await expect(
        withWorkerContext(() =>
          processChunkUseCase.execute({
            items: fanOutScheduler.capturedRequests.map((req) => ({
              ...req,
              recipientAddressRef: req.recipientAddressRef ?? null,
              recipientAddress: req.recipientAddress ?? null,
            })),
          }),
        ),
      ).resolves.toBeUndefined();

      const notifications: Array<{ id: string }> = await em.execute(
        `SELECT id FROM notifications WHERE tenant_id = ? AND recipient_id = ?`,
        [TEST_TENANT_ID, recipientId],
      );
      expect(notifications).toHaveLength(1);

      const plans: Array<{ id: string }> = await em.execute(`SELECT id FROM notification_delivery_plans WHERE tenant_id = ?`, [
        TEST_TENANT_ID,
      ]);
      expect(plans).toHaveLength(1);
      expect(fanOutScheduler.rescheduleFailedChunk).not.toHaveBeenCalled();
    });

    it('동일 수신자 + 동일 이벤트 + 동일 소스엔티티 조합은 Notification이 1건만 생성된다', async () => {
      const recipientId = uuidv7();
      const sourceEntityId = uuidv7();
      const input = buildEventInput({ recipientIds: [recipientId], sourceEntityId });

      await withWorkerContext(() => processEventUseCase.execute(input));
      const items1 = [...fanOutScheduler.capturedRequests];
      fanOutScheduler.capturedRequests.length = 0;

      const secondInput = buildEventInput({
        eventId: uuidv7(),
        recipientIds: [recipientId],
        sourceEntityId,
      });
      await withWorkerContext(() => processEventUseCase.execute(secondInput));
      const items2 = [...fanOutScheduler.capturedRequests];

      await withWorkerContext(() =>
        processChunkUseCase.execute({
          items: items1.map((req) => ({
            ...req,
            recipientAddressRef: req.recipientAddressRef ?? null,
            recipientAddress: req.recipientAddress ?? null,
          })),
        }),
      );
      await withWorkerContext(() =>
        processChunkUseCase.execute({
          items: items2.map((req) => ({
            ...req,
            recipientAddressRef: req.recipientAddressRef ?? null,
            recipientAddress: req.recipientAddress ?? null,
          })),
        }),
      );

      const notifications: Array<{ id: string }> = await em.execute(
        `SELECT id FROM notifications WHERE tenant_id = ? AND recipient_id = ?`,
        [TEST_TENANT_ID, recipientId],
      );
      expect(notifications).toHaveLength(1);
    });
  });
});
