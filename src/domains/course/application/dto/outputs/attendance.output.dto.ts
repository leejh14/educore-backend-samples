import type { AttendanceStatus } from '@domains/course/domain/enums/attendance-status.enum';
import type { CompletionStatus } from '@domains/course/domain/enums/completion-status.enum';
import type { EnrollmentStatus } from '@domains/course/domain/enums/enrollment-status.enum';

export interface AttendanceMarkOutputDto {
  id: string;
  lessonId: string;
  classSessionId: string;
  status: AttendanceStatus;
  markedBy: string | null;
  markedAt: Date | null;
}

export interface AttendanceLessonRecordDto {
  readonly id: string;
  readonly lessonId: string;
  readonly currentClassSessionId: string | null;
  readonly status: AttendanceStatus;
  readonly markedAt: Date | null;
  readonly isIncludedInCompletion: boolean;
}

export interface AttendanceOutputDto {
  id: string | null;
  courseId: string;
  membershipId: string;
  attendanceRate: number;
  marks: AttendanceMarkOutputDto[];
  lessonRecords?: readonly AttendanceLessonRecordDto[];
  enrollmentStatus: EnrollmentStatus | null;
  isRecorded: boolean;
  isWithdrawn: boolean;
  studentName: string;
  schoolName: string | null;
  completionStatus: CompletionStatus | null;
  createdAt: Date;
  updatedAt: Date;
}
