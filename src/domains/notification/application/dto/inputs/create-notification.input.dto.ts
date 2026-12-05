// 공개용 재구성: 원본 이벤트 ID를 알림 생성 요청까지 전달한다.
import type { DeliveryContextInputDto } from '@domains/notification/application/dto/inputs/delivery-context.input.dto';
import type { ResolvedRouting } from '@domains/notification/application/dto/internals/resolved-routing';
import type { NotificationCategory } from '@domains/notification/domain/enums/notification-category.enum';
import type { NotificationEventType } from '@domains/notification/domain/enums/notification-event-type.enum';

export interface CreateNotificationInputDto {
  recipientId: string;
  eventType: NotificationEventType;
  eventId?: string;
  sourceEntityType: string | null;
  sourceEntityId: string | null;
  title: string;
  body: string | null;
  link: string | null;
  category: NotificationCategory;
  delivery: DeliveryContextInputDto;
  resolvedRouting?: ResolvedRouting;
}
