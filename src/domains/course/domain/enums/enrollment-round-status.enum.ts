/**
 * 모집회차 상태
 *
 * DRAFT → SCHEDULED (via ACTIVATE)
 * DRAFT → CANCELLED
 * SCHEDULED → OPEN → CLOSED
 *                  → CANCELLED
 */
export enum EnrollmentRoundStatus {
  /** 초안 (아직 확정되지 않은 모집회차) */
  DRAFT = 'DRAFT',
  /** 모집 예정 (enrollmentPeriod 시작 전, 스케줄러에 의해 OPEN 전이) */
  SCHEDULED = 'SCHEDULED',
  /** 모집 중 (신청 접수 가능) */
  OPEN = 'OPEN',
  /** 모집 마감 */
  CLOSED = 'CLOSED',
  /** 모집 취소 */
  CANCELLED = 'CANCELLED',
}
