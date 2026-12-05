/**
 * 수강신청 승인 전략
 */
export enum ApprovalStrategy {
  /** 선착순 — 정원 이내 자동 승인 */
  FIRST_COME = 'FIRST_COME',
  /** 추첨 — 모집 마감 후 일괄 추첨 */
  LOTTERY = 'LOTTERY',
  /** 수동 승인 — 관리자/강사가 개별 승인 */
  MANUAL = 'MANUAL',
}
