import type { ConnectionArgsDto, ConnectionDto } from '@sample/relay';
import { MikroOrmRelayAdapter } from '@sample/relay';
import { LockMode, RequestContext, TransactionContext } from '@mikro-orm/core';
import { EntityManager, type FilterQuery } from '@mikro-orm/postgresql';
import { Injectable } from '@nestjs/common';

import type { DeliveryPlan } from '@domains/notification/domain/aggregates/delivery-plan.aggregate';
import { DeliveryPlanOrderField } from '@domains/notification/domain/enums/delivery-plan-order-field.enum';
import { DeliveryPlanStatus } from '@domains/notification/domain/enums/delivery-plan-status.enum';
import type {
  DeliveryPlanFilterParams,
  DeliveryPlanOrderParams,
  IDeliveryPlanRepository,
} from '@domains/notification/domain/repositories/delivery-plan.repository.interface';
import { DeliveryPlanRecipientOrmEntity } from '@domains/notification/infrastructure/persistence/delivery-plan-recipient.orm-entity';
import { DeliveryPlanOrmEntity } from '@domains/notification/infrastructure/persistence/delivery-plan.orm-entity';
import { DeliveryPlanPersistenceMapper } from '@domains/notification/infrastructure/persistence/delivery-plan.persistence-mapper';
import { ForbiddenException } from '@shared/exceptions/forbidden.exception';
import { TENANT_FILTER_NAME } from '@shared/infrastructure/filters/tenant.filter';
import { toPersistenceException } from '@shared/infrastructure/persistence/persistence-error.util';
import { requireTenantIdFromFilter } from '@shared/infrastructure/persistence/tenant-filter.util';

@Injectable()
export class MikroDeliveryPlanRepository implements IDeliveryPlanRepository {
  constructor(private readonly em: EntityManager) {}

  async acquireOriginNotificationLock(notificationId: string): Promise<void> {
    await this.getEntityManager().execute('select pg_advisory_xact_lock(hashtext(?))', [notificationId]);
  }
  private getEntityManager(): EntityManager {
    return (
      (TransactionContext.getEntityManager() as EntityManager | undefined) ??
      (RequestContext.getEntityManager() as EntityManager | undefined) ??
      this.em
    );
  }

  private getCurrentTenantId(): string {
    const params = this.em.getFilterParams<{ tenantId?: string }>(TENANT_FILTER_NAME);
    if (!params?.tenantId) {
      throw new ForbiddenException({ message: '테넌트 컨텍스트가 필요합니다.' });
    }
    return params.tenantId;
  }

  async findByOriginNotification(input: {
    readonly notificationId: string;
    readonly deliveryGeneration: number;
  }): Promise<DeliveryPlan | null> {
    const entity = await this.getEntityManager().findOne(
      DeliveryPlanOrmEntity,
      { originNotificationId: input.notificationId, deliveryGeneration: input.deliveryGeneration },
      { refresh: true },
    );
    return entity === null ? null : DeliveryPlanPersistenceMapper.toDomain({ orm: entity });
  }
  async findByIdForUpdate(id: string): Promise<DeliveryPlan | null> {
    try {
      const em = this.getEntityManager();
      const entity = await em.findOne(DeliveryPlanOrmEntity, { id }, { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true });
      if (entity === null) return null;
      const recipients = await em.find(DeliveryPlanRecipientOrmEntity, { planId: id }, { refresh: true });
      return DeliveryPlanPersistenceMapper.toDomain({ orm: entity, recipients });
    } catch (error) {
      throw toPersistenceException(error);
    }
  }
  async findById(id: string): Promise<DeliveryPlan | null> {
    const ormEntity = await this.em.findOne(DeliveryPlanOrmEntity, { id });
    return ormEntity ? DeliveryPlanPersistenceMapper.toDomain({ orm: ormEntity }) : null;
  }

  async findByNotificationId(notificationId: string): Promise<DeliveryPlan[]> {
    const tenantId = this.getCurrentTenantId();
    const rows = await this.em.execute<Array<{ id: string }>>(
      `SELECT p.id FROM notification_delivery_plans p
       INNER JOIN delivery_plan_recipients r ON r.plan_id = p.id
       WHERE r.notification_id = ? AND p.tenant_id = ?
       GROUP BY p.id`,
      [notificationId, tenantId],
    );

    if (rows.length === 0) {
      return [];
    }

    const ormEntities = await this.em.find(DeliveryPlanOrmEntity, {
      id: { $in: rows.map((r) => r.id) },
    });
    return ormEntities.map((e) => DeliveryPlanPersistenceMapper.toDomain({ orm: e }));
  }

  async findAll(
    args: ConnectionArgsDto,
    filter?: DeliveryPlanFilterParams,
    order?: DeliveryPlanOrderParams,
  ): Promise<ConnectionDto<DeliveryPlan>> {
    const where: FilterQuery<DeliveryPlanOrmEntity> = {};

    if (filter?.status !== undefined) {
      where.status = filter.status;
    }
    if (filter?.channel !== undefined) {
      where.channel = filter.channel;
    }
    if (filter?.provider !== undefined) {
      where.provider = filter.provider;
    }
    if (filter?.createdAtFrom !== undefined) {
      where.createdAt = { ...(where.createdAt as Record<string, unknown>), $gte: filter.createdAtFrom };
    }
    if (filter?.createdAtTo !== undefined) {
      where.createdAt = { ...(where.createdAt as Record<string, unknown>), $lte: filter.createdAtTo };
    }

    const orderBy = this.buildOrderBy(order);

    const cursor = await this.em.findByCursor(DeliveryPlanOrmEntity, { where, ...args, orderBy });

    return MikroOrmRelayAdapter.toConnectionDto(cursor, (item) => DeliveryPlanPersistenceMapper.toDomain({ orm: item }));
  }

  async countByStatus(): Promise<Record<DeliveryPlanStatus, number>> {
    const tenantId = this.getCurrentTenantId();
    const rows = await this.em.execute<Array<{ status: string; count: string }>>(
      `SELECT status, COUNT(*) as count FROM notification_delivery_plans
       WHERE tenant_id = ? GROUP BY status`,
      [tenantId],
    );

    const result: Record<string, number> = {};
    for (const status of Object.values(DeliveryPlanStatus)) {
      result[status] = 0;
    }
    for (const row of rows) {
      result[row.status] = Number(row.count);
    }

    return result as Record<DeliveryPlanStatus, number>;
  }

  private buildOrderBy(order?: DeliveryPlanOrderParams): Record<string, 'ASC' | 'DESC'> {
    if (order === undefined) {
      return { createdAt: 'DESC', id: 'DESC' };
    }

    const fieldMap: Record<DeliveryPlanOrderField, string> = {
      [DeliveryPlanOrderField.CREATED_AT]: 'createdAt',
      [DeliveryPlanOrderField.DUE_AT]: 'dueAt',
      [DeliveryPlanOrderField.STATUS]: 'status',
      [DeliveryPlanOrderField.CHANNEL]: 'channel',
    };

    const column = fieldMap[order.field];
    return { [column]: order.direction, id: order.direction };
  }

  async save(plan: DeliveryPlan): Promise<void> {
    try {
      const em = this.getEntityManager();
      const existing = await em.findOne(DeliveryPlanOrmEntity, { id: plan.id });
      if (existing !== null) {
        DeliveryPlanPersistenceMapper.applyToOrm(existing, plan);
      } else {
        const entity = DeliveryPlanPersistenceMapper.toOrm(plan);
        entity.tenantId = requireTenantIdFromFilter(em);
        em.persist(entity);
      }
      const snapshots = plan.toRecipientSnapshots();
      if (snapshots.length === 0) return;
      const persistedRecipients = await em.find(DeliveryPlanRecipientOrmEntity, { planId: plan.id });
      const recipientsById = new Map(persistedRecipients.map((recipient) => [recipient.id, recipient]));
      for (const recipient of snapshots) {
        const entity = recipientsById.get(recipient.id) ?? new DeliveryPlanRecipientOrmEntity();
        entity.id = recipient.id;
        entity.tenantId = requireTenantIdFromFilter(em);
        entity.planId = plan.id;
        entity.notificationId = recipient.notificationId;
        entity.recipientId = recipient.recipientId;
        entity.recipientAddressRef = recipient.recipientAddressRef;
        entity.recipientAddress = recipient.recipientAddress;
        entity.status = recipient.status;
        entity.providerMessageId = recipient.providerMessageId;
        entity.errorCode = recipient.errorCode;
        entity.errorMessage = recipient.errorMessage;
        entity.isRetryable = recipient.isRetryable;
        entity.createdAt = recipient.createdAt;
        entity.updatedAt = recipient.updatedAt;
        em.persist(entity);
      }
    } catch (error) {
      throw toPersistenceException(error);
    }
  }
}
