import { BaseEntity } from '@shared/domain/base.entity';
import type { IDomainEvent } from '@shared/domain/interfaces/domain-event.interface';

/**
 * 집계 루트 기반 클래스
 * 도메인 이벤트를 발생시킬 수 있는 엔티티를 위한 기반 클래스
 */
export abstract class AggregateRoot extends BaseEntity {
  private _domainEvents: IDomainEvent[] = [];

  get domainEvents(): IDomainEvent[] {
    return this._domainEvents;
  }

  protected addDomainEvent(domainEvent: IDomainEvent): void {
    this._domainEvents.push(domainEvent);
  }

  public clearDomainEvents(): void {
    this._domainEvents = [];
  }
}
