import { AttendanceTargetIneligibilityReasons } from '@domains/course/domain/enums/attendance-target-ineligibility-reasons.enum';
import type { EnrollmentStatus } from '@domains/course/domain/enums/enrollment-status.enum';
import { MARKABLE_ENROLLMENT_STATUSES } from '@domains/course/domain/enums/enrollment-status.enum';
import type { PolicyEvaluation } from '@shared/domain/interfaces/policy-evaluation.interface';

/**
 * 출석 대상 판정 — 출석을 기록할 수 있고 강좌 종료 시 "모든 출석 마크 기록" 모수에 들어가는 수강생인지 판단한다.
 *
 * 회원이 탈퇴하면 course는 MembershipStatusChangedEvent를 받아 진행 중 수강신청을
 * CANCELLED(MEMBERSHIP_WITHDRAWN)로 바꾼다. 이 처리는 Outbox로 비동기 실행되므로,
 * 처리 전이나 처리 실패 시에는 수강신청 상태가 아직 출석 가능으로 남는다.
 * 그 사이에도 탈퇴한 membership이 출석 대상에 들어가지 않도록 여기서 한 번 더 뺀다.
 */
export class AttendanceTargetEligibilityPolicy {
  static evaluate(props: {
    enrollmentStatus: EnrollmentStatus | null;
    isMembershipWithdrawn: boolean;
  }): PolicyEvaluation<AttendanceTargetIneligibilityReasons> {
    if (props.enrollmentStatus === null || !MARKABLE_ENROLLMENT_STATUSES.has(props.enrollmentStatus)) {
      return { isSatisfied: false, reason: AttendanceTargetIneligibilityReasons.ENROLLMENT_NOT_MARKABLE };
    }

    if (props.isMembershipWithdrawn) {
      return { isSatisfied: false, reason: AttendanceTargetIneligibilityReasons.MEMBERSHIP_WITHDRAWN };
    }

    return { isSatisfied: true };
  }
}
