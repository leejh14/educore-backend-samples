/**
 * 강좌 상태
 *
 * 상태 전이 규칙 [INV-COURSE-004], [INV-COURSE-045]:
 *
 * 공통:
 * - DRAFT → PENDING (심사 요청)
 * - PENDING → DRAFT (심사 요청 회수)
 * - PENDING → REJECTED (반려)
 * - REJECTED → DRAFT (수정)
 *
 * LIVE 강좌:
 * - PENDING → APPROVED (관리자 승인, 수강신청 대기)
 * - APPROVED → ACTIVE (배치: operationPeriod.startDate 도달)
 * - APPROVED → CANCELLED (폐강/관리자 취소)
 * - APPROVED → DRAFT (관리자 승인 철회)
 * - APPROVED → DELETION_REQUESTED (강사 삭제 요청)
 *
 * CONTENT 강좌:
 * - PENDING → APPROVED → ACTIVE (관리자 승인 즉시 ACTIVE 연쇄 전이)
 *
 * 공통 (운영 이후):
 * - ACTIVE → CLOSED (종료)
 * - ACTIVE → DELETION_REQUESTED (삭제 요청)
 * - DELETION_REQUESTED → CLOSED (삭제 승인)
 * - DELETION_REQUESTED → ACTIVE (삭제 거부)
 */
export enum CourseStatus {
  /** 작성중 (편집 가능) */
  DRAFT = 'DRAFT',
  /** 심사중 */
  PENDING = 'PENDING',
  /** 승인 (LIVE: 수강신청 대기, 학생 노출) */
  APPROVED = 'APPROVED',
  /** 반려 (편집 가능) */
  REJECTED = 'REJECTED',
  /** 운영중 (학생 노출) */
  ACTIVE = 'ACTIVE',
  /** 삭제 요청 (삭제 심사 중) */
  DELETION_REQUESTED = 'DELETION_REQUESTED',
  /** 종료 (학생 노출 - 조회만) */
  CLOSED = 'CLOSED',
  /** 폐강/관리자 취소 (학생 노출 - 조회만) */
  CANCELLED = 'CANCELLED',
}
