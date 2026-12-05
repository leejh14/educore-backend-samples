import type { AttendanceStatus } from '@domains/course/domain/enums/attendance-status.enum';

export interface MarkAttendanceInputDto {
  courseId: string;
  membershipId: string;
  lessonId: string;
  classSessionId: string;
  status: AttendanceStatus;
  markedByMembershipId: string;
}
