/**
 * 차시 상태 — 배정된 수업(ClassSession)의 완료/되돌림에 연동되는 진행 상태
 * 수강률 계산과는 무관하다.
 */
export enum LessonStatus {
  /** 예정 */
  PENDING = 'PENDING',
  /** 진행중 */
  IN_PROGRESS = 'IN_PROGRESS',
  /** 완료 */
  COMPLETED = 'COMPLETED',
}
