import type { ChannelType } from '@domains/notification/domain/enums/channel-type.enum';
import type { NotificationCategory } from '@domains/notification/domain/enums/notification-category.enum';
import type { NotificationEventType } from '@domains/notification/domain/enums/notification-event-type.enum';

export interface ProcessNotificationEventInputDto {
  eventId: string;
  eventType: NotificationEventType;
  sourceEntityType: string | null;
  sourceEntityId: string | null;
  link: string | null;
  category: NotificationCategory;
  payload: Record<string, unknown> | null;
  meta: Record<string, unknown> | null;
  anchorAt: Date | null;
  timezone: string;
  recipientIds: string[] | null;
  recipientRole: string;
  recipientAddress: string | null;
  allowedChannels?: ChannelType[];
}
