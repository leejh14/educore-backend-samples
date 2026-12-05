// 공개용 재구성: Graphile Worker JSON 계약에 원본 이벤트 ID를 포함한다.
/**
 * Graphile Worker task payload 계약.
 *
 * 외부 큐(JSON) shape와 직접 맞닿는 경계이므로
 * application DTO와 분리하여 infrastructure에 둔다.
 */
export interface DispatchDeliveryPlanTaskPayload {
  deliveryPlanId: string;
  tenantId: string;
}

export interface ScheduleDeliveryChunkTaskItemPayload {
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
  anchorAt: string | null;
  timezone: string;
  recipientAddressRef: string | null;
  recipientAddress: string | null;
  allowedChannels?: string[];
}

export interface ScheduleDeliveryChunkTaskPayload {
  tenantId: string;
  inputs: ScheduleDeliveryChunkTaskItemPayload[];
}
