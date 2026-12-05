import { raw } from '@mikro-orm/core';

import { NO_TENANT_FILTER_VALUE } from '@shared/constants/tenant-filter.constants';

/**
 * 테넌트 필터 이름 상수
 */
export const TENANT_FILTER_NAME = 'tenant' as const;

/**
 * 테넌트 격리를 위한 MikroORM 글로벌 필터 정의
 *
 * Row-Level 멀티테넌시 전략에 따라 모든 비즈니스 엔티티에 적용됩니다.
 * - users, tenants 테이블은 제외
 * - 기본 활성화 (default: true)
 * - 관리자 기능에서는 필터 비활성화 필요
 *
 * ## 사용법
 *
 * ### 1. ORM Entity에 적용 (tenantId 컬럼이 있는 경우)
 * ```typescript
 * @Entity({ tableName: 'courses' })
 * @Filter(TENANT_FILTER)
 * export class CourseOrmEntity { ... }
 * ```
 *
 * ### 2. 미들웨어에서 파라미터 설정
 * ```typescript
 * em.setFilterParams(TENANT_FILTER_NAME, { tenantId: '...' });
 * ```
 *
 * @see TenantContextMiddleware 테넌트 컨텍스트 미들웨어
 */
export const TENANT_FILTER = {
  name: TENANT_FILTER_NAME,
  cond: (args: { tenantId?: string } = {}) => {
    if (!args.tenantId) {
      // UUID 컬럼에 문자열 sentinel을 비교하지 않고 항상 거짓인 SQL 조건으로 차단한다.
      return { [raw('cast(? as text)', [NO_TENANT_FILTER_VALUE])]: null };
    }
    return { tenantId: args.tenantId };
  },
  default: true,
  args: false,
};

/**
 * ManyToOne 관계로 tenant를 참조하는 엔티티용 필터
 *
 * @example
 * // ORM Entity에 적용 (tenant 관계가 있는 경우)
 * @Entity({ tableName: 'consent_policies' })
 * @Filter(TENANT_RELATION_FILTER)
 * export class ConsentPolicyOrmEntity { ... }
 */
export const TENANT_RELATION_FILTER = {
  name: TENANT_FILTER_NAME,
  cond: (args: { tenantId?: string } = {}) => {
    if (!args.tenantId) {
      // UUID 컬럼에 문자열 sentinel을 비교하지 않고 항상 거짓인 SQL 조건으로 차단한다.
      return { [raw('cast(? as text)', [NO_TENANT_FILTER_VALUE])]: null };
    }
    return { tenant: args.tenantId };
  },
  default: true,
  args: false,
};
