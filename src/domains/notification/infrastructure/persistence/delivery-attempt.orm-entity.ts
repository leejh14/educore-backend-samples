import { Entity, Enum, Filter, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';

import { AttemptResult } from '@domains/notification/domain/enums/attempt-result.enum';
import { ChannelType } from '@domains/notification/domain/enums/channel-type.enum';
import { ProviderType } from '@domains/notification/domain/enums/provider-type.enum';
import { TENANT_FILTER } from '@shared/infrastructure/filters/tenant.filter';

@Entity({ tableName: 'notification_delivery_attempts' })
@Filter(TENANT_FILTER)
@Index({
  name: 'nda_plan_attempt_lookup_index',
  expression:
    'create index "nda_plan_attempt_lookup_index" on "notification_delivery_attempts" ("plan_id", "attempt_no" desc, "created_at" desc)',
})
export class DeliveryAttemptOrmEntity {
  @PrimaryKey({ type: 'uuid' })
  id!: string;

  @Property({ type: 'uuid', index: true })
  tenantId!: string;

  @Property({ type: 'uuid' })
  planId!: string;

  @Property()
  attemptNo!: number;

  @Property({ type: 'text' })
  workerId!: string;

  @Enum(() => ProviderType)
  provider!: ProviderType;

  @Enum(() => ChannelType)
  channel!: ChannelType;

  @Property({ type: 'timestamptz' })
  startedAt!: Date;

  @Property({ type: 'timestamptz', nullable: true })
  finishedAt!: Date | null;

  @Property({ type: 'int', nullable: true })
  latencyMs!: number | null;

  @Enum({ items: () => AttemptResult, nullable: true })
  result!: AttemptResult | null;

  @Property({ type: 'jsonb', nullable: true })
  requestPayload!: Record<string, unknown> | null;

  @Property({ type: 'jsonb', nullable: true })
  responsePayload!: Record<string, unknown> | null;

  @Property({ type: 'text', nullable: true })
  providerMessageId!: string | null;

  @Property({ type: 'int', nullable: true })
  httpStatus!: number | null;

  @Property({ type: 'text', nullable: true })
  errorCode!: string | null;

  @Property({ type: 'text', nullable: true })
  errorMessage!: string | null;

  @Property({ type: 'text', nullable: true })
  errorCategory!: string | null;

  @Property({ type: 'text', nullable: true })
  traceId!: string | null;

  @Property({ type: 'timestamptz' })
  createdAt!: Date;

  @Property({ type: 'timestamptz', onUpdate: () => new Date() })
  updatedAt!: Date;
}
