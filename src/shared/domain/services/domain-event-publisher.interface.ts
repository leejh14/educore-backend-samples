import type { IDomainEvent } from '@shared/domain/interfaces/domain-event.interface';

/**
 * 도메인 이벤트 발행 인터페이스
 *
 * UseCase에서 도메인 상태 변경 후 이벤트를 발행할 때 사용한다.
 * 구현체는 인프라 계층에서 Outbox 테이블에 이벤트를 persist한다.
 *
 * @Transactional 범위 내에서 호출되어야 하며,
 * em.persist()만 수행하므로 flush는 트랜잭션 커밋 시 자동 처리된다.
 */
export interface IDomainEventPublisher {
  publish(events: readonly IDomainEvent[]): Promise<void>;
}
