// 공개용 재구성: Node.js에서 공개 샘플이 사용하는 매퍼와 중복 방지 키를 검증한다.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { toCreateNotificationInput } from '../../src/domains/notification/application/mappers/delivery-chunk-item.mapper.ts';
import { buildNotificationDedupeKey } from '../../src/domains/notification/domain/value-objects/notification-dedupe-key.ts';
import {
  toProcessDeliveryChunkItem,
  toScheduleDeliveryChunkTaskItem,
} from '../../src/domains/notification/infrastructure/workers/contracts/schedule-delivery-chunk-payload.mapper.ts';
import { toScheduleCourseTimetableNotificationInput } from '../../src/domains/notification/policy/course-timetable-notification-input.mapper.ts';

const eventType = 'COURSE_TIMETABLE_CHANGED';
const fact = { courseId: 'course-1', changeId: 'change-1' };
const anchorAt = new Date('2026-05-11T00:00:00.000Z');

function toRequest(sourceEventId, recipientId = 'membership-1') {
  const input = toScheduleCourseTimetableNotificationInput(fact, { sourceEventId });
  assert.ok(input);

  return {
    recipientId,
    recipientRole: 'STUDENT',
    eventType,
    eventId: input.eventId,
    sourceEntityType: 'COURSE_CHANGE',
    sourceEntityId: input.changeId,
    title: '시간표가 변경되었습니다.',
    body: null,
    link: input.courseId,
    category: 'CLASS_INFO',
    payload: { courseId: input.courseId, changeId: input.changeId },
    meta: null,
    anchorAt,
    timezone: 'Asia/Seoul',
    recipientAddressRef: null,
    recipientAddress: null,
    allowedChannels: ['IN_APP'],
  };
}

function throughQueue(request) {
  const payload = { tenantId: 'tenant-1', inputs: [toScheduleDeliveryChunkTaskItem(request)] };
  const [item] = JSON.parse(JSON.stringify(payload)).inputs;
  return toProcessDeliveryChunkItem(item, item.allowedChannels);
}

function keyFor(chunkItem) {
  const input = toCreateNotificationInput(chunkItem, chunkItem.eventType, undefined);
  return buildNotificationDedupeKey({
    recipientId: input.recipientId,
    type: input.eventType,
    eventId: input.eventId,
    sourceEntityType: input.sourceEntityType ?? undefined,
    sourceEntityId: input.sourceEntityId ?? undefined,
    scheduleKey: 'NOW',
  });
}

test('Outbox ID와 변경 이력 ID는 큐와 재예약을 거쳐 알림 생성 입력에서 각각 유지된다', () => {
  const queued = throughQueue(toRequest('outbox-event-1'));
  const retried = throughQueue(queued);
  const input = toCreateNotificationInput(retried, eventType, undefined);

  assert.equal(input.eventId, 'outbox-event-1');
  assert.equal(input.sourceEntityId, 'change-1');
  assert.equal(input.link, 'course-1');
  assert.deepEqual(input.delivery.anchorAt, anchorAt);
  assert.deepEqual(input.delivery.payload, { courseId: 'course-1', changeId: 'change-1' });
});

test('같은 이벤트와 수신자를 재예약하면 같은 중복 방지 키를 얻는다', () => {
  const queued = throughQueue(toRequest('outbox-event-1'));
  const originalKey = keyFor(queued);

  assert.deepEqual(JSON.parse(originalKey), ['membership-1', eventType, 'COURSE_CHANGE', 'change-1', 'NOW', 'outbox-event-1']);
  assert.equal(keyFor(throughQueue(queued)), originalKey);
  assert.equal(keyFor(throughQueue(toRequest('outbox-event-1'))), originalKey);
});

test('원본 이벤트나 수신자가 다르면 다른 중복 방지 키를 얻는다', () => {
  const originalKey = keyFor(throughQueue(toRequest('outbox-event-1')));

  assert.notEqual(keyFor(throughQueue(toRequest('outbox-event-2'))), originalKey);
  assert.notEqual(keyFor(throughQueue(toRequest('outbox-event-1', 'membership-2'))), originalKey);
});

test('원본 Outbox ID가 없거나 비어 있으면 시간표 알림의 예약 입력을 만들 수 없다', () => {
  assert.equal(toScheduleCourseTimetableNotificationInput(fact, {}), null);
  assert.equal(toScheduleCourseTimetableNotificationInput(fact, { sourceEventId: ' ' }), null);
  assert.equal(toScheduleCourseTimetableNotificationInput(fact, { sourceEventId: 1 }), null);
});

test('이벤트 ID가 없는 기존 알림은 기존 키 형식을 사용하고 빈 이벤트 ID는 거부한다', () => {
  const legacy = throughQueue({
    ...toRequest('outbox-event-1'),
    eventId: undefined,
    eventType: 'SURVEY_PRE_OPEN',
    sourceEntityType: 'SURVEY',
    sourceEntityId: 'survey-1',
  });

  assert.equal(legacy.eventId, undefined);
  assert.equal(keyFor(legacy), 'membership-1:SURVEY_PRE_OPEN:SURVEY:survey-1:NOW');
  assert.equal(keyFor({ ...legacy, eventId: ' ' }), null);
});
