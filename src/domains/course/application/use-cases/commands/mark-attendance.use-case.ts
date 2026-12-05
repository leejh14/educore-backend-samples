import { TransactionPropagation } from '@mikro-orm/core';
import { Transactional } from '@mikro-orm/decorators/legacy';
import { EntityManager } from '@mikro-orm/postgresql';
import { Inject, Injectable } from '@nestjs/common';
import { v7 } from 'uuid';

import { MembershipStatusValue } from '@domains/course/application/acl/membership-context.acl.interface';
import type { IMembershipContextAcl } from '@domains/course/application/acl/membership-context.acl.interface';
import type { MarkAttendanceInputDto } from '@domains/course/application/dto/inputs/mark-attendance.input.dto';
import type { MarkAttendanceOutputDto } from '@domains/course/application/dto/outputs/mark-attendance.output.dto';
import { isClassroomAccessibleCourseStatus } from '@domains/course/application/utils/course-status-policy.util';
import { Attendance } from '@domains/course/domain/aggregates/attendance.aggregate';
import {
  ATTENDANCE_REPOSITORY,
  COURSE_REPOSITORY,
  ENROLLMENT_ROUND_REPOSITORY,
  MEMBERSHIP_CONTEXT_ACL,
} from '@domains/course/domain/constants';
import { COURSE_ERROR_CODES } from '@domains/course/domain/constants/error-codes';
import { ClassSessionStatus } from '@domains/course/domain/enums/class-session-status.enum';
import { AttendanceIneligibleStudentException } from '@domains/course/domain/exceptions/attendance-ineligible-student.exception';
import { ClassSessionNotFoundException } from '@domains/course/domain/exceptions/class-session-not-found.exception';
import { CourseNotFoundException } from '@domains/course/domain/exceptions/course-not-found.exception';
import { InvalidClassSessionStatusException } from '@domains/course/domain/exceptions/invalid-class-session-status.exception';
import { InvalidCourseStatusTransitionException } from '@domains/course/domain/exceptions/invalid-course-status-transition.exception';
import { LessonNotFoundException } from '@domains/course/domain/exceptions/lesson-not-found.exception';
import { AttendanceTargetEligibilityPolicy } from '@domains/course/domain/policies/attendance-target-eligibility.policy';
import type { IAttendanceRepository } from '@domains/course/domain/repositories/attendance.repository.interface';
import type { ICourseRepository } from '@domains/course/domain/repositories/course.repository.interface';
import type { IEnrollmentRoundRepository } from '@domains/course/domain/repositories/enrollment-round.repository.interface';
import { ForbiddenException } from '@shared/application/exceptions/forbidden.exception';
import { DOMAIN_EVENT_PUBLISHER } from '@shared/domain/constants';
import type { IDomainEventPublisher } from '@shared/domain/services/domain-event-publisher.interface';
import { BusinessException } from '@shared/exceptions/business.exception';

@Injectable()
export class MarkAttendanceUseCase {
  constructor(
    @Inject(COURSE_REPOSITORY)
    private readonly courseRepository: ICourseRepository,
    @Inject(ENROLLMENT_ROUND_REPOSITORY)
    private readonly enrollmentRoundRepository: IEnrollmentRoundRepository,
    @Inject(ATTENDANCE_REPOSITORY)
    private readonly attendanceRepository: IAttendanceRepository,
    @Inject(MEMBERSHIP_CONTEXT_ACL)
    private readonly membershipContextAcl: IMembershipContextAcl,
    private readonly em: EntityManager,
    @Inject(DOMAIN_EVENT_PUBLISHER) private readonly eventPublisher: IDomainEventPublisher,
  ) {}

  @Transactional({ propagation: TransactionPropagation.REQUIRED })
  async execute(input: MarkAttendanceInputDto): Promise<MarkAttendanceOutputDto> {
    const course = await this.courseRepository.findById(input.courseId);
    if (!course) {
      throw new CourseNotFoundException(input.courseId);
    }
    if (!course.isInstructor(input.markedByMembershipId)) {
      throw new ForbiddenException();
    }
    const [enrollment, existingAg, memberships] = await Promise.all([
      this.enrollmentRoundRepository.findEnrollmentByMembershipIdAndCourseId(input.membershipId, input.courseId),
      this.attendanceRepository.findByCourseIdAndMembershipId(input.courseId, input.membershipId),
      this.membershipContextAcl.getMembershipsByIds([input.membershipId]),
    ]);
    if (!isClassroomAccessibleCourseStatus(course.status)) {
      throw new InvalidCourseStatusTransitionException(`출석 기록은 운영중(ACTIVE) 상태에서만 가능합니다. 현재 상태: ${course.status}`);
    }

    const session = course.classSessions.find((s) => s.id === input.classSessionId);
    if (!session) {
      throw new ClassSessionNotFoundException(input.classSessionId);
    }

    if (session.status !== ClassSessionStatus.COMPLETED) {
      throw new InvalidClassSessionStatusException(`수업이 완료 상태가 아니므로 출석을 기록할 수 없습니다. 현재 상태: ${session.status}`);
    }

    const lesson = course.lessons.find((l) => l.id === input.lessonId);
    if (!lesson) {
      throw new LessonNotFoundException(input.lessonId);
    }

    const assignedSessionIds = course.getClassSessionIdsForLesson(input.lessonId);
    if (!assignedSessionIds.includes(input.classSessionId)) {
      throw new BusinessException({
        message: `해당 차시(${input.lessonId})에 수업 일정(${input.classSessionId})이 배정되어 있지 않습니다.`,
        code: COURSE_ERROR_CODES.LESSON_SESSION_NOT_ASSIGNED,
      });
    }

    const attendanceTargetEvaluation = AttendanceTargetEligibilityPolicy.evaluate({
      enrollmentStatus: enrollment?.status ?? null,
      isMembershipWithdrawn: memberships.some((membership) => membership.status === MembershipStatusValue.WITHDRAWN),
    });
    if (!attendanceTargetEvaluation.isSatisfied) {
      throw new AttendanceIneligibleStudentException();
    }

    const ag =
      existingAg ??
      Attendance.create({
        id: v7(),
        courseId: input.courseId,
        membershipId: input.membershipId,
        identityKind: course.attendanceIdentityKind,
      });

    ag.markAttendance({
      markId: v7(),
      lessonId: input.lessonId,
      classSessionId: input.classSessionId,
      status: input.status,
      markedBy: input.markedByMembershipId,
      totalAssignableMarkCount: course.totalAssignableMarkCount,
      assignedLessonIds: new Set(
        [...course.lessonSessionMap].filter(([, sessionIds]) => sessionIds.length > 0).map(([lessonId]) => lessonId),
      ),
    });

    await this.attendanceRepository.save(ag);
    await this.eventPublisher.publish(ag.domainEvents);
    ag.clearDomainEvents();

    return {
      courseId: input.courseId,
      membershipId: input.membershipId,
    };
  }
}
