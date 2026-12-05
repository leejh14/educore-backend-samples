/**
 * 알림 도메인 분류.
 *
 * 알림의 비즈니스 맥락(수강, 주의, 수업 정보, 커뮤니케이션, 시스템)을
 * 구분하기 위한 taxonomy다.
 */
export enum NotificationCategory {
  ENROLLMENT = 'ENROLLMENT',
  CAUTION = 'CAUTION',
  CLASS_INFO = 'CLASS_INFO',
  COMMUNICATION = 'COMMUNICATION',
  SYSTEM = 'SYSTEM',
}
