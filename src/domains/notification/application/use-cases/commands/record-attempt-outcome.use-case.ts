import { TransactionPropagation } from '@mikro-orm/core';
import { Transactional } from '@mikro-orm/decorators/legacy';
import { EntityManager } from '@mikro-orm/postgresql';
import { Inject, Injectable } from '@nestjs/common';

import type { RecordAttemptOutcomeInputDto } from '@domains/notification/application/dto/inputs/record-attempt-outcome.input.dto';
import { DELIVERY_ATTEMPT_REPOSITORY } from '@domains/notification/domain/constants';
import type { IDeliveryAttemptRepository } from '@domains/notification/domain/repositories/delivery-attempt.repository.interface';

@Injectable()
export class RecordAttemptOutcomeUseCase {
  constructor(
    private readonly em: EntityManager,
    @Inject(DELIVERY_ATTEMPT_REPOSITORY)
    private readonly deliveryAttemptRepository: IDeliveryAttemptRepository,
  ) {}

  @Transactional({ propagation: TransactionPropagation.REQUIRES_NEW })
  async execute(input: RecordAttemptOutcomeInputDto): Promise<void> {
    await this.deliveryAttemptRepository.updateResult(input.attemptId, {
      result: input.result,
      providerMessageId: input.providerMessageId,
      httpStatus: input.httpStatus,
      responsePayload: input.responsePayload,
      latencyMs: input.latencyMs,
      errorCode: input.errorCode,
      errorMessage: input.errorMessage,
      errorCategory: input.errorCategory,
    });
  }
}
