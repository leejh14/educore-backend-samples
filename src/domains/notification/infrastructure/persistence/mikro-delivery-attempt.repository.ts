import { EntityManager } from '@mikro-orm/postgresql';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';

import type {
  CreateDeliveryAttemptData,
  DeliveryAttemptData,
  IDeliveryAttemptRepository,
  UpdateDeliveryAttemptResultData,
} from '@domains/notification/domain/repositories/delivery-attempt.repository.interface';
import { DeliveryAttemptOrmEntity } from '@domains/notification/infrastructure/persistence/delivery-attempt.orm-entity';
import { ForbiddenException } from '@shared/exceptions/forbidden.exception';
import { TENANT_FILTER_NAME } from '@shared/infrastructure/filters/tenant.filter';

@Injectable()
export class MikroDeliveryAttemptRepository implements IDeliveryAttemptRepository {
  constructor(private readonly em: EntityManager) {}

  private getCurrentTenantId(): string {
    const params = this.em.getFilterParams<{ tenantId?: string }>(TENANT_FILTER_NAME);
    if (!params?.tenantId) {
      throw new ForbiddenException({ message: '테넌트 컨텍스트가 필요합니다.' });
    }
    return params.tenantId;
  }

  async findByPlanId(planId: string): Promise<DeliveryAttemptData[]> {
    const ormEntities = await this.em.find(DeliveryAttemptOrmEntity, { planId });
    return ormEntities.map((orm) => this.toData(orm));
  }

  async save(data: CreateDeliveryAttemptData): Promise<string> {
    const orm = new DeliveryAttemptOrmEntity();
    const id = uuidv7();
    const now = new Date();

    orm.id = id;
    orm.tenantId = this.getCurrentTenantId();
    orm.planId = data.planId;
    orm.attemptNo = data.attemptNo;
    orm.workerId = data.workerId;
    orm.provider = data.provider;
    orm.channel = data.channel;
    orm.startedAt = now;
    orm.finishedAt = null;
    orm.latencyMs = null;
    orm.result = null;
    orm.requestPayload = data.requestPayload;
    orm.responsePayload = null;
    orm.providerMessageId = null;
    orm.httpStatus = null;
    orm.errorCode = null;
    orm.errorMessage = null;
    orm.errorCategory = null;
    orm.traceId = null;
    orm.createdAt = now;
    orm.updatedAt = now;

    this.em.persist(orm);
    return id;
  }

  async updateResult(id: string, data: UpdateDeliveryAttemptResultData): Promise<void> {
    const orm = await this.em.findOne(DeliveryAttemptOrmEntity, { id });
    if (!orm) return;

    const now = new Date();
    orm.result = data.result;
    orm.providerMessageId = data.providerMessageId;
    orm.httpStatus = data.httpStatus;
    orm.responsePayload = data.responsePayload;
    orm.latencyMs = data.latencyMs;
    orm.errorCode = data.errorCode;
    orm.errorMessage = data.errorMessage;
    orm.errorCategory = data.errorCategory;
    orm.finishedAt = now;
    orm.updatedAt = now;
  }

  private toData(orm: DeliveryAttemptOrmEntity): DeliveryAttemptData {
    return {
      id: orm.id,
      planId: orm.planId,
      attemptNo: orm.attemptNo,
      workerId: orm.workerId,
      provider: orm.provider,
      channel: orm.channel,
      startedAt: orm.startedAt,
      finishedAt: orm.finishedAt,
      latencyMs: orm.latencyMs,
      result: orm.result,
      requestPayload: orm.requestPayload,
      responsePayload: orm.responsePayload,
      providerMessageId: orm.providerMessageId,
      httpStatus: orm.httpStatus,
      errorCode: orm.errorCode,
      errorMessage: orm.errorMessage,
      errorCategory: orm.errorCategory,
      traceId: orm.traceId,
      createdAt: orm.createdAt,
      updatedAt: orm.updatedAt,
    };
  }
}
