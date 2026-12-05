// 공개용 재구성: 원본 이벤트가 있는 알림과 기존 알림의 중복 방지 키를 만든다.
export interface NotificationDedupeKeyInput {
  recipientId: string;
  type: string;
  eventId?: string;
  sourceEntityType?: string;
  sourceEntityId?: string;
  scheduleKey?: string;
}

export function isNotificationEventId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function buildNotificationDedupeKey(input: NotificationDedupeKeyInput): string | null {
  const { recipientId, type, eventId, sourceEntityType, sourceEntityId, scheduleKey } = input;
  if (!recipientId || !type || (eventId !== undefined && !isNotificationEventId(eventId))) {
    return null;
  }

  const components = [recipientId, type, sourceEntityType ?? '', sourceEntityId ?? '', scheduleKey ?? ''];
  if (eventId === undefined) {
    return components.join(':');
  }
  return JSON.stringify([...components, eventId]);
}
