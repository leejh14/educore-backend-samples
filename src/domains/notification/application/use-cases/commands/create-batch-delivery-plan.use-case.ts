import { TransactionPropagation } from '@mikro-orm/core';
import { Transactional } from '@mikro-orm/decorators/legacy';
import { EntityManager } from '@mikro-orm/postgresql';
import { Inject, Injectable, Logger } from '@nestjs/common';

import type { CreateBatchDeliveryPlanInputDto } from '@domains/notification/application/dto/inputs/create-batch-delivery-plan.input.dto';
import type { CreateBatchDeliveryPlanOutputDto } from '@domains/notification/application/dto/outputs/create-batch-delivery-plan.output.dto';
import { DeliveryPlan } from '@domains/notification/domain/aggregates/delivery-plan.aggregate';
import {
  DELIVERY_JOB_SCHEDULER_SERVICE,
  DELIVERY_PLAN_RECIPIENT_REPOSITORY,
  DELIVERY_PLAN_REPOSITORY,
} from '@domains/notification/domain/constants';
import { DeliveryPlanRecipient } from '@domains/notification/domain/entities/delivery-plan-recipient.entity';
import type { IDeliveryPlanRecipientRepository } from '@domains/notification/domain/repositories/delivery-plan-recipient.repository.interface';
import type { IDeliveryPlanRepository } from '@domains/notification/domain/repositories/delivery-plan.repository.interface';
import type { ICreateBatchDeliveryPlanService } from '@domains/notification/domain/services/create-batch-delivery-plan.service.interface';
import type { IDeliveryJobSchedulerService } from '@domains/notification/domain/services/delivery-job-scheduler.service.interface';

/**
 * 배치 DeliveryPlan + Recipients 생성 UseCase
 *
 * Transactional Outbox 패턴: DeliveryPlan, DeliveryPlanRecipients, Graphile Worker job을
 * 원자적으로 생성한다.
 *
 * REQUIRED 전파로 호출자의 트랜잭션에 참여한다.
 * - ProcessDeliveryChunkUseCase에서 호출: 외부 REQUIRES_NEW TX에 참여 → Notification과 동일 TX
 * - DeliveryReconciler에서 호출: 기존 TX 없음 → 자동으로 새 TX 생성
 */
@Injectable()
export class CreateBatchDeliveryPlanUseCase implements ICreateBatchDeliveryPlanService {
  private readonly logger = new Logger(CreateBatchDeliveryPlanUseCase.name);

  constructor(
    private readonly em: EntityManager,
    @Inject(DELIVERY_PLAN_REPOSITORY)
    private readonly deliveryPlanRepo: IDeliveryPlanRepository,
    @Inject(DELIVERY_PLAN_RECIPIENT_REPOSITORY)
    private readonly recipientRepo: IDeliveryPlanRecipientRepository,
    @Inject(DELIVERY_JOB_SCHEDULER_SERVICE)
    private readonly jobSchedulerService: IDeliveryJobSchedulerService,
  ) {}

  @Transactional({ propagation: TransactionPropagation.REQUIRED })
  async execute(input: CreateBatchDeliveryPlanInputDto): Promise<CreateBatchDeliveryPlanOutputDto> {
    const plan = DeliveryPlan.create({
      channel: input.channel,
      provider: input.provider,
      templateKey: input.templateKey,
      templateVersion: null,
      scheduleKey: input.scheduleKey,
      payload: input.payload,
      meta: input.meta,
      anchorAt: input.anchorAt,
      dueAt: input.dueAt,
      recipientCount: input.recipients.length,
      maxAttempts: input.maxAttempts,
      priority: input.priority,
    });

    await this.deliveryPlanRepo.save(plan);

    const recipients = input.recipients.map((r) =>
      DeliveryPlanRecipient.create({
        planId: plan.id,
        notificationId: r.notificationId,
        recipientId: r.recipientId,
        recipientAddressRef: r.recipientAddressRef,
        recipientAddress: r.recipientAddress,
      }),
    );

    await this.recipientRepo.bulkSave(recipients);

    await this.jobSchedulerService.scheduleDispatch({
      deliveryPlanId: plan.id,
      runAt: plan.dueAt,
      priority: plan.priority,
    });

    plan.markJobScheduled();
    await this.deliveryPlanRepo.save(plan);

    this.logger.debug(`Created batch plan: planId=${plan.id}, channel=${input.channel}, recipients=${String(input.recipients.length)}`);

    return {
      deliveryPlanId: plan.id,
      recipientCount: input.recipients.length,
    };
  }
}
