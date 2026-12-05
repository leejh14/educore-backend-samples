/**
 * 전송 계획 상태
 */
export enum DeliveryPlanStatus {
  READY = 'READY',
  CLAIMED = 'CLAIMED',
  SENDING = 'SENDING',
  COMPLETED = 'COMPLETED',
  RETRYING = 'RETRYING',
  FAILED_FINAL = 'FAILED_FINAL',
  CANCELED = 'CANCELED',
}
