import type { ChannelType } from '@domains/notification/domain/enums/channel-type.enum';
import type { ProviderType } from '@domains/notification/domain/enums/provider-type.enum';

export interface NotificationRouteDto {
  channel: ChannelType;
  provider: ProviderType;
  templateKey: string | null;
  scheduleKey: string;
  dueAt: Date;
}

export interface CreateNotificationOutputDto {
  notificationId: string | null;
  recipientId: string;
  recipientAddress: string | null;
  recipientAddressRef: string | null;
  payload: Record<string, unknown> | null;
  meta: Record<string, unknown> | null;
  anchorAt: Date | null;
  routes: NotificationRouteDto[];
  deduplicated: boolean;
}
