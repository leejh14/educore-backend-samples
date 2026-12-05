import { isNullish } from 'remeda';

/**
 * 모든 값 객체의 기반 클래스
 * 값 객체는 불변이어야 하며, ID를 가지지 않습니다
 */
export abstract class ValueObject {
  public abstract toValue(): unknown;

  public equals(vo?: ValueObject): boolean {
    if (isNullish(vo)) {
      return false;
    }

    if (vo.constructor.name !== this.constructor.name) {
      return false;
    }

    return JSON.stringify(this.toValue()) === JSON.stringify(vo.toValue());
  }
}
