// 공개용 재구성: 청크 항목의 원본 이벤트 ID를 알림 생성 입력으로 옮긴다.
import type { CreateNotificationInputDto } from '@domains/notification/application/dto/inputs/create-notification.input.dto';
import type { DeliveryChunkItemInputDto } from '@domains/notification/application/dto/inputs/delivery-chunk-item.input.dto';
import type { ResolvedRouting } from '@domains/notification/application/dto/internals/resolved-routing';
import type { NotificationEventType } from '@domains/notification/domain/enums/notification-event-type.enum';

export function toCreateNotificationInput(
  item: DeliveryChunkItemInputDto,
  eventType: NotificationEventType,
  resolvedRouting: ResolvedRouting | undefined,
): CreateNotificationInputDto {
  return {
    recipientId: item.recipientId,
    eventType,
    eventId: item.eventId,
    sourceEntityType: item.sourceEntityType,
    sourceEntityId: item.sourceEntityId,
    title: item.title,
    body: item.body,
    link: item.link,
    category: item.category,
    delivery: {
      recipientRole: item.recipientRole,
      anchorAt: item.anchorAt,
      timezone: item.timezone,
      payload: item.payload,
      meta: item.meta,
      recipientAddressRef: item.recipientAddressRef,
      recipientAddress: item.recipientAddress,
    },
    resolvedRouting,
  };
}
