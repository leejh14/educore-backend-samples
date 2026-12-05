import { TransactionPropagation } from '@mikro-orm/core';
import { Transactional } from '@mikro-orm/decorators/legacy';
import { EntityManager } from '@mikro-orm/postgresql';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { isNullish } from 'remeda';

import type { PrepareDeliveryDispatchInputDto } from '@domains/notification/application/dto/inputs/prepare-delivery-dispatch.input.dto';
import type { PrepareDeliveryDispatchOutputDto } from '@domains/notification/application/dto/outputs/prepare-delivery-dispatch.output.dto';
import { DELIVERY_ATTEMPT_REPOSITORY, DELIVERY_PLAN_TRANSITION_SERVICE } from '@domains/notification/domain/constants';
import type { IDeliveryAttemptRepository } from '@domains/notification/domain/repositories/delivery-attempt.repository.interface';
import type {
  DeliveryPlanClaim,
  IDeliveryPlanTransitionService,
} from '@domains/notification/domain/services/delivery-plan-transition.service.interface';

@Injectable()
export class PrepareDeliveryDispatchUseCase {
  private readonly logger = new Logger(PrepareDeliveryDispatchUseCase.name);

  constructor(
    private readonly em: EntityManager,
    @Inject(DELIVERY_PLAN_TRANSITION_SERVICE)
    private readonly transitionService: IDeliveryPlanTransitionService,
    @Inject(DELIVERY_ATTEMPT_REPOSITORY)
    private readonly deliveryAttemptRepository: IDeliveryAttemptRepository,
  ) {}

  @Transactional({ propagation: TransactionPropagation.REQUIRES_NEW })
  async execute(input: PrepareDeliveryDispatchInputDto): Promise<PrepareDeliveryDispatchOutputDto | null> {
    const claimed = await this.transitionService.atomicClaim(input.deliveryPlanId, input.workerId);

    if (isNullish(claimed)) {
      this.logger.debug(`Claim failed (NOOP): planId=${input.deliveryPlanId}`);
      return null;
    }

    if (claimed.cancelRequested) {
      await this.handleCancelRequested(input, claimed);
      return null;
    }

    return this.claimAndCreateAttempt(input, claimed);
  }

  private async handleCancelRequested(input: PrepareDeliveryDispatchInputDto, claimed: DeliveryPlanClaim): Promise<void> {
    const isCanceled = await this.transitionService.transitionToCanceled({
      planId: claimed.id,
      workerId: input.workerId,
    });

    if (!isCanceled) {
      this.logger.warn(`Cancel transition failed (ownership lost): planId=${input.deliveryPlanId}`);
    }
  }

  private async claimAndCreateAttempt(
    input: PrepareDeliveryDispatchInputDto,
    claimed: DeliveryPlanClaim,
  ): Promise<PrepareDeliveryDispatchOutputDto | null> {
    const currentAttemptNo = claimed.attemptNo + 1;
    const isStillOwned = await this.transitionService.transitionToSending({
      planId: input.deliveryPlanId,
      workerId: input.workerId,
    });

    if (!isStillOwned) {
      this.logger.warn(`Ownership lost before SENDING: planId=${input.deliveryPlanId}, workerId=${input.workerId}`);
      return null;
    }

    const attemptId = await this.deliveryAttemptRepository.save({
      planId: claimed.id,
      attemptNo: currentAttemptNo,
      workerId: input.workerId,
      provider: claimed.provider,
      channel: claimed.channel,
      requestPayload: claimed.payload,
    });

    return { claimed, attemptId, currentAttemptNo };
  }
}
