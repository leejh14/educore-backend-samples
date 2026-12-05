// 공개용 재구성: 시간표 알림 예약의 원본 이벤트 ID를 필수로 받는다.
export interface ScheduleCourseTimetableNotificationInput {
  readonly courseId: string;
  readonly changeId: string;
  readonly eventId: string;
}
