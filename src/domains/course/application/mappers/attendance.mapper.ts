import type { RosterStudentContextDto } from '@domains/course/application/acl/live-roster/roster-student-context.output.dto';
import type { AttendanceMarkOutputDto, AttendanceOutputDto } from '@domains/course/application/dto/outputs/attendance.output.dto';
import type { Attendance, AttendanceRecordSnapshot } from '@domains/course/domain/aggregates/attendance.aggregate';
import { AttendanceIdentityType } from '@domains/course/domain/enums/attendance-identity-type.enum';
import type { CompletionStatus } from '@domains/course/domain/enums/completion-status.enum';
import { EnrollmentStatus } from '@domains/course/domain/enums/enrollment-status.enum';

export class AttendanceMapper {
  static toDto(input: {
    attendance: Attendance;
    enrollmentStatus: EnrollmentStatus | null;
    studentInfo: RosterStudentContextDto | undefined;
    completionStatus: CompletionStatus | null;
    classSessionIdsByLessonId?: ReadonlyMap<string, readonly string[]>;
  }): AttendanceOutputDto {
    const { attendance: ag, enrollmentStatus, studentInfo, completionStatus } = input;
    const classSessionIdsByLessonId = input.classSessionIdsByLessonId ?? new Map<string, readonly string[]>();
    return {
      id: ag.id,
      courseId: ag.courseId,
      membershipId: ag.membershipId,
      attendanceRate: ag.attendanceRate,
      marks: ag.markSnapshots.flatMap((mark) => {
        if (ag.identityKind === AttendanceIdentityType.LESSON_SESSION) return [AttendanceMapper.toMarkDto(mark)];
        const currentClassSessionId = classSessionIdsByLessonId.get(mark.lessonId)?.[0];
        if (currentClassSessionId === undefined) return [];
        return [
          {
            id: mark.id,
            lessonId: mark.lessonId,
            classSessionId: currentClassSessionId,
            status: mark.status,
            markedBy: mark.markedBy,
            markedAt: mark.markedAt,
          },
        ];
      }),
      lessonRecords: ag.markSnapshots.map((mark) => {
        let currentClassSessionId: string | null = null;
        if (ag.identityKind === AttendanceIdentityType.LESSON)
          currentClassSessionId = classSessionIdsByLessonId.get(mark.lessonId)?.[0] ?? null;
        else if (classSessionIdsByLessonId.get(mark.lessonId)?.includes(mark.classSessionId) === true)
          currentClassSessionId = mark.classSessionId;
        return {
          id: mark.id,
          lessonId: mark.lessonId,
          currentClassSessionId,
          status: mark.status,
          markedAt: mark.markedAt,
          isIncludedInCompletion: currentClassSessionId !== null,
        };
      }),
      enrollmentStatus,
      isRecorded: true,
      isWithdrawn: enrollmentStatus === EnrollmentStatus.WITHDRAWN,
      studentName: studentInfo?.name ?? '',
      schoolName: studentInfo?.schoolName ?? null,
      completionStatus,
      createdAt: ag.createdAt,
      updatedAt: ag.updatedAt,
    };
  }

  static toEmptyDto(
    courseId: string,
    membershipId: string,
    enrollmentStatus: EnrollmentStatus | null,
    studentInfo: RosterStudentContextDto | undefined,
    completionStatus: CompletionStatus | null,
  ): AttendanceOutputDto {
    const now = new Date();
    return {
      id: null,
      courseId,
      membershipId,
      attendanceRate: 0,
      marks: [],
      lessonRecords: [],
      enrollmentStatus,
      isRecorded: false,
      isWithdrawn: enrollmentStatus === EnrollmentStatus.WITHDRAWN,
      studentName: studentInfo?.name ?? '',
      schoolName: studentInfo?.schoolName ?? null,
      completionStatus,
      createdAt: now,
      updatedAt: now,
    };
  }

  static toMarkDto(mark: AttendanceRecordSnapshot): AttendanceMarkOutputDto {
    return {
      id: mark.id,
      lessonId: mark.lessonId,
      classSessionId: mark.classSessionId,
      status: mark.status,
      markedBy: mark.markedBy,
      markedAt: mark.markedAt,
    };
  }
}
