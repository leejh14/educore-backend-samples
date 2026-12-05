/**
 * 이수 판정 상태
 */
export enum CompletionStatus {
  /** 아직 이수/미이수 판정 불가 (남은 수업으로 기준 달성 가능) */
  PENDING = 'PENDING',
  /** 출석률 >= minAttendanceRate */
  COMPLETED = 'COMPLETED',
  /** 남은 수업 전부 출석해도 기준 미달 */
  INCOMPLETE = 'INCOMPLETE',
}
