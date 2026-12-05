/**
 * 도메인 이벤트 인터페이스
 */
export interface IDomainEvent {
  readonly outboxEventId?: string;
  dateTimeOccurred: Date;
  getAggregateId?: () => string;
  getIdempotencyKey?: () => string;
}
