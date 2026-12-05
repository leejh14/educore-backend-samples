import { v7 } from 'uuid';

/**
 * 모든 도메인 엔티티의 기반 클래스
 */
export interface BaseEntityProps {
  id?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

export abstract class BaseEntity {
  readonly id: string;

  readonly createdAt: Date;
  private _updatedAt: Date;

  constructor(props: BaseEntityProps = {}) {
    this.id = props.id ?? v7();
    this.createdAt = props.createdAt ?? new Date();
    this._updatedAt = props.updatedAt ?? new Date();
  }

  get updatedAt(): Date {
    return this._updatedAt;
  }

  protected markAsUpdated(): void {
    this._updatedAt = new Date();
  }
}
