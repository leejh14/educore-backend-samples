// 공개용 재구성: 원본 이벤트 ID를 청크 처리 입력으로 전달한다.
import type { ChannelType } from '@domains/notification/domain/enums/channel-type.enum';
import type { NotificationCategory } from '@domains/notification/domain/enums/notification-category.enum';

export interface DeliveryChunkItemInputDto {
  recipientId: string;
  recipientRole: string;
  eventType: string;
  eventId?: string;
  sourceEntityType: string | null;
  sourceEntityId: string | null;
  title: string;
  body: string | null;
  link: string | null;
  category: NotificationCategory;
  payload: Record<string, unknown> | null;
  meta: Record<string, unknown> | null;
  anchorAt: Date | null;
  timezone: string;
  recipientAddressRef: string | null;
  recipientAddress: string | null;
  allowedChannels?: ChannelType[];
}
