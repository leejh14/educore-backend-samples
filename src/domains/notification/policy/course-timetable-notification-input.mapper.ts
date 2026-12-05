// 공개용 재구성: Outbox 디스패치 컨텍스트에서 시간표 알림의 원본 이벤트 ID를 읽는다.
import type { ScheduleCourseTimetableNotificationInput } from '@domains/notification/application/dto/inputs/schedule-course-timetable-notification.input.dto';

interface CourseTimetableIdentity {
  readonly courseId: unknown;
  readonly changeId: unknown;
}

export function toScheduleCourseTimetableNotificationInput(
  event: CourseTimetableIdentity,
  context: object,
): ScheduleCourseTimetableNotificationInput | null {
  if (
    typeof event.courseId !== 'string' ||
    event.courseId.length === 0 ||
    typeof event.changeId !== 'string' ||
    event.changeId.length === 0 ||
    !('sourceEventId' in context) ||
    typeof context.sourceEventId !== 'string' ||
    context.sourceEventId.trim().length === 0
  ) {
    return null;
  }

  return { courseId: event.courseId, changeId: event.changeId, eventId: context.sourceEventId };
}
