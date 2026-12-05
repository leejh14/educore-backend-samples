// 공개용 재구성: 최초 예약, 재예약, 워커 실행에서 큐 JSON의 원본 이벤트 ID를 보존한다.
import type { ChannelType } from '@domains/notification/domain/enums/channel-type.enum';
import type { NotificationDeliveryScheduleRequest } from '@domains/notification/domain/services/notification-fan-out-scheduler.service.interface';
import type { ProcessDeliveryChunkItem } from '@domains/notification/domain/services/process-delivery-chunk.service.interface';
import type { ScheduleDeliveryChunkTaskItemPayload } from '@domains/notification/infrastructure/workers/contracts/notification-worker-task-payload.contract';

export function toScheduleDeliveryChunkTaskItem(item: NotificationDeliveryScheduleRequest): ScheduleDeliveryChunkTaskItemPayload {
  return {
    recipientId: item.recipientId,
    recipientRole: item.recipientRole,
    eventType: item.eventType,
    eventId: item.eventId,
    sourceEntityType: item.sourceEntityType,
    sourceEntityId: item.sourceEntityId,
    title: item.title,
    body: item.body,
    link: item.link,
    category: item.category,
    payload: item.payload,
    meta: item.meta,
    anchorAt: item.anchorAt?.toISOString() ?? null,
    timezone: item.timezone,
    recipientAddressRef: item.recipientAddressRef,
    recipientAddress: item.recipientAddress,
    allowedChannels: item.allowedChannels,
  };
}

export function toProcessDeliveryChunkItem(
  item: ScheduleDeliveryChunkTaskItemPayload,
  allowedChannels: ChannelType[] | undefined,
): ProcessDeliveryChunkItem {
  return {
    recipientId: item.recipientId,
    recipientRole: item.recipientRole,
    eventType: item.eventType,
    eventId: item.eventId,
    sourceEntityType: item.sourceEntityType,
    sourceEntityId: item.sourceEntityId,
    title: item.title,
    body: item.body,
    link: item.link,
    category: item.category,
    payload: item.payload,
    meta: item.meta,
    anchorAt: item.anchorAt !== null ? new Date(item.anchorAt) : null,
    timezone: item.timezone,
    recipientAddressRef: item.recipientAddressRef,
    recipientAddress: item.recipientAddress,
    allowedChannels,
  };
}
