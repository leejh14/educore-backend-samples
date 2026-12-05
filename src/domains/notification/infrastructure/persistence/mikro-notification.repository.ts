import { MikroOrmRelayAdapter, type ConnectionDto } from '@sample/relay';
import { RequestContext, TransactionContext } from '@mikro-orm/core';
import { EntityManager, type FilterQuery } from '@mikro-orm/postgresql';
import { Injectable } from '@nestjs/common';
import { isNonNullish } from 'remeda';

import { Notification } from '@domains/notification/domain/aggregates/notification.aggregate';
import { NotificationEventType } from '@domains/notification/domain/enums/notification-event-type.enum';
import { NotificationReadFilter } from '@domains/notification/domain/enums/notification-read-filter.enum';
import { NotificationStatus } from '@domains/notification/domain/enums/notification-status.enum';
import type {
  INotificationRepository,
  NotificationCounts,
  NotificationBoxFilter,
  NotificationListFilter,
} from '@domains/notification/domain/repositories/notification.repository.interface';
import { NotificationOrmEntity } from '@domains/notification/infrastructure/persistence/notification.orm-entity';
import { ForbiddenException } from '@shared/application/exceptions/forbidden.exception';
import { PersistenceOperationFailedException } from '@shared/application/exceptions/persistence-operation-failed.exception';
import { TENANT_FILTER_NAME } from '@shared/infrastructure/filters/tenant.filter';
import { toPersistenceException } from '@shared/infrastructure/persistence/persistence-error.util';

const TENANT_REQUIRED_MESSAGE = '테넌트 컨텍스트가 필요합니다.';

const UNKNOWN_NOTIFICATION_TYPE_MESSAGE = '저장된 알림 이벤트 타입을 복원할 수 없습니다.';

@Injectable()
export class MikroNotificationRepository implements INotificationRepository {
  constructor(private readonly em: EntityManager) {}

  async acquireDedupeKeyLock(dedupeKey: string): Promise<void> {
    await this.getEntityManager().execute('select pg_advisory_xact_lock(hashtext(?))', [dedupeKey]);
  }

  async saveIfAbsent(notification: Notification): Promise<boolean> {
    const dedupeKey = notification.dedupeKey;
    if (dedupeKey === null) {
      await this.save(notification);
      return true;
    }
    const em =
      (TransactionContext.getEntityManager() as EntityManager | undefined) ??
      (RequestContext.getEntityManager() as EntityManager | undefined) ??
      this.em;
    const tenantId = this.getCurrentTenantId();
    try {
      await em.execute('select pg_advisory_xact_lock(hashtextextended(?, 0))', [`notification:${tenantId}:${dedupeKey}`]);
      if (await this.existsByDedupeKey(dedupeKey)) return false;
      await this.save(notification);
      return true;
    } catch (cause: unknown) {
      throw toPersistenceException(cause);
    }
  }

  async findById(id: string): Promise<Notification | null> {
    const ormEntity = await this.em.findOne(NotificationOrmEntity, { id });
    return ormEntity ? this.toDomainEntity(ormEntity) : null;
  }

  async findByDedupeKey(dedupeKey: string): Promise<Notification | null> {
    try {
      const entity = await this.getEntityManager().findOne(NotificationOrmEntity, { dedupeKey });
      return entity === null ? null : this.toDomainEntity(entity);
    } catch (cause: unknown) {
      throw toPersistenceException(cause);
    }
  }

  async findByIdAndRecipient(input: { readonly id: string; readonly recipientId: string }): Promise<Notification | null> {
    try {
      const ormEntity = await this.em.findOne(NotificationOrmEntity, { id: input.id, recipientId: input.recipientId });
      return ormEntity ? this.toDomainEntity(ormEntity) : null;
    } catch (error) {
      throw toPersistenceException(error);
    }
  }

  async listByIdsAndRecipient(input: { readonly ids: readonly string[]; readonly recipientId: string }): Promise<Notification[]> {
    try {
      if (input.ids.length === 0) return [];
      const ormEntities = await this.em.find(NotificationOrmEntity, { id: { $in: [...input.ids] }, recipientId: input.recipientId });
      return ormEntities.map((entity) => this.toDomainEntity(entity));
    } catch (error) {
      throw toPersistenceException(error);
    }
  }

  async findByIds(ids: string[]): Promise<Notification[]> {
    if (ids.length === 0) {
      return [];
    }

    const ormEntities = await this.em.find(NotificationOrmEntity, {
      id: { $in: ids },
    });

    return ormEntities.map((entity) => this.toDomainEntity(entity));
  }

  async findAll(
    args: { first?: number; after?: string; last?: number; before?: string },
    filter: NotificationListFilter,
  ): Promise<ConnectionDto<Notification>> {
    const where: FilterQuery<NotificationOrmEntity> = {};

    if (filter.recipientId !== undefined) {
      where.recipientId = filter.recipientId;
    }

    if (filter.status !== undefined) {
      where.status = filter.status as NotificationStatus;
    }

    if (filter.type !== undefined) {
      where.type = filter.type;
    }

    if (filter.readFilter === NotificationReadFilter.UNREAD) {
      where.readAt = null;
      where.status = NotificationStatus.ACTIVE;
    } else if (filter.readFilter === NotificationReadFilter.READ) {
      where.readAt = { $ne: null };
    }

    const cursor = await this.em.findByCursor(NotificationOrmEntity, { where, ...args, orderBy: { createdAt: 'DESC', id: 'DESC' } });

    return MikroOrmRelayAdapter.toConnectionDto(cursor, (item) => this.toDomainEntity(item));
  }

  async findAllForBox(
    args: { first?: number; after?: string; last?: number; before?: string },
    filter: NotificationBoxFilter,
  ): Promise<ConnectionDto<Notification>> {
    const where: FilterQuery<NotificationOrmEntity> = {
      recipientId: filter.recipientId,
      status: NotificationStatus.DONE,
    };

    if (filter.readFilter === NotificationReadFilter.UNREAD) {
      where.readAt = null;
    } else if (filter.readFilter === NotificationReadFilter.READ) {
      where.readAt = { $ne: null };
    }

    const cursor = await this.em.findByCursor(NotificationOrmEntity, {
      where,
      ...args,
      orderBy: { doneAt: 'DESC', id: 'DESC' },
    });

    return MikroOrmRelayAdapter.toConnectionDto(cursor, (item) => this.toDomainEntity(item));
  }

  async countByReadStatus(recipientId: string): Promise<NotificationCounts> {
    interface NotificationCountsRow {
      unread_count: number | string;
      read_count: number | string;
    }

    const tenantId = this.getCurrentTenantId();
    const rows = await this.em.execute<NotificationCountsRow[]>(
      `SELECT
         count(*) FILTER (WHERE read_at IS NULL) AS unread_count,
         count(*) FILTER (WHERE read_at IS NOT NULL) AS read_count
       FROM notifications
       WHERE recipient_id = ?
         AND status = ?
         AND tenant_id = ?`,
      [recipientId, NotificationStatus.DONE, tenantId],
    );

    const firstRow = rows[0];
    if (firstRow === undefined) {
      return { unreadCount: 0, readCount: 0 };
    }

    return {
      unreadCount: Number(firstRow.unread_count),
      readCount: Number(firstRow.read_count),
    };
  }

  async existsByDedupeKey(dedupeKey: string): Promise<boolean> {
    const count = await this.em.count(NotificationOrmEntity, {
      dedupeKey,
    });
    return count > 0;
  }

  async save(notification: Notification): Promise<void> {
    const existing = await this.em.findOne(NotificationOrmEntity, { id: notification.id });

    if (existing) {
      this.updateOrmEntity(existing, notification);
    } else {
      const ormEntity = this.toOrmEntity(notification);
      ormEntity.tenantId = this.getCurrentTenantId();
      this.em.persist(ormEntity);
    }
  }

  async delete(id: string): Promise<void> {
    const ormEntity = await this.em.findOne(NotificationOrmEntity, { id });
    if (ormEntity) {
      this.em.remove(ormEntity);
    }
  }

  async cancelByIds(ids: readonly string[]): Promise<number> {
    if (ids.length === 0) {
      return 0;
    }

    return this.em.nativeUpdate(
      NotificationOrmEntity,
      { id: { $in: [...ids] }, status: NotificationStatus.ACTIVE },
      { status: NotificationStatus.CANCELED, updatedAt: new Date() },
    );
  }

  async markAsDoneByIds(ids: readonly string[]): Promise<number> {
    if (ids.length === 0) {
      return 0;
    }

    const now = new Date();
    return this.em.nativeUpdate(
      NotificationOrmEntity,
      { id: { $in: [...ids] }, status: NotificationStatus.ACTIVE },
      { status: NotificationStatus.DONE, doneAt: now, updatedAt: now },
    );
  }

  async bulkUpdateContent(ids: readonly string[], title: string | null, body: string | null): Promise<number> {
    if (ids.length === 0) {
      return 0;
    }

    const updateData: Record<string, unknown> = { updatedAt: new Date() };
    if (isNonNullish(title)) {
      updateData.title = title;
    }
    if (isNonNullish(body)) {
      updateData.body = body;
    }

    return this.em.nativeUpdate(NotificationOrmEntity, { id: { $in: [...ids] } }, updateData);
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
      throw new ForbiddenException({ message: TENANT_REQUIRED_MESSAGE });
    }
    return params.tenantId;
  }

  private toDomainEntity(ormEntity: NotificationOrmEntity): Notification {
    return Notification.reconstitute({
      id: ormEntity.id,
      type: this.parseEventType(ormEntity.type),
      category: ormEntity.category,
      recipientId: ormEntity.recipientId,
      sourceEntityType: ormEntity.sourceEntityType,
      sourceEntityId: ormEntity.sourceEntityId,
      title: ormEntity.title,
      body: ormEntity.body,
      link: ormEntity.link,
      status: ormEntity.status,
      readAt: ormEntity.readAt,
      dedupeKey: ormEntity.dedupeKey,
      scheduleKey: ormEntity.scheduleKey,
      doneAt: ormEntity.doneAt,
      createdAt: ormEntity.createdAt,
      updatedAt: ormEntity.updatedAt,
    });
  }

  private toOrmEntity(notification: Notification): NotificationOrmEntity {
    const ormEntity = new NotificationOrmEntity();
    ormEntity.id = notification.id;
    ormEntity.type = notification.type;
    ormEntity.category = notification.category;
    ormEntity.recipientId = notification.recipientId;
    ormEntity.sourceEntityType = notification.sourceEntityType;
    ormEntity.sourceEntityId = notification.sourceEntityId;
    ormEntity.title = notification.title;
    ormEntity.body = notification.body;
    ormEntity.link = notification.link;
    ormEntity.status = notification.status;
    ormEntity.readAt = notification.readAt;
    ormEntity.dedupeKey = notification.dedupeKey;
    ormEntity.scheduleKey = notification.scheduleKey;
    ormEntity.doneAt = notification.doneAt;
    ormEntity.createdAt = notification.createdAt;
    ormEntity.updatedAt = notification.updatedAt;
    return ormEntity;
  }

  private parseEventType(value: string): NotificationEventType {
    const eventType = Object.values(NotificationEventType).find((candidate) => candidate === value);
    if (eventType === undefined) {
      throw new PersistenceOperationFailedException({
        cause: new Error(UNKNOWN_NOTIFICATION_TYPE_MESSAGE),
        isRetryable: false,
      });
    }
    return eventType;
  }

  private updateOrmEntity(ormEntity: NotificationOrmEntity, notification: Notification): void {
    ormEntity.type = notification.type;
    ormEntity.category = notification.category;
    ormEntity.recipientId = notification.recipientId;
    ormEntity.sourceEntityType = notification.sourceEntityType;
    ormEntity.sourceEntityId = notification.sourceEntityId;
    ormEntity.title = notification.title;
    ormEntity.body = notification.body;
    ormEntity.link = notification.link;
    ormEntity.status = notification.status;
    ormEntity.readAt = notification.readAt;
    ormEntity.dedupeKey = notification.dedupeKey;
    ormEntity.scheduleKey = notification.scheduleKey;
    ormEntity.doneAt = notification.doneAt;
    ormEntity.updatedAt = notification.updatedAt;
  }
}
