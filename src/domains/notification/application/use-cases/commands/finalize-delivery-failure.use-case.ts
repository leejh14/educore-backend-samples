import { TransactionPropagation } from '@mikro-orm/core';
import { Transactional } from '@mikro-orm/decorators/legacy';
import { EntityManager } from '@mikro-orm/postgresql';
import { Inject, Injectable, Logger } from '@nestjs/common';

import type { FinalizeDeliveryFailureInputDto } from '@domains/notification/application/dto/inputs/finalize-delivery-failure.input.dto';
import { DELIVERY_JOB_SCHEDULER_SERVICE, DELIVERY_PLAN_TRANSITION_SERVICE } from '@domains/notification/domain/constants';
import type { IDeliveryJobSchedulerService } from '@domains/notification/domain/services/delivery-job-scheduler.service.interface';
import type { IDeliveryPlanTransitionService } from '@domains/notification/domain/services/delivery-plan-transition.service.interface';

@Injectable()
export class FinalizeDeliveryFailureUseCase {
  private readonly logger = new Logger(FinalizeDeliveryFailureUseCase.name);

  constructor(
    private readonly em: EntityManager,
    @Inject(DELIVERY_PLAN_TRANSITION_SERVICE)
    private readonly transitionService: IDeliveryPlanTransitionService,
    @Inject(DELIVERY_JOB_SCHEDULER_SERVICE)
    private readonly jobSchedulerService: IDeliveryJobSchedulerService,
  ) {}

  @Transactional({ propagation: TransactionPropagation.REQUIRES_NEW })
  async execute(input: FinalizeDeliveryFailureInputDto): Promise<void> {
    if (input.isRetryable) {
      await this.handleRetry(input);
      return;
    }

    await this.handlePermanentFailure(input);
  }

  private async handleRetry(input: FinalizeDeliveryFailureInputDto): Promise<void> {
    const { isTransitioned, retryAt } = await this.transitionService.transitionToRetrying({
      planId: input.deliveryPlanId,
      workerId: input.workerId,
      errorCode: input.errorCode,
      errorMessage: input.errorMessage,
    });

    if (isTransitioned && retryAt !== null) {
      await this.jobSchedulerService.scheduleDispatch({
        deliveryPlanId: input.deliveryPlanId,
        runAt: retryAt,
      });
    } else if (!isTransitioned) {
      this.logger.warn(`Ownership lost at RETRYING mark: planId=${input.deliveryPlanId}`);
    }
  }

  private async handlePermanentFailure(input: FinalizeDeliveryFailureInputDto): Promise<void> {
    const isFailedMarked = await this.transitionService.transitionToFailedFinal({
      planId: input.deliveryPlanId,
      workerId: input.workerId,
      errorCode: input.errorCode,
      errorMessage: input.errorMessage,
    });

    if (!isFailedMarked) {
      this.logger.warn(`Ownership lost at FAILED_FINAL mark: planId=${input.deliveryPlanId}`);
    }
  }
}
