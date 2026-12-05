import { performance } from 'node:perf_hooks';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { DateTime } from 'luxon';
import { v7 as uuidv7 } from 'uuid';

import type { ICourseAbsenceContextAcl } from '@domains/notification/application/acl/course-absence-context.acl.interface';
import { COURSE_ABSENCE_CONTEXT_ACL } from '@domains/notification/application/constants';
import type { DispatchDeliveryPlanInputDto } from '@domains/notification/application/dto/inputs/dispatch-delivery-plan.input.dto';
import type { RecordDeliveryPlanOutcomeInput } from '@domains/notification/application/dto/inputs/record-delivery-plan-outcome.input.dto';
import type { FailureContext } from '@domains/notification/application/dto/internals/failure-context';
import { NotificationContentResolverService } from '@domains/notification/application/services/notification-content-resolver.service';
import { CreateBatchDeliveryPlanUseCase } from '@domains/notification/application/use-cases/commands/create-batch-delivery-plan.use-case';
import { CreateCourseAbsenceSmsPlanUseCase } from '@domains/notification/application/use-cases/commands/create-course-absence-sms-plan.use-case';
import { FinalizeDeliveryCompletedUseCase } from '@domains/notification/application/use-cases/commands/finalize-delivery-completed.use-case';
import { FinalizeDeliveryFailureUseCase } from '@domains/notification/application/use-cases/commands/finalize-delivery-failure.use-case';
import { PrepareDeliveryDispatchUseCase } from '@domains/notification/application/use-cases/commands/prepare-delivery-dispatch.use-case';
import { RecordAttemptOutcomeUseCase } from '@domains/notification/application/use-cases/commands/record-attempt-outcome.use-case';
import { RecordDeliveryPlanOutcomeUseCase } from '@domains/notification/application/use-cases/commands/record-delivery-plan-outcome.use-case';
import { RETRY_GENERATION_META_KEY, SOURCE_PLAN_META_KEY } from '@domains/notification/domain/constants';
import {
  NOTIFICATION_CONSTANTS,
  COURSE_ABSENCE_SMS_MAX_RETRY_GENERATIONS,
  NOTIFICATION_PROVIDER_SERVICE,
  NOTIFICATION_REPOSITORY,
  DELIVERY_PLAN_RECIPIENT_REPOSITORY,
} from '@domains/notification/domain/constants';
import { AttemptResult } from '@domains/notification/domain/enums/attempt-result.enum';
import { ChannelType } from '@domains/notification/domain/enums/channel-type.enum';
import { DeliveryPlanRecipientStatus } from '@domains/notification/domain/enums/delivery-plan-recipient-status.enum';
import { NonRetryableSendException } from '@domains/notification/domain/exceptions/non-retryable-send.exception';
import type {
  IDeliveryPlanRecipientRepository,
  RecipientStatusUpdate,
} from '@domains/notification/domain/repositories/delivery-plan-recipient.repository.interface';
import type { INotificationRepository } from '@domains/notification/domain/repositories/notification.repository.interface';
import type {
  DeliveryPlanClaim,
  DeliveryPlanClaimRecipient,
} from '@domains/notification/domain/services/delivery-plan-transition.service.interface';
import type { IDispatchDeliveryPlanService } from '@domains/notification/domain/services/dispatch-delivery-plan.service.interface';
import type { INotificationProviderService } from '@domains/notification/domain/services/notification-provider.service.interface';

const INVALID_ABSENCE_METADATA_MESSAGE = '결석 제한 문자 발송의 원인 식별자가 유효하지 않습니다.';
const MAX_RETRY_GENERATIONS = 1;
const RETRY_PLAN_BASE_DELAY_SECONDS = NOTIFICATION_CONSTANTS.RETRY_BASE_SECONDS;
const RETRY_PLAN_MAX_DELAY_SECONDS = NOTIFICATION_CONSTANTS.RETRY_MAX_BACKOFF_SECONDS;

interface RecipientSendResult {
  recipientPlanRecipientId: string;
  recipient: DeliveryPlanClaimRecipient;
  success: boolean;
  providerMessageId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  isRetryable: boolean;
}

/**
 * 결석 문자는 수신자와 계획 상태가 어긋나지 않도록 공용 Command로 결과를 원자 반영한다.
 * 일반 알림은 기존 단계별 처리 경로를 유지하여 이번 변경의 적용 범위를 제한한다.
 */
@Injectable()
export class DispatchDeliveryPlanUseCase implements IDispatchDeliveryPlanService {
  private readonly logger = new Logger(DispatchDeliveryPlanUseCase.name);
  private readonly workerId = `worker-${uuidv7()}`;

  constructor(
    @Inject(COURSE_ABSENCE_CONTEXT_ACL) private readonly courseAbsence: ICourseAbsenceContextAcl,
    private readonly recordDeliveryPlanOutcome: RecordDeliveryPlanOutcomeUseCase,
    private readonly createCourseAbsenceSmsPlan: CreateCourseAbsenceSmsPlanUseCase,
    private readonly prepareDeliveryDispatchUseCase: PrepareDeliveryDispatchUseCase,
    private readonly recordAttemptOutcomeUseCase: RecordAttemptOutcomeUseCase,
    private readonly finalizeDeliveryCompletedUseCase: FinalizeDeliveryCompletedUseCase,
    private readonly finalizeDeliveryFailureUseCase: FinalizeDeliveryFailureUseCase,
    private readonly createBatchDeliveryPlanUseCase: CreateBatchDeliveryPlanUseCase,
    @Inject(NOTIFICATION_PROVIDER_SERVICE)
    private readonly notificationProviderService: INotificationProviderService,
    private readonly contentResolver: NotificationContentResolverService,
    @Inject(DELIVERY_PLAN_RECIPIENT_REPOSITORY)
    private readonly recipientRepo: IDeliveryPlanRecipientRepository,
    @Inject(NOTIFICATION_REPOSITORY)
    private readonly notificationRepo: INotificationRepository,
  ) {}

  async execute(input: DispatchDeliveryPlanInputDto): Promise<void> {
    const prepared = await this.prepareDeliveryDispatchUseCase.execute({
      deliveryPlanId: input.deliveryPlanId,
      workerId: this.workerId,
    });

    if (prepared === null) {
      return;
    }

    const { claimed, attemptId, currentAttemptNo } = prepared;

    if (claimed.channel === ChannelType.SMS && claimed.meta?.courseAbsence !== undefined) {
      await this.createCourseAbsenceSmsDispatch({ claimed, attemptId, currentAttemptNo });
      return;
    }

    if (claimed.recipients.length === 0) {
      this.logger.warn(`No pending recipients for plan=${input.deliveryPlanId}`);
      await this.finalizeDeliveryCompletedUseCase.execute({
        planId: input.deliveryPlanId,
        workerId: this.workerId,
        successCount: 0,
        failureCount: 0,
      });
      return;
    }

    const startedAt = performance.now();
    let subject: string | null = null;
    let body = '';
    let recipientResults: RecipientSendResult[];

    try {
      ({ subject, body } = await this.resolveContent(claimed));
      recipientResults = await this.sendBatchToRecipients(claimed, subject, body);
    } catch (error: unknown) {
      const failure = this.toFailureContext(error, currentAttemptNo, claimed.maxAttempts);
      const latencyMs = Math.round(performance.now() - startedAt);

      await this.recordAttemptOutcomeUseCase.execute({
        attemptId,
        result: failure.attemptResult,
        providerMessageId: null,
        httpStatus: null,
        responsePayload: null,
        latencyMs,
        errorCode: failure.errorCode,
        errorMessage: failure.errorMessage,
        errorCategory: failure.errorCategory,
      });

      await this.finalizeDeliveryFailureUseCase.execute({
        deliveryPlanId: input.deliveryPlanId,
        workerId: this.workerId,
        isRetryable: failure.isRetryable,
        errorCode: failure.errorCode,
        errorMessage: failure.errorMessage,
      });

      if (!failure.isRetryable) {
        try {
          const updated = await this.recipientRepo.bulkFailPendingByPlanId(
            input.deliveryPlanId,
            failure.errorCode,
            failure.errorMessage ?? '',
          );
          if (updated > 0) {
            this.logger.debug(`Marked ${String(updated)} PENDING recipients as FAILED for plan=${input.deliveryPlanId}`);
          }
        } catch (innerError: unknown) {
          const message = innerError instanceof Error ? innerError.message : String(innerError);
          this.logger.error(`Failed to mark recipients as FAILED for plan=${input.deliveryPlanId}: ${message}`);
        }
      }

      return;
    }

    const latencyMs = Math.round(performance.now() - startedAt);
    const successCount = recipientResults.filter((r) => r.success).length;
    const failureCount = recipientResults.filter((r) => !r.success).length;

    await this.recordAttemptOutcomeUseCase.execute({
      attemptId,
      result: failureCount === recipientResults.length ? AttemptResult.NON_RETRYABLE_ERROR : AttemptResult.SUCCESS,
      providerMessageId: null,
      httpStatus: null,
      responsePayload: { recipientResults: recipientResults.length, successCount, failureCount },
      latencyMs,
      errorCode: null,
      errorMessage: null,
      errorCategory: null,
    });

    await this.updateRecipientStatuses(recipientResults);
    await this.updateNotificationContentIfInApp(claimed, subject, body);
    await this.markNotificationsAsDoneIfInApp(claimed);

    await this.finalizeDeliveryCompletedUseCase.execute({
      planId: input.deliveryPlanId,
      workerId: this.workerId,
      successCount,
      failureCount,
    });

    await this.createRetryPlanForFailedRecipients(claimed, recipientResults);
  }

  private async createCourseAbsenceSmsDispatch(input: {
    readonly claimed: DeliveryPlanClaim;
    readonly attemptId: string;
    readonly currentAttemptNo: number;
  }): Promise<void> {
    const { claimed, attemptId, currentAttemptNo } = input;
    const startedAt = performance.now();
    let recipients: RecipientSendResult[] = [];
    let result = AttemptResult.SUCCESS;
    let errorCode: string | null = null;
    let errorMessage: string | null = null;
    try {
      const absence = claimed.meta?.courseAbsence;
      if (
        absence === null ||
        typeof absence !== 'object' ||
        !('sourceRecordId' in absence) ||
        typeof absence.sourceRecordId !== 'string' ||
        !('membershipId' in absence) ||
        typeof absence.membershipId !== 'string' ||
        !('notificationId' in absence) ||
        typeof absence.notificationId !== 'string' ||
        !('courseId' in absence) ||
        typeof absence.courseId !== 'string' ||
        !('effectiveExpiresAt' in absence) ||
        typeof absence.effectiveExpiresAt !== 'string'
      ) {
        throw new NonRetryableSendException(INVALID_ABSENCE_METADATA_MESSAGE);
      }
      const eligibility = await this.courseAbsence.getSmsEligibility({
        recordId: absence.sourceRecordId,
        membershipId: absence.membershipId,
      });
      if (!eligibility.isEligible) {
        result = AttemptResult.CANCELED_BEFORE_SEND;
      } else if (claimed.recipients.length > 0) {
        const { subject, body } = await this.resolveContent(claimed);
        recipients = await this.sendBatchToRecipients(claimed, subject, body);
      }
    } catch (error: unknown) {
      const failure = this.toFailureContext(error, currentAttemptNo, claimed.maxAttempts);
      result = failure.attemptResult;
      errorCode = failure.errorCode;
      errorMessage = failure.errorMessage;
    }
    const hasRetryBudget = this.getRetryGeneration(claimed.meta) < COURSE_ABSENCE_SMS_MAX_RETRY_GENERATIONS;
    const outcome: RecordDeliveryPlanOutcomeInput = {
      planId: claimed.id,
      workerId: this.workerId,
      attemptId,
      attemptNo: currentAttemptNo,
      result,
      latencyMs: Math.round(performance.now() - startedAt),
      errorCode,
      errorMessage,
      recipients: recipients.map((recipient) => ({
        recipientId: recipient.recipientPlanRecipientId,
        isSuccessful: recipient.success,
        providerMessageId: recipient.providerMessageId,
        errorCode: recipient.errorCode,
        errorMessage: recipient.errorMessage,
        isRetryable: recipient.isRetryable && hasRetryBudget,
      })),
    };
    const recorded = await this.recordDeliveryPlanOutcome.execute(outcome);
    if (!recorded.isRecorded || result !== AttemptResult.SUCCESS) return;
    await this.createRetryPlanForFailedRecipients(claimed, recipients);
  }

  /**
   * Phase 2: sendBatch 배치 발송
   */
  private async sendBatchToRecipients(claimed: DeliveryPlanClaim, subject: string | null, body: string): Promise<RecipientSendResult[]> {
    const recipientMap = new Map(claimed.recipients.map((r) => [r.recipientPlanRecipientId, r]));

    const batchResult = await this.notificationProviderService.sendBatch({
      provider: claimed.provider,
      channel: claimed.channel,
      recipients: claimed.recipients.map((r) => ({
        recipientId: r.recipientPlanRecipientId,
        address: r.recipientAddress,
      })),
      subject,
      body,
      templateCode: claimed.templateKey,
    });

    const results: RecipientSendResult[] = [];
    for (const r of batchResult.results) {
      const recipient = recipientMap.get(r.recipientId);
      if (!recipient) {
        this.logger.warn(`sendBatch returned unknown recipientId=${r.recipientId}, planId=${claimed.id} — skipping`);
        continue;
      }
      results.push({
        recipientPlanRecipientId: r.recipientId,
        recipient,
        success: r.success,
        providerMessageId: r.providerMessageId,
        errorCode: r.errorCode,
        errorMessage: r.errorMessage,
        isRetryable: r.isRetryable,
      });
    }
    return results;
  }

  private async updateNotificationContentIfInApp(claimed: DeliveryPlanClaim, subject: string | null, body: string): Promise<void> {
    if (claimed.channel !== ChannelType.IN_APP) {
      return;
    }

    const notificationIds = claimed.recipients.map((r) => r.notificationId);
    if (notificationIds.length === 0) {
      return;
    }

    const title = subject;
    const renderedBody = body || null;

    if (title === null && renderedBody === null) {
      return;
    }

    try {
      const updated = await this.notificationRepo.bulkUpdateContent(notificationIds, title, renderedBody);
      this.logger.debug(`Updated content for ${String(updated)} notifications, plan=${claimed.id}`);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Failed to update notification content for plan=${claimed.id}: ${message}`);
    }
  }

  private async markNotificationsAsDoneIfInApp(claimed: DeliveryPlanClaim): Promise<void> {
    if (claimed.channel !== ChannelType.IN_APP) {
      return;
    }

    const notificationIds = claimed.recipients.map((r) => r.notificationId);
    if (notificationIds.length === 0) {
      return;
    }

    try {
      const updated = await this.notificationRepo.markAsDoneByIds(notificationIds);
      this.logger.debug(`Marked ${String(updated)} notifications as DONE for IN_APP plan=${claimed.id}`);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Failed to mark notifications as DONE for plan=${claimed.id}: ${message}`);
    }
  }

  private async updateRecipientStatuses(results: RecipientSendResult[]): Promise<void> {
    const updates: RecipientStatusUpdate[] = results.map((r) => ({
      recipientId: r.recipientPlanRecipientId,
      status: r.success ? DeliveryPlanRecipientStatus.SENT : DeliveryPlanRecipientStatus.FAILED,
      providerMessageId: r.providerMessageId,
      errorCode: r.errorCode,
      errorMessage: r.errorMessage,
      isRetryable: r.success ? null : r.isRetryable,
    }));

    try {
      await this.recipientRepo.bulkUpdateStatuses(updates);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Failed to bulk update recipient statuses (${String(updates.length)} recipients): ${message}`);
    }
  }

  /**
   * Phase 4 추가: retryable 실패 수신자로 새 retry plan 생성
   */
  private async createRetryPlanForFailedRecipients(claimed: DeliveryPlanClaim, results: RecipientSendResult[]): Promise<void> {
    const retryableFailures = results.filter((r) => !r.success && r.isRetryable);
    if (retryableFailures.length === 0) {
      return;
    }

    const currentGeneration = this.getRetryGeneration(claimed.meta);
    let maxRetryGenerations = MAX_RETRY_GENERATIONS;
    if (claimed.meta?.courseAbsence !== undefined) maxRetryGenerations = COURSE_ABSENCE_SMS_MAX_RETRY_GENERATIONS;
    if (currentGeneration >= maxRetryGenerations) {
      this.logger.warn(
        `Retry generation limit reached (${String(maxRetryGenerations)}): planId=${claimed.id}, ` +
          `retryable failures=${String(retryableFailures.length)} will not be retried`,
      );
      return;
    }

    const nextGeneration = currentGeneration + 1;
    const retryMeta = this.buildRetryMeta(claimed.meta, nextGeneration, claimed.id);
    const retryDueAt = this.calculateRetryDueAt(nextGeneration);

    const absence = claimed.meta?.courseAbsence;
    if (
      absence !== null &&
      typeof absence === 'object' &&
      'notificationId' in absence &&
      typeof absence.notificationId === 'string' &&
      'sourceRecordId' in absence &&
      typeof absence.sourceRecordId === 'string' &&
      'courseId' in absence &&
      typeof absence.courseId === 'string' &&
      'effectiveExpiresAt' in absence &&
      typeof absence.effectiveExpiresAt === 'string'
    ) {
      await this.createCourseAbsenceSmsPlan.execute({
        notificationId: absence.notificationId,
        sourceRecordId: absence.sourceRecordId,
        courseId: absence.courseId,
        effectiveExpiresAt: absence.effectiveExpiresAt,
        scheduledAt: retryDueAt.toISOString(),
        scheduleKey: claimed.scheduleKey,
        deliveryGeneration: nextGeneration,
        sourceDeliveryPlanId: claimed.id,
      });
      return;
    }
    try {
      const retryPlan = await this.createBatchDeliveryPlanUseCase.execute({
        channel: claimed.channel,
        provider: claimed.provider,
        templateKey: claimed.templateKey,
        scheduleKey: claimed.scheduleKey,
        dueAt: retryDueAt,
        anchorAt: claimed.anchorAt,
        payload: claimed.payload,
        meta: retryMeta,
        maxAttempts: 1,
        priority: claimed.priority,
        recipients: retryableFailures.map((r) => ({
          notificationId: r.recipient.notificationId,
          recipientId: r.recipient.recipientId,
          recipientAddressRef: r.recipient.recipientAddressRef ?? null,
          recipientAddress: r.recipient.recipientAddress,
        })),
      });

      this.logger.log(
        `Created retry plan: retryPlanId=${retryPlan.deliveryPlanId}, generation=${String(nextGeneration)}, ` +
          `sourcePlanId=${claimed.id}, recipients=${String(retryableFailures.length)}, dueAt=${retryDueAt.toISOString()}`,
      );
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `Failed to create retry plan for planId=${claimed.id}, retryable failures=${String(retryableFailures.length)}: ${message}`,
      );
    }
  }

  private getRetryGeneration(meta: Record<string, unknown> | null): number {
    if (meta === null) {
      return 0;
    }
    const generation = meta[RETRY_GENERATION_META_KEY];
    return typeof generation === 'number' ? generation : 0;
  }

  private buildRetryMeta(
    originalMeta: Record<string, unknown> | null,
    nextGeneration: number,
    sourcePlanId: string,
  ): Record<string, unknown> {
    const base = originalMeta ?? {};
    const retryMeta: Record<string, unknown> = {};
    for (const key of Object.keys(base)) {
      retryMeta[key] = base[key];
    }
    retryMeta[RETRY_GENERATION_META_KEY] = nextGeneration;
    retryMeta[SOURCE_PLAN_META_KEY] = sourcePlanId;
    return retryMeta;
  }

  private calculateRetryDueAt(generation: number): Date {
    const delaySeconds = Math.min(RETRY_PLAN_BASE_DELAY_SECONDS * Math.pow(2, generation - 1), RETRY_PLAN_MAX_DELAY_SECONDS);
    return DateTime.utc().plus({ seconds: delaySeconds }).toJSDate();
  }

  private async resolveContent(claimed: DeliveryPlanClaim): Promise<{ subject: string | null; body: string }> {
    if (claimed.templateKey === null || claimed.payload === null) {
      throw new NonRetryableSendException(`Missing templateKey or payload for plan=${claimed.id}`);
    }

    try {
      const rendered = await this.contentResolver.getContent({
        templateKey: claimed.templateKey,
        channel: claimed.channel,
        variables: claimed.payload,
      });

      if (!rendered.body || rendered.body.trim() === '') {
        throw new NonRetryableSendException(`Rendered body is empty for plan=${claimed.id}, templateKey=${claimed.templateKey}`);
      }

      return {
        subject: rendered.subject ?? null,
        body: rendered.body,
      };
    } catch (error: unknown) {
      if (error instanceof NonRetryableSendException) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new NonRetryableSendException(`Template rendering failed: ${message}`);
    }
  }

  private toFailureContext(error: unknown, currentAttemptNo: number, maxAttempts: number): FailureContext {
    const errorMessage = error instanceof Error ? error.message : String(error);
    const isNonRetryableError = error instanceof NonRetryableSendException;
    const errorCode = isNonRetryableError ? error.code : 'PROVIDER_ERROR';
    const isRetryable = !isNonRetryableError && currentAttemptNo < maxAttempts;

    return {
      attemptResult: isRetryable ? AttemptResult.RETRYABLE_ERROR : AttemptResult.NON_RETRYABLE_ERROR,
      isRetryable,
      errorCode,
      errorMessage,
      errorCategory: isRetryable ? 'RETRYABLE' : 'NON_RETRYABLE',
    };
  }
}
