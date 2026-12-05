import type { ConnectionDto } from '@sample/relay';

import type { Notification } from '@domains/notification/domain/aggregates/notification.aggregate';
import type { NotificationReadFilter } from '@domains/notification/domain/enums/notification-read-filter.enum';

export interface NotificationListFilter {
  recipientId?: string;
  status?: string;
  type?: string;
  readFilter?: NotificationReadFilter;
}

export interface NotificationBoxFilter {
  recipientId: string;
  readFilter?: NotificationReadFilter;
}

export interface NotificationCounts {
  readonly unreadCount: number;
  readonly readCount: number;
}

export interface INotificationRepository {
  acquireDedupeKeyLock(dedupeKey: string): Promise<void>;
  saveIfAbsent(notification: Notification): Promise<boolean>;
  findById(id: string): Promise<Notification | null>;
  findByDedupeKey(dedupeKey: string): Promise<Notification | null>;
  findByIds(ids: string[]): Promise<Notification[]>;
  findByIdAndRecipient(input: { readonly id: string; readonly recipientId: string }): Promise<Notification | null>;
  listByIdsAndRecipient(input: { readonly ids: readonly string[]; readonly recipientId: string }): Promise<Notification[]>;
  findAll(
    args: { first?: number; after?: string; last?: number; before?: string },
    filter: NotificationListFilter,
  ): Promise<ConnectionDto<Notification>>;
  findAllForBox(
    args: { first?: number; after?: string; last?: number; before?: string },
    filter: NotificationBoxFilter,
  ): Promise<ConnectionDto<Notification>>;
  countByReadStatus(recipientId: string): Promise<NotificationCounts>;
  /**
   * tenant 범위에서 dedupeKey 존재 여부를 조회한다.
   * DB unique index(tenant_id, dedupe_key)와 동일하게 상태와 무관하게 판단한다.
   */
  existsByDedupeKey(dedupeKey: string): Promise<boolean>;
  save(notification: Notification): Promise<void>;
  delete(id: string): Promise<void>;
  cancelByIds(ids: readonly string[]): Promise<number>;
  markAsDoneByIds(ids: readonly string[]): Promise<number>;
  /**
   * 대상 알림의 title/body를 일괄 갱신한다.
   * null인 필드는 기존 값을 유지한다.
   */
  bulkUpdateContent(ids: readonly string[], title: string | null, body: string | null): Promise<number>;
}
