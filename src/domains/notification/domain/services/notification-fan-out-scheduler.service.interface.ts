// 공개용 재구성: 첫 예약과 재예약에 같은 원본 이벤트 ID를 전달한다.
import type { ChannelType } from '@domains/notification/domain/enums/channel-type.enum';
import type { NotificationCategory } from '@domains/notification/domain/enums/notification-category.enum';

/**
 * 알림 전송 fan-out 스케줄러 추상화
 *
 * 수신자 목록을 받아 내부적으로 청크 분할 후 비동기 job으로 예약한다.
 */
export interface INotificationFanOutSchedulerService {
  /**
   * 수신자별 전송 스케줄링 요청을 일괄 예약한다.
   * 구현체가 내부적으로 청크 분할과 job 큐 예약을 처리한다.
   */
  scheduleBatch(requests: NotificationFanOutDeliveryRequest[]): Promise<void>;

  /**
   * 처리에 실패한 청크 아이템들을 지연 재스케줄링한다.
   */
  rescheduleFailedChunk(items: NotificationDeliveryScheduleRequest[]): Promise<void>;
}

export interface NotificationFanOutDeliveryRequest {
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

export interface NotificationDeliveryScheduleRequest {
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
