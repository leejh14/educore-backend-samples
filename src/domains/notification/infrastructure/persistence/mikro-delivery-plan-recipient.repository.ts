import { EntityManager } from '@mikro-orm/postgresql';
import { Injectable } from '@nestjs/common';

import type { DeliveryPlanRecipient } from '@domains/notification/domain/entities/delivery-plan-recipient.entity';
import { DeliveryPlanRecipientStatus } from '@domains/notification/domain/enums/delivery-plan-recipient-status.enum';
import type {
  IDeliveryPlanRecipientRepository,
  RecipientStatusUpdate,
} from '@domains/notification/domain/repositories/delivery-plan-recipient.repository.interface';
import { DeliveryPlanRecipientOrmEntity } from '@domains/notification/infrastructure/persistence/delivery-plan-recipient.orm-entity';
import { DeliveryPlanRecipientPersistenceMapper } from '@domains/notification/infrastructure/persistence/delivery-plan-recipient.persistence-mapper';
import { ForbiddenException } from '@shared/exceptions/forbidden.exception';
import { TENANT_FILTER_NAME } from '@shared/infrastructure/filters/tenant.filter';

@Injectable()
export class MikroDeliveryPlanRecipientRepository implements IDeliveryPlanRecipientRepository {
  constructor(private readonly em: EntityManager) {}

  private getCurrentTenantId(): string {
    const params = this.em.getFilterParams<{ tenantId?: string }>(TENANT_FILTER_NAME);
    if (!params?.tenantId) {
      throw new ForbiddenException({ message: '테넌트 컨텍스트가 필요합니다.' });
    }
    return params.tenantId;
  }

  async findByPlanId(planId: string): Promise<DeliveryPlanRecipient[]> {
    const ormEntities = await this.em.find(DeliveryPlanRecipientOrmEntity, { planId });
    return ormEntities.map((orm) => DeliveryPlanRecipientPersistenceMapper.toDomain(orm));
  }

  async save(recipient: DeliveryPlanRecipient): Promise<void> {
    const existing = await this.em.findOne(DeliveryPlanRecipientOrmEntity, { id: recipient.id });

    if (existing) {
      DeliveryPlanRecipientPersistenceMapper.applyToOrm(existing, recipient);
    } else {
      const orm = DeliveryPlanRecipientPersistenceMapper.toOrm(recipient);
      orm.tenantId = this.getCurrentTenantId();
      this.em.persist(orm);
    }
  }

  async bulkSave(recipients: DeliveryPlanRecipient[]): Promise<void> {
    const tenantId = this.getCurrentTenantId();

    for (const recipient of recipients) {
      const orm = DeliveryPlanRecipientPersistenceMapper.toOrm(recipient);
      orm.tenantId = tenantId;
      this.em.persist(orm);
    }
  }

  async updateStatus(
    recipientId: string,
    status: string,
    providerMessageId: string | null,
    errorCode: string | null,
    errorMessage: string | null,
    isRetryable?: boolean | null,
  ): Promise<void> {
    const orm = await this.em.findOne(DeliveryPlanRecipientOrmEntity, { id: recipientId });
    if (!orm) return;

    orm.status = status as DeliveryPlanRecipientOrmEntity['status'];
    orm.providerMessageId = providerMessageId;
    orm.errorCode = errorCode;
    orm.errorMessage = errorMessage;
    orm.isRetryable = isRetryable ?? null;
    orm.updatedAt = new Date();
  }

  async bulkFailPendingByPlanId(planId: string, errorCode: string, errorMessage: string): Promise<number> {
    const rows = await this.em.execute<{ id: string }[]>(
      `UPDATE delivery_plan_recipients
       SET status = ?,
           error_code = ?,
           error_message = ?,
           is_retryable = false,
           updated_at = NOW()
       WHERE plan_id = ?
         AND status = ?
       RETURNING id`,
      [DeliveryPlanRecipientStatus.FAILED, errorCode, errorMessage, planId, DeliveryPlanRecipientStatus.PENDING],
    );
    return rows.length;
  }

  async bulkUpdateStatuses(updates: RecipientStatusUpdate[]): Promise<void> {
    if (updates.length === 0) {
      return;
    }

    const values = updates.map((u) => [u.recipientId, u.status, u.providerMessageId, u.errorCode, u.errorMessage, u.isRetryable]);

    const placeholders = values.map(() => '(?::uuid, ?, ?, ?, ?, ?::boolean)').join(', ');
    const params = values.flat();

    await this.em.execute(
      `UPDATE delivery_plan_recipients AS r
       SET status = v.new_status,
           provider_message_id = v.new_provider_message_id,
           error_code = v.new_error_code,
           error_message = v.new_error_message,
           is_retryable = v.new_is_retryable,
           updated_at = NOW()
       FROM (VALUES ${placeholders})
         AS v(id, new_status, new_provider_message_id, new_error_code, new_error_message, new_is_retryable)
       WHERE r.id = v.id`,
      params,
    );
  }
}
