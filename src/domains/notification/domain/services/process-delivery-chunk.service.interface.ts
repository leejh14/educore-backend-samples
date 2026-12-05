// 공개용 재구성: 큐에서 받은 원본 이벤트 ID를 청크 서비스에 전달한다.
import type { ChannelType } from '@domains/notification/domain/enums/channel-type.enum';

export interface ProcessDeliveryChunkItem {
  recipientId: string;
  recipientRole: string;
  eventType: string;
  eventId?: string;
  sourceEntityType: string | null;
  sourceEntityId: string | null;
  title: string;
  body: string | null;
  link: string | null;
  category: string;
  payload: Record<string, unknown> | null;
  meta: Record<string, unknown> | null;
  anchorAt: Date | null;
  timezone: string;
  recipientAddressRef: string | null;
  recipientAddress: string | null;
  allowedChannels?: ChannelType[];
}

export interface ProcessDeliveryChunkServiceInput {
  items: ProcessDeliveryChunkItem[];
}

export interface IProcessDeliveryChunkService {
  execute(input: ProcessDeliveryChunkServiceInput): Promise<void>;
}
