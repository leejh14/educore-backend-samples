// 공개용 재구성: 원본 이벤트 ID를 중복 방지 키 값 객체에 반영한다.
import { InvalidDedupeKeyException } from '@domains/notification/domain/exceptions/invalid-dedupe-key.exception';
import {
  buildNotificationDedupeKey,
  type NotificationDedupeKeyInput,
} from '@domains/notification/domain/value-objects/notification-dedupe-key';
import { ValueObject } from '@shared/domain/value-object';

/**
 * 중복 제거 키 값 객체
 * 원본 이벤트 ID가 없는 알림은 기존 콜론 구분 키를 사용한다.
 */
export class DedupeKey extends ValueObject {
  private constructor(private readonly _value: string) {
    super();
  }

  static create(props: NotificationDedupeKeyInput): DedupeKey {
    const value = buildNotificationDedupeKey(props);
    if (value === null) {
      throw new InvalidDedupeKeyException();
    }
    return new DedupeKey(value);
  }

  static reconstitute(value: string): DedupeKey {
    return new DedupeKey(value);
  }

  get value(): string {
    return this._value;
  }

  toValue(): string {
    return this._value;
  }
}
