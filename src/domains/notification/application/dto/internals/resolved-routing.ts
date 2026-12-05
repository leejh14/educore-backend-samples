import type { NotificationTemplate } from '@domains/notification/domain/aggregates/notification-template.aggregate';
import type { ChannelType } from '@domains/notification/domain/enums/channel-type.enum';

export interface ResolvedRouting {
  readonly channels: ChannelType[];
  readonly scheduleKeys: string[];
  readonly templateMap: Map<ChannelType, NotificationTemplate | null>;
}
