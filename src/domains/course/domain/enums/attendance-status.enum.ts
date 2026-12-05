/**
 * 출석 마크 상태
 *
 * "미기록(UNRECORDED)"은 DB에 행이 없는 상태로 표현한다 (enum 값 불포함).
 */
export enum AttendanceStatus {
  /** 출석 */
  PRESENT = 'PRESENT',
  /** 결석 */
  ABSENT = 'ABSENT',
}
