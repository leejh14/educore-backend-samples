import { TransactionPropagation } from '@mikro-orm/core';
import { Transactional } from '@mikro-orm/decorators/legacy';
import { EntityManager } from '@mikro-orm/postgresql';
import { Inject, Injectable, Logger } from '@nestjs/common';

import type { FinalizeDeliveryCompletedInputDto } from '@domains/notification/application/dto/inputs/finalize-delivery-completed.input.dto';
import { DELIVERY_PLAN_TRANSITION_SERVICE } from '@domains/notification/domain/constants';
import type { IDeliveryPlanTransitionService } from '@domains/notification/domain/services/delivery-plan-transition.service.interface';

@Injectable()
export class FinalizeDeliveryCompletedUseCase {
  private readonly logger = new Logger(FinalizeDeliveryCompletedUseCase.name);

  constructor(
    private readonly em: EntityManager,
    @Inject(DELIVERY_PLAN_TRANSITION_SERVICE)
    private readonly transitionService: IDeliveryPlanTransitionService,
  ) {}

  @Transactional({ propagation: TransactionPropagation.REQUIRES_NEW })
  async execute(input: FinalizeDeliveryCompletedInputDto): Promise<void> {
    const isCompleted = await this.transitionService.transitionToCompleted({
      planId: input.planId,
      workerId: input.workerId,
      successCount: input.successCount,
      failureCount: input.failureCount,
    });

    if (!isCompleted) {
      this.logger.warn(`Ownership lost at COMPLETED mark: planId=${input.planId}`);
    }
  }
}
