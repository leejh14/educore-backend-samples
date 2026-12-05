/**
 * 밀당 플랫폼 콘텐츠 동기화 상태
 *
 * fillCustomCurriculum → CSM OPEN 처리까지의 비동기 워크플로우 상태를 추적합니다.
 * FE는 이 값을 기반으로 "콘텐츠 준비 중" / "학습 가능" / "동기화 실패" UI를 분기합니다.
 */
export enum PlatformContentStatus {
  /** 플랫폼 연동 대상 아님 (매핑 없거나 LIVE 강좌) */
  NONE = 'NONE',
  /** fillCustomCurriculum 호출됨, CSM OPEN 대기 중 */
  SYNCING = 'SYNCING',
  /** CSM 공개 완료, 학생 학습 가능 */
  READY = 'READY',
  /** 동기화 최종 실패 */
  FAILED = 'FAILED',
}
