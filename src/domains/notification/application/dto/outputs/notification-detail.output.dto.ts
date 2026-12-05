import type { NotificationCategory } from '@domains/notification/domain/enums/notification-category.enum';
import type { NotificationEventType } from '@domains/notification/domain/enums/notification-event-type.enum';
import type { NotificationStatus } from '@domains/notification/domain/enums/notification-status.enum';

export interface NotificationDetailOutputDto {
  readonly id: string;
  readonly recipientId: string;
  readonly type: NotificationEventType;
  readonly category: NotificationCategory;
  readonly title: string;
  readonly body: string | null;
  readonly link: string | null;
  readonly linkNodeType: string | null;
  readonly status: NotificationStatus;
  readonly readAt: Date | null;
  readonly doneAt: Date | null;
  readonly scheduleKey: string | null;
  readonly createdAt: Date;
}
