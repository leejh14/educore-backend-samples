import { LockMode, RequestContext, TransactionContext } from '@mikro-orm/core';
import { EntityManager } from '@mikro-orm/postgresql';
import { Injectable } from '@nestjs/common';

import { RETRY_GENERATION_META_KEY, SOURCE_PLAN_META_KEY } from '@domains/notification/domain/constants';
import { NOTIFICATION_CONSTANTS } from '@domains/notification/domain/constants';
import { NOTIFICATION_ERROR_CODES } from '@domains/notification/domain/constants/error-codes';
import { AttemptResult } from '@domains/notification/domain/enums/attempt-result.enum';
import type { ChannelType } from '@domains/notification/domain/enums/channel-type.enum';
import { DeliveryPlanRecipientStatus } from '@domains/notification/domain/enums/delivery-plan-recipient-status.enum';
import { DeliveryPlanStatus } from '@domains/notification/domain/enums/delivery-plan-status.enum';
import type { ProviderType } from '@domains/notification/domain/enums/provider-type.enum';
import { InvalidDeliveryPlanTransitionException } from '@domains/notification/domain/exceptions/invalid-delivery-plan-transition.exception';
import type {
  DeliveryPlanClaim,
  DeliveryPlanClaimRecipient,
  IDeliveryPlanTransitionService,
  TransitionToCanceledParams,
  TransitionToCompletedParams,
  TransitionToFailedFinalParams,
  TransitionToRetryingParams,
  TransitionToRetryingResult,
  TransitionToSendingParams,
} from '@domains/notification/domain/services/delivery-plan-transition.service.interface';
import { DeliveryPlanEvent, assertTransition } from '@domains/notification/domain/state-machines/delivery-plan-status.machine';
import { DeliveryPlanOrmEntity } from '@domains/notification/infrastructure/persistence/delivery-plan.orm-entity';
import { DeliveryPlanPersistenceMapper } from '@domains/notification/infrastructure/persistence/delivery-plan.persistence-mapper';

// ─── Row Types (SELECT / RETURNING 결과) ────────────────────────────

interface RawClaimPlanRow {
  id: string;
  tenant_id: string;
  provider: ProviderType;
  channel: ChannelType;
  template_key: string | null;
  template_version: number | null;
  payload: Record<string, unknown> | null;
  meta: Record<string, unknown> | null;
  schedule_key: string;
  anchor_at: string | null;
  due_at: string;
  attempt_no: number;
  max_attempts: number;
  priority: number;
  cancel_requested: boolean;
  retry_at: string | null;
}

interface RawClaimRecipientRow {
  recipient_plan_recipient_id: string;
  recipient_id: string;
  notification_id: string;
  recipient_address_ref: string | null;
  recipient_address: string | null;
}

export interface OverduePlanRow {
  id: string;
  tenant_id: string;
  priority: number;
}

export interface StuckClaimedRow {
  id: string;
  tenant_id: string;
  priority: number;
  status: string;
  cancel_requested: boolean;
}

export interface StuckSendingPlanId {
  id: string;
}

export interface RecoverStuckSendingResult {
  planId: string;
  toStatus: DeliveryPlanStatus;
  tenantId: string;
  priority: number;
  attemptNo: number;
  attemptResult: AttemptResult | null;
  attemptProviderMessageId: string | null;
  attemptWorkerId: string | null;
  successCount: number;
  failureCount: number;
}

export interface MissingJobRow {
  id: string;
  tenant_id: string;
  priority: number;
}

export interface UnprocessedRetryablePlanRow {
  plan_id: string;
  tenant_id: string;
  priority: number;
  provider: ProviderType;
  channel: ChannelType;
  template_key: string | null;
  schedule_key: string;
  anchor_at: string | null;
  due_at: string;
  payload: Record<string, unknown> | null;
  meta: Record<string, unknown> | null;
  recipient_plan_recipient_id: string;
  notification_id: string;
  recipient_id: string;
  recipient_address_ref: string | null;
  recipient_address: string | null;
}

// ─── Reconciler Props ───────────────────────────────────────────────

interface RecoverStuckSendingProps {
  planId: string;
  retryAt: Date;
}

interface RecoverStuckSendingReturnRow {
  id: string;
  status: DeliveryPlanStatus;
  tenant_id: string;
  priority: number;
  attempt_no: number;
  max_attempts: number;
  attempt_result: AttemptResult | null;
  attempt_provider_message_id: string | null;
  attempt_worker_id: string | null;
  success_count: number;
  failure_count: number;
}

// ─── Service ────────────────────────────────────────────────────────

/**
 * DeliveryPlan의 모든 상태 전이를 캡슐화한다.
 *
 * 모든 경로에서 도메인 상태 머신이 Single Source of Truth로 관여한다.
 */
@Injectable()
export class DeliveryPlanTransitionService implements IDeliveryPlanTransitionService {
  constructor(private readonly em: EntityManager) {}

  // ═══════════════════════════════════════════════════════════════════
  //  atomicClaim — (raw SQL + 사후 검증)
  // ═══════════════════════════════════════════════════════════════════

  /**
   * Atomic claim: READY/RETRYING → CLAIMED
   *
   * Plan을 claim한 뒤 해당 plan의 PENDING recipients를 함께 반환한다.
   */
  async atomicClaim(planId: string, workerId: string): Promise<DeliveryPlanClaim | null> {
    const em = this.getEntityManager();

    const planRows: RawClaimPlanRow[] = await em.execute(
      `UPDATE notification_delivery_plans
       SET status = '${DeliveryPlanStatus.CLAIMED}',
           locked_by = ?,
           locked_until = NOW() + INTERVAL '${String(NOTIFICATION_CONSTANTS.CLAIM_LEASE_SECONDS)} seconds',
           job_scheduled_at = NULL,
           updated_at = NOW()
       WHERE id = ?
         AND status IN ('${DeliveryPlanStatus.READY}', '${DeliveryPlanStatus.RETRYING}')
         AND ((retry_at IS NOT NULL AND retry_at::timestamptz <= NOW()) OR (retry_at IS NULL AND due_at::timestamptz <= NOW()))
         AND (locked_until IS NULL OR locked_until::timestamptz < NOW())
       RETURNING id, tenant_id, provider, channel, template_key, template_version,
                 payload, meta, schedule_key, anchor_at, due_at,
                 attempt_no, max_attempts, priority, cancel_requested, retry_at`,
      [workerId, planId],
    );

    if (planRows.length === 0) {
      return null;
    }

    assertTransition(DeliveryPlanStatus.READY, DeliveryPlanEvent.DISPATCH_CLAIM, DeliveryPlanStatus.CLAIMED);
    assertTransition(DeliveryPlanStatus.RETRYING, DeliveryPlanEvent.DISPATCH_CLAIM, DeliveryPlanStatus.CLAIMED);

    const plan = planRows[0];

    const recipientRows: RawClaimRecipientRow[] = await em.execute(
      `SELECT r.id AS recipient_plan_recipient_id,
              r.recipient_id,
              r.notification_id,
              r.recipient_address_ref,
              r.recipient_address
       FROM delivery_plan_recipients r
       WHERE r.plan_id = ?
         AND r.status = '${DeliveryPlanRecipientStatus.PENDING}'`,
      [plan.id],
    );

    const recipients: DeliveryPlanClaimRecipient[] = recipientRows.map((r) => ({
      recipientPlanRecipientId: r.recipient_plan_recipient_id,
      recipientId: r.recipient_id,
      notificationId: r.notification_id,
      recipientAddressRef: r.recipient_address_ref,
      recipientAddress: r.recipient_address,
    }));

    return {
      id: plan.id,
      tenantId: plan.tenant_id,
      provider: plan.provider,
      channel: plan.channel,
      templateKey: plan.template_key,
      templateVersion: plan.template_version,
      payload: plan.payload,
      meta: plan.meta,
      scheduleKey: plan.schedule_key,
      anchorAt: plan.anchor_at ? new Date(plan.anchor_at) : null,
      dueAt: new Date(plan.due_at),
      attemptNo: plan.attempt_no,
      maxAttempts: plan.max_attempts,
      priority: plan.priority,
      cancelRequested: plan.cancel_requested,
      retryAt: plan.retry_at,
      recipients,
    };
  }

  // ═══════════════════════════════════════════════════════════════════
  //  Owned Transitions — (SELECT FOR UPDATE + aggregate)
  // ═══════════════════════════════════════════════════════════════════

  /**
   * CLAIMED → SENDING (ownership-verified)
   */
  async transitionToSending(params: TransitionToSendingParams): Promise<boolean> {
    const em = this.getEntityManager();
    const orm = await em.findOne(
      DeliveryPlanOrmEntity,
      {
        id: params.planId,
        lockedBy: params.workerId,
        status: DeliveryPlanStatus.CLAIMED,
        lockedUntil: { $gt: new Date() },
      },
      { lockMode: LockMode.PESSIMISTIC_WRITE },
    );

    if (!orm) {
      return false;
    }

    if (orm.cancelRequested) {
      const plan = DeliveryPlanPersistenceMapper.toDomain({ orm });
      plan.markAsCanceled();
      DeliveryPlanPersistenceMapper.applyToOrm(orm, plan);
      return false;
    }

    const plan = DeliveryPlanPersistenceMapper.toDomain({ orm });
    plan.startSending();
    DeliveryPlanPersistenceMapper.applyToOrm(orm, plan);
    return true;
  }

  /**
   * SENDING → COMPLETED (ownership-verified)
   */
  async transitionToCompleted(params: TransitionToCompletedParams): Promise<boolean> {
    const em = this.getEntityManager();
    const orm = await em.findOne(
      DeliveryPlanOrmEntity,
      {
        id: params.planId,
        lockedBy: params.workerId,
        status: DeliveryPlanStatus.SENDING,
      },
      { lockMode: LockMode.PESSIMISTIC_WRITE },
    );

    if (!orm) {
      return false;
    }

    const plan = DeliveryPlanPersistenceMapper.toDomain({ orm });
    plan.markAsCompleted(params.successCount, params.failureCount);
    DeliveryPlanPersistenceMapper.applyToOrm(orm, plan);
    return true;
  }

  /**
   * SENDING → RETRYING (ownership-verified)
   */
  async transitionToRetrying(params: TransitionToRetryingParams): Promise<TransitionToRetryingResult> {
    const em = this.getEntityManager();
    const orm = await em.findOne(
      DeliveryPlanOrmEntity,
      {
        id: params.planId,
        lockedBy: params.workerId,
        status: DeliveryPlanStatus.SENDING,
      },
      { lockMode: LockMode.PESSIMISTIC_WRITE },
    );

    if (!orm) {
      return { isTransitioned: false, retryAt: null };
    }

    const plan = DeliveryPlanPersistenceMapper.toDomain({ orm });
    plan.markAsRetrying(params.errorCode, params.errorMessage);
    DeliveryPlanPersistenceMapper.applyToOrm(orm, plan);
    return { isTransitioned: true, retryAt: plan.retryAt };
  }

  /**
   * SENDING → FAILED_FINAL (ownership-verified)
   */
  async transitionToFailedFinal(params: TransitionToFailedFinalParams): Promise<boolean> {
    const em = this.getEntityManager();
    const orm = await em.findOne(
      DeliveryPlanOrmEntity,
      {
        id: params.planId,
        lockedBy: params.workerId,
        status: DeliveryPlanStatus.SENDING,
      },
      { lockMode: LockMode.PESSIMISTIC_WRITE },
    );

    if (!orm) {
      return false;
    }

    const plan = DeliveryPlanPersistenceMapper.toDomain({ orm });
    plan.markAsFailedFinal(params.errorCode, params.errorMessage);
    DeliveryPlanPersistenceMapper.applyToOrm(orm, plan);
    return true;
  }

  /**
   * CLAIMED/SENDING → CANCELED (ownership-verified, dispatch task용)
   */
  async transitionToCanceled(params: TransitionToCanceledParams): Promise<boolean> {
    const em = this.getEntityManager();
    const orm = await em.findOne(
      DeliveryPlanOrmEntity,
      {
        id: params.planId,
        lockedBy: params.workerId,
        status: { $in: [DeliveryPlanStatus.CLAIMED, DeliveryPlanStatus.SENDING] },
      },
      { lockMode: LockMode.PESSIMISTIC_WRITE },
    );

    if (!orm) {
      return false;
    }

    const plan = DeliveryPlanPersistenceMapper.toDomain({ orm });
    try {
      plan.markAsCanceled();
    } catch (error: unknown) {
      if (error instanceof InvalidDeliveryPlanTransitionException) {
        return false;
      }
      throw error;
    }
    DeliveryPlanPersistenceMapper.applyToOrm(orm, plan);
    return true;
  }

  // ═══════════════════════════════════════════════════════════════════
  //  Reconciler: Scan Queries
  // ═══════════════════════════════════════════════════════════════════

  async findOverdueReadyRetrying(em: EntityManager, limit: number): Promise<OverduePlanRow[]> {
    return em.execute(
      `SELECT id, tenant_id, priority
       FROM notification_delivery_plans
       WHERE status IN ('${DeliveryPlanStatus.READY}', '${DeliveryPlanStatus.RETRYING}')
         AND cancel_requested = false
         AND ((retry_at IS NOT NULL AND retry_at::timestamptz <= NOW()) OR (retry_at IS NULL AND due_at::timestamptz <= NOW()))
         AND (locked_until IS NULL OR locked_until::timestamptz < NOW())
       ORDER BY priority ASC, COALESCE(retry_at::timestamptz, due_at::timestamptz) ASC
       LIMIT ${String(limit)}`,
    );
  }

  async findStuckSending(em: EntityManager, timeoutSeconds: number, limit: number): Promise<StuckSendingPlanId[]> {
    return em.execute(
      `SELECT p.id
       FROM notification_delivery_plans p
       WHERE p.status = '${DeliveryPlanStatus.SENDING}'
         AND (
           (p.sending_at IS NOT NULL AND p.sending_at < NOW() - INTERVAL '${String(timeoutSeconds)} seconds')
           OR (p.sending_at IS NULL AND p.updated_at < NOW() - INTERVAL '${String(timeoutSeconds)} seconds')
         )
       LIMIT ${String(limit)}`,
    );
  }

  async findMissingJobs(em: EntityManager, limit: number): Promise<MissingJobRow[]> {
    return em.execute(
      `SELECT id, tenant_id, priority
       FROM notification_delivery_plans
       WHERE status IN ('${DeliveryPlanStatus.READY}', '${DeliveryPlanStatus.RETRYING}')
         AND cancel_requested = false
         AND job_scheduled_at IS NULL
         AND (
           (retry_at IS NOT NULL AND retry_at::timestamptz <= NOW())
           OR (retry_at IS NULL AND due_at::timestamptz <= NOW())
         )
         AND (locked_until IS NULL OR locked_until::timestamptz < NOW())
       ORDER BY priority ASC
       LIMIT ${String(limit)}`,
    );
  }

  /**
   * COMPLETED plan 중 retry plan이 미생성된 retryable 실패 수신자 조회
   */
  async findCompletedWithUnprocessedRetryableFailures(
    em: EntityManager,
    limit: number,
    maxRetryGenerations: number,
  ): Promise<UnprocessedRetryablePlanRow[]> {
    const rows = await em.execute<UnprocessedRetryablePlanRow[]>(
      `WITH plans AS (
         SELECT p.id
         FROM notification_delivery_plans p
         WHERE p.status = '${DeliveryPlanStatus.COMPLETED}'
           AND p.failure_count > 0
           AND NOT EXISTS (
             SELECT 1 FROM notification_delivery_plans child
             WHERE (child.meta->>'${SOURCE_PLAN_META_KEY}') = p.id::text
           )
           AND (COALESCE((p.meta->>'${RETRY_GENERATION_META_KEY}')::int, 0) < ?)
           AND EXISTS (
             SELECT 1 FROM delivery_plan_recipients r
             WHERE r.plan_id = p.id AND r.status = '${DeliveryPlanRecipientStatus.FAILED}' AND r.is_retryable = true
           )
         LIMIT ${String(limit)}
       )
       SELECT p.id AS plan_id, p.tenant_id, p.priority, p.provider, p.channel, p.template_key, p.schedule_key,
              p.anchor_at, p.due_at, p.payload, p.meta,
              r.id AS recipient_plan_recipient_id, r.notification_id, r.recipient_id,
              r.recipient_address_ref, r.recipient_address
       FROM notification_delivery_plans p
       JOIN delivery_plan_recipients r ON r.plan_id = p.id
         AND r.status = '${DeliveryPlanRecipientStatus.FAILED}' AND r.is_retryable = true
       WHERE p.id IN (SELECT id FROM plans)`,
      [maxRetryGenerations],
    );
    return rows;
  }

  async markJobScheduled(em: EntityManager, planId: string): Promise<boolean> {
    const rows: AffectedRow[] = await em.execute(
      `UPDATE notification_delivery_plans
       SET job_scheduled_at = NOW()
       WHERE id = ?
         AND status IN ('${DeliveryPlanStatus.READY}', '${DeliveryPlanStatus.RETRYING}')
         AND cancel_requested = false
         AND job_scheduled_at IS NULL
       RETURNING id`,
      [planId],
    );
    return rows.length > 0;
  }

  // ═══════════════════════════════════════════════════════════════════
  //  Reconciler: Recovery Transitions — (raw SQL + 사후 검증)
  // ═══════════════════════════════════════════════════════════════════

  /**
   * Stuck CLAIMED → READY/CANCELED (배치 복구)
   */
  async recoverStuckClaimed(em: EntityManager): Promise<StuckClaimedRow[]> {
    const rows: StuckClaimedRow[] = await em.execute(
      `UPDATE notification_delivery_plans
       SET status = CASE
             WHEN cancel_requested = true THEN '${DeliveryPlanStatus.CANCELED}'::text
             ELSE '${DeliveryPlanStatus.READY}'::text
           END,
           locked_by = NULL,
           locked_until = NULL,
           canceled_at = CASE WHEN cancel_requested = true THEN NOW() ELSE canceled_at END,
           updated_at = NOW()
       WHERE status = '${DeliveryPlanStatus.CLAIMED}'
         AND locked_until IS NOT NULL
         AND locked_until < NOW()
       RETURNING id, tenant_id, priority, status, cancel_requested`,
    );

    for (const row of rows) {
      if (row.cancel_requested) {
        assertTransition(DeliveryPlanStatus.CLAIMED, DeliveryPlanEvent.CANCEL, DeliveryPlanStatus.CANCELED, {
          cancelRequested: true,
          attemptNo: 0,
          maxAttempts: 1,
        });
      } else {
        assertTransition(DeliveryPlanStatus.CLAIMED, DeliveryPlanEvent.RECOVER_CLAIM, DeliveryPlanStatus.READY);
      }
    }

    return rows;
  }

  /**
   * Stuck SENDING → CANCELED/COMPLETED/RETRYING/FAILED_FINAL (통합 원자적 복구)
   */
  async recoverStuckSending(em: EntityManager, props: RecoverStuckSendingProps): Promise<RecoverStuckSendingResult | null> {
    const timeoutSeconds = String(NOTIFICATION_CONSTANTS.SENDING_TIMEOUT_SECONDS);
    const unknownOutcome = NOTIFICATION_ERROR_CODES.UNKNOWN_POST_PIVOT_OUTCOME;

    const rows: RecoverStuckSendingReturnRow[] = await em.execute(
      `WITH la AS (
         SELECT a.result, a.provider_message_id, a.http_status,
                a.error_code, a.error_message, a.worker_id
         FROM (SELECT 1) d
         LEFT JOIN LATERAL (
           SELECT result, provider_message_id, http_status,
                  error_code, error_message, worker_id
           FROM notification_delivery_attempts
           WHERE plan_id = ?
           ORDER BY attempt_no DESC, created_at DESC
           LIMIT 1
         ) a ON TRUE
       ),
       cnt AS (
         SELECT
           COUNT(*) FILTER (WHERE r.status = '${DeliveryPlanRecipientStatus.SENT}') AS sent,
           COUNT(*) FILTER (WHERE r.status = '${DeliveryPlanRecipientStatus.FAILED}') AS failed
         FROM delivery_plan_recipients r
         WHERE r.plan_id = ?
       )
       UPDATE notification_delivery_plans p
       SET status = CASE
             WHEN p.cancel_requested = true
               THEN '${DeliveryPlanStatus.CANCELED}'::text
             WHEN la.result = '${AttemptResult.SUCCESS}'
               THEN '${DeliveryPlanStatus.COMPLETED}'::text
             WHEN la.result = '${AttemptResult.RETRYABLE_ERROR}'
               AND p.attempt_no >= p.max_attempts
               THEN '${DeliveryPlanStatus.FAILED_FINAL}'::text
             WHEN la.result = '${AttemptResult.RETRYABLE_ERROR}'
               THEN '${DeliveryPlanStatus.RETRYING}'::text
             WHEN la.result = '${AttemptResult.NON_RETRYABLE_ERROR}'
               THEN '${DeliveryPlanStatus.FAILED_FINAL}'::text
             ELSE '${DeliveryPlanStatus.FAILED_FINAL}'::text
           END,
           canceled_at = CASE
             WHEN p.cancel_requested = true THEN NOW()
             ELSE p.canceled_at
           END,
           completed_at = CASE
             WHEN p.cancel_requested = false
               AND la.result = '${AttemptResult.SUCCESS}'
               THEN NOW()
             ELSE p.completed_at
           END,
           retry_at = CASE
             WHEN p.cancel_requested = false
               AND la.result = '${AttemptResult.RETRYABLE_ERROR}'
               AND p.attempt_no < p.max_attempts
               THEN ?
             ELSE p.retry_at
           END,
           success_count = CASE
             WHEN p.cancel_requested = false
               AND la.result = '${AttemptResult.SUCCESS}'
               THEN cnt.sent
             ELSE p.success_count
           END,
           failure_count = CASE
             WHEN p.cancel_requested = false
               AND la.result = '${AttemptResult.SUCCESS}'
               THEN cnt.failed
             ELSE p.failure_count
           END,
           last_error_code = CASE
             WHEN p.cancel_requested = true THEN p.last_error_code
             WHEN la.result = '${AttemptResult.SUCCESS}'
               THEN p.last_error_code
             WHEN la.result IN ('${AttemptResult.RETRYABLE_ERROR}', '${AttemptResult.NON_RETRYABLE_ERROR}')
               THEN COALESCE(la.error_code, 'PROVIDER_ERROR')
             ELSE '${unknownOutcome}'
           END,
           last_error_message = CASE
             WHEN p.cancel_requested = true THEN p.last_error_message
             WHEN la.result = '${AttemptResult.SUCCESS}'
               THEN p.last_error_message
             WHEN la.result = '${AttemptResult.RETRYABLE_ERROR}'
               AND p.attempt_no >= p.max_attempts
               THEN COALESCE(la.error_message, 'Recovered by reconciler: max attempts exceeded despite retryable error')
             WHEN la.result = '${AttemptResult.RETRYABLE_ERROR}'
               THEN COALESCE(la.error_message, 'Recovered by reconciler: retryable send failure')
             WHEN la.result = '${AttemptResult.NON_RETRYABLE_ERROR}'
               THEN COALESCE(la.error_message, 'Recovered by reconciler: non-retryable send failure')
             ELSE 'Recovered by reconciler: Attempt result is null or missing'
           END,
           locked_by = NULL,
           locked_until = NULL,
           updated_at = NOW()
       FROM la, cnt
       WHERE p.id = ?
         AND p.status = '${DeliveryPlanStatus.SENDING}'
         AND (
           (p.sending_at IS NOT NULL AND p.sending_at < NOW() - INTERVAL '${timeoutSeconds} seconds')
           OR (p.sending_at IS NULL AND p.updated_at < NOW() - INTERVAL '${timeoutSeconds} seconds')
         )
       RETURNING p.id, p.status, p.tenant_id, p.priority, p.attempt_no, p.max_attempts,
                 la.result AS attempt_result,
                 la.provider_message_id AS attempt_provider_message_id,
                 la.worker_id AS attempt_worker_id,
                 p.success_count, p.failure_count`,
      [props.planId, props.planId, props.retryAt, props.planId],
    );

    if (rows.length === 0) {
      return null;
    }

    const row = rows[0];
    this.assertRecoverySendingTransition(row.status, row.attempt_no, row.max_attempts);

    return {
      planId: row.id,
      toStatus: row.status,
      tenantId: row.tenant_id,
      priority: row.priority,
      attemptNo: row.attempt_no,
      attemptResult: row.attempt_result,
      attemptProviderMessageId: row.attempt_provider_message_id,
      attemptWorkerId: row.attempt_worker_id,
      successCount: row.success_count,
      failureCount: row.failure_count,
    };
  }

  private assertRecoverySendingTransition(toStatus: DeliveryPlanStatus, attemptNo: number, maxAttempts: number): void {
    switch (toStatus) {
      case DeliveryPlanStatus.CANCELED:
        assertTransition(DeliveryPlanStatus.SENDING, DeliveryPlanEvent.CANCEL, DeliveryPlanStatus.CANCELED, {
          cancelRequested: true,
          attemptNo,
          maxAttempts,
        });
        break;
      case DeliveryPlanStatus.COMPLETED:
        assertTransition(DeliveryPlanStatus.SENDING, DeliveryPlanEvent.MARK_COMPLETED, DeliveryPlanStatus.COMPLETED);
        break;
      case DeliveryPlanStatus.RETRYING:
        assertTransition(DeliveryPlanStatus.SENDING, DeliveryPlanEvent.MARK_RETRYING, DeliveryPlanStatus.RETRYING, {
          cancelRequested: false,
          attemptNo,
          maxAttempts,
        });
        break;
      case DeliveryPlanStatus.FAILED_FINAL:
        assertTransition(DeliveryPlanStatus.SENDING, DeliveryPlanEvent.MARK_FAILED_FINAL, DeliveryPlanStatus.FAILED_FINAL);
        break;
      default:
        throw new InvalidDeliveryPlanTransitionException(`Unexpected recovery status: ${String(toStatus)}`);
    }
  }

  /**
   * 우선순위: TransactionContext (transactional fork) > RequestContext > injected EM
   *
   * @Transactional 스코프 내에서 호출 시 transactional fork EM을 반환하여,
   * raw SQL이 비즈니스 트랜잭션에 참여하도록 보장한다.
   */
  private getEntityManager(): EntityManager {
    return (
      (TransactionContext.getEntityManager() as EntityManager | undefined) ??
      (RequestContext.getEntityManager() as EntityManager | undefined) ??
      this.em
    );
  }
}

// ─── Internal Types ─────────────────────────────────────────────────

interface AffectedRow {
  id: string;
}
