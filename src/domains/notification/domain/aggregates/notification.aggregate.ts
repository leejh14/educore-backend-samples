import { isNonNullish, isNullish } from 'remeda';

import { NotificationSmsPreparedEvent } from '@domains/notification/domain/domain-events/notification-sms-prepared.event';
import type { NotificationCategory } from '@domains/notification/domain/enums/notification-category.enum';
import type { NotificationEventType } from '@domains/notification/domain/enums/notification-event-type.enum';
import { NotificationStatus } from '@domains/notification/domain/enums/notification-status.enum';
import { AggregateRoot } from '@shared/domain/aggregate-root';
import type { BaseEntityProps } from '@shared/domain/base.entity';

export interface CreateNotificationProps {
  type: NotificationEventType;
  category: NotificationCategory;
  recipientId: string;
  sourceEntityType: string | null;
  sourceEntityId: string | null;
  title: string;
  body: string | null;
  link: string | null;
  dedupeKey: string | null;
  scheduleKey: string | null;
}

export interface NotificationProps extends BaseEntityProps {
  type: NotificationEventType;
  category: NotificationCategory;
  recipientId: string;
  sourceEntityType: string | null;
  sourceEntityId: string | null;
  title: string;
  body: string | null;
  link: string | null;
  status: NotificationStatus;
  readAt: Date | null;
  dedupeKey: string | null;
  scheduleKey: string | null;
  doneAt: Date | null;
}

export class Notification extends AggregateRoot {
  private _type: NotificationEventType;
  private _category: NotificationCategory;
  private _recipientId: string;
  private _sourceEntityType: string | null;
  private _sourceEntityId: string | null;
  private _title: string;
  private _body: string | null;
  private _link: string | null;
  private _status: NotificationStatus;
  private _readAt: Date | null;
  private _dedupeKey: string | null;
  private _scheduleKey: string | null;
  private _doneAt: Date | null;

  private constructor(props: NotificationProps) {
    super({
      id: props.id,
      createdAt: props.createdAt,
      updatedAt: props.updatedAt,
    });
    this._type = props.type;
    this._category = props.category;
    this._recipientId = props.recipientId;
    this._sourceEntityType = props.sourceEntityType;
    this._sourceEntityId = props.sourceEntityId;
    this._title = props.title;
    this._body = props.body;
    this._link = props.link;
    this._status = props.status;
    this._readAt = props.readAt;
    this._dedupeKey = props.dedupeKey;
    this._scheduleKey = props.scheduleKey;
    this._doneAt = props.doneAt;
  }

  // --- Getters ---
  get type(): NotificationEventType {
    return this._type;
  }

  get category(): NotificationCategory {
    return this._category;
  }

  get recipientId(): string {
    return this._recipientId;
  }

  get sourceEntityType(): string | null {
    return this._sourceEntityType;
  }

  get sourceEntityId(): string | null {
    return this._sourceEntityId;
  }

  get title(): string {
    return this._title;
  }

  get body(): string | null {
    return this._body;
  }

  get link(): string | null {
    return this._link;
  }

  get status(): NotificationStatus {
    return this._status;
  }

  get readAt(): Date | null {
    return this._readAt;
  }

  get dedupeKey(): string | null {
    return this._dedupeKey;
  }

  get scheduleKey(): string | null {
    return this._scheduleKey;
  }

  get doneAt(): Date | null {
    return this._doneAt;
  }

  // --- Factory Methods ---
  static create(props: CreateNotificationProps): Notification {
    return new Notification({
      type: props.type,
      category: props.category,
      recipientId: props.recipientId,
      sourceEntityType: props.sourceEntityType,
      sourceEntityId: props.sourceEntityId,
      title: props.title,
      body: props.body,
      link: props.link,
      status: NotificationStatus.ACTIVE,
      readAt: null,
      dedupeKey: props.dedupeKey,
      scheduleKey: props.scheduleKey,
      doneAt: null,
    });
  }

  static reconstitute(props: NotificationProps): Notification {
    return new Notification(props);
  }

  // --- Business Methods ---
  prepareCourseAbsenceSms(input: {
    readonly sourceRecordId: string;
    readonly courseId: string;
    readonly effectiveExpiresAt: string;
    readonly scheduledAt: string;
    readonly scheduleKey: string;
  }): void {
    this.addDomainEvent(
      new NotificationSmsPreparedEvent({
        notificationId: this.id,
        sourceRecordId: input.sourceRecordId,
        courseId: input.courseId,
        effectiveExpiresAt: input.effectiveExpiresAt,
        scheduledAt: input.scheduledAt,
        scheduleKey: input.scheduleKey,
      }),
    );
  }

  markAsRead(): void {
    if (isNonNullish(this._readAt)) {
      return;
    }
    this._readAt = new Date();
    this.markAsUpdated();
  }

  markAsDone(): void {
    this.markAsDoneAt(new Date());
  }

  /** 처리 지연이나 재시도로 도착 순서가 사건 순서와 달라질 수 있는 사건 알림은 사건 발생 시각을 완료 시각으로 기록해 수신함이 발생 순서로 정렬되게 한다. */
  markAsDoneAt(doneAt: Date): void {
    if (this._status !== NotificationStatus.ACTIVE) {
      return;
    }
    this._status = NotificationStatus.DONE;
    this._doneAt = doneAt;
    this.markAsUpdated();
  }

  /**
   * 템플릿 렌더링 결과로 title/body를 갱신한다.
   * null이 전달된 필드는 기존 값(fallback)을 유지한다.
   */
  updateContent(title: string | null, body: string | null): void {
    if (isNonNullish(title)) {
      this._title = title;
    }
    if (isNonNullish(body)) {
      this._body = body;
    }
    this.markAsUpdated();
  }

  cancel(): void {
    if (this._status === NotificationStatus.CANCELED) {
      return;
    }
    this._status = NotificationStatus.CANCELED;
    this.markAsUpdated();
  }

  isUnread(): boolean {
    return isNullish(this._readAt);
  }

  isActive(): boolean {
    return this._status === NotificationStatus.ACTIVE;
  }

  isDone(): boolean {
    return this._status === NotificationStatus.DONE;
  }
}
