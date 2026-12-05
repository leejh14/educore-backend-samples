/**
 * 개별 수강신청 상태
 */
export enum EnrollmentStatus {
  /** 신청 대기 (MANUAL/LOTTERY 전략에서 심사 전) */
  PENDING = 'PENDING',
  /** 승인 완료 */
  APPROVED = 'APPROVED',
  /** 거절 */
  REJECTED = 'REJECTED',
  /** 대기자 (정원 초과 시) */
  WAITLISTED = 'WAITLISTED',
  /** 학생 자발적 취소 */
  CANCELLED = 'CANCELLED',
  /** 학생이 수강 철회를 요청한 상태. 강사/관리자 승인 대기 */
  WITHDRAWAL_REQUESTED = 'WITHDRAWAL_REQUESTED',
  /** 철회 (강사/관리자 승인 후 철회) */
  WITHDRAWN = 'WITHDRAWN',
  /** 수강 종결 (강좌 종료 / 수강기간 만료 시 전이) — 이수 판정(Completion)과 독립 */
  COMPLETED = 'COMPLETED',
}

/**
 * 종결 상태 — 더 이상 상태 전이가 불가능한 최종 상태
 *
 * 새 종결 상태를 추가하면 이 Set에 반드시 포함시킨다.
 * 여기에 포함되지 않은 상태는 자동으로 비종결(살아있는 신청)로 분류된다.
 */
export const TERMINAL_ENROLLMENT_STATUSES: ReadonlySet<EnrollmentStatus> = new Set<EnrollmentStatus>([
  EnrollmentStatus.REJECTED,
  EnrollmentStatus.CANCELLED,
  EnrollmentStatus.WITHDRAWN,
  EnrollmentStatus.COMPLETED,
]);

/**
 * 비종결 상태 — TERMINAL_ENROLLMENT_STATUSES에서 자동 파생
 *
 * Repository DB 쿼리의 `$in` 절에서 사용한다.
 */
export const NON_TERMINAL_ENROLLMENT_STATUSES: readonly EnrollmentStatus[] = (Object.values(EnrollmentStatus) as EnrollmentStatus[]).filter(
  (status) => !TERMINAL_ENROLLMENT_STATUSES.has(status),
);

/**
 * 출석 관리 대상 상태 — 승인 이후 출석부에 표시되는 enrollment 상태
 *
 * APPROVED: 수강 확정, WITHDRAWAL_REQUESTED: 철회 요청 중, WITHDRAWN: 철회 완료 (읽기 전용)
 */
export const ATTENDANCE_ELIGIBLE_STATUSES: ReadonlySet<EnrollmentStatus> = new Set<EnrollmentStatus>([
  EnrollmentStatus.APPROVED,
  EnrollmentStatus.WITHDRAWAL_REQUESTED,
  EnrollmentStatus.WITHDRAWN,
  EnrollmentStatus.COMPLETED,
]);

export const ATTENDANCE_ELIGIBLE_STATUSES_ARRAY: readonly EnrollmentStatus[] = [...ATTENDANCE_ELIGIBLE_STATUSES];

/**
 * 출석 마킹 가능 상태 — 현재 살아있어 출석부를 직접 채울 수 있는 수강생
 *
 * APPROVED: 수강 확정, WITHDRAWAL_REQUESTED: 철회 요청 중(아직 출석 의무 유지).
 * WITHDRAWN(철회 완료)/COMPLETED는 더 이상 출석 마킹이 불가능하므로 제외한다.
 * 강좌 종료 시 "모든 출석 마크 기록" 검증의 대상 모수는 이 집합에서 탈퇴한 membership을 뺀 수강생이다
 * (AttendanceTargetEligibilityPolicy).
 */
export const MARKABLE_ENROLLMENT_STATUSES: ReadonlySet<EnrollmentStatus> = new Set<EnrollmentStatus>([
  EnrollmentStatus.APPROVED,
  EnrollmentStatus.WITHDRAWAL_REQUESTED,
]);

/**
 * 결석 판정 대상 상태 — 강좌 종료 시점에 "수강 중이었던" 수강생
 *
 * 종료 finalize 핸들러가 같은 outbox 트랜잭션에서 APPROVED/WITHDRAWAL_REQUESTED를 COMPLETED로
 * 전이시키므로, 재시도(부분 실패 후 커밋) 시 판정 시점에는 대상자가 이미 COMPLETED일 수 있다.
 * COMPLETED를 포함해야 핸들러 실행 순서·재시도 여부와 무관하게 동일한 판정 모수가 산출된다.
 * (LIVE 강좌에서 COMPLETED는 강좌 종료로만 도달한다 — 수강기간 만료 전이는 콘텐츠 강좌 전용.)
 * 중도 이탈자(WITHDRAWN/CANCELLED)는 판정 대상이 아니다.
 */
export const ABSENCE_JUDGMENT_ENROLLMENT_STATUSES: ReadonlySet<EnrollmentStatus> = new Set<EnrollmentStatus>([
  EnrollmentStatus.APPROVED,
  EnrollmentStatus.WITHDRAWAL_REQUESTED,
  EnrollmentStatus.COMPLETED,
]);

/**
 * 전자칠판 교실 컨텍스트 조회의 수강 이력 후보 상태.
 *
 * APPROVED: 수강 확정, WITHDRAWAL_REQUESTED: 철회 요청 중,
 * COMPLETED: 강좌 종료나 수강기간 만료로 종결된 상태.
 * 게시판은 철회 요청과 콘텐츠 기간 만료를 별도로 제한하므로 이 후보 목록을 권한 판정에 사용하지 않는다.
 */
export const COURSE_ACCESS_ELIGIBLE_STATUSES: readonly EnrollmentStatus[] = [
  EnrollmentStatus.APPROVED,
  EnrollmentStatus.WITHDRAWAL_REQUESTED,
  EnrollmentStatus.COMPLETED,
];
