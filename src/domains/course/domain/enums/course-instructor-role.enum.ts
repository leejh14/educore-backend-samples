/**
 * 강좌 강사 역할
 *
 * 코스 1개에 N명의 강사 할당 가능 (PRIMARY N명 + ASSISTANT N명)
 * 역할별 권한 차이는 Phase 2에서 정의 예정
 */
export enum CourseInstructorRole {
  /** 주강사 */
  PRIMARY = 'PRIMARY',
  /** 보조강사 */
  ASSISTANT = 'ASSISTANT',
}
