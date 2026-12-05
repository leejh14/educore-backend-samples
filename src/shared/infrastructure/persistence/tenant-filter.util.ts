import type { EntityManager } from '@mikro-orm/postgresql';

import { ForbiddenException } from '@shared/exceptions/forbidden.exception';
import { TENANT_FILTER_NAME } from '@shared/infrastructure/filters/tenant.filter';

/**
 * MikroORM EntityManager의 글로벌 필터 파라미터에서 tenantId를 추출한다.
 * fail-closed: tenantId가 없으면 ForbiddenException을 던진다.
 *
 * @see TenantContextMiddleware 요청 진입 시 em.setFilterParams()로 tenantId 설정
 */
export function requireTenantIdFromFilter(em: EntityManager): string {
  const tenantId = getTenantIdFromFilter(em);
  if (!tenantId) {
    throw new ForbiddenException({ message: '테넌트 컨텍스트가 필요합니다.' });
  }
  return tenantId;
}

/**
 * MikroORM EntityManager의 글로벌 필터 파라미터에서 tenantId를 추출한다.
 * 테넌트 컨텍스트가 없을 수 있는 환경(Outbox 핸들러, 웹훅 콜백 등)에서 사용한다.
 */
export function getTenantIdFromFilter(em: EntityManager): string | null {
  const params = em.getFilterParams<{ tenantId?: string }>(TENANT_FILTER_NAME);
  return params?.tenantId ?? null;
}
