import { Entity, Enum, Filter, Index, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';

import { ChannelType } from '@domains/notification/domain/enums/channel-type.enum';
import { DeliveryPlanStatus } from '@domains/notification/domain/enums/delivery-plan-status.enum';
import { ProviderType } from '@domains/notification/domain/enums/provider-type.enum';
import { TENANT_FILTER } from '@shared/infrastructure/filters/tenant.filter';

@Entity({ tableName: 'notification_delivery_plans' })
@Unique({
  properties: ['tenantId', 'originNotificationId', 'channel', 'scheduleKey', 'deliveryGeneration'],
  name: 'uq_course_absence_delivery_generation',
})
@Filter(TENANT_FILTER)
@Index({
  name: 'ndp_status_due_at_index',
  properties: ['status', 'dueAt'],
})
@Index({
  name: 'ndp_status_retry_at_index',
  expression:
    'create index "ndp_status_retry_at_index" on "notification_delivery_plans" ("status", "retry_at") where "retry_at" is not null',
})
@Index({
  name: 'ndp_stuck_claimed_index',
  expression: `create index "ndp_stuck_claimed_index" on "notification_delivery_plans" ("status", "locked_until") where "status" = 'CLAIMED'`,
})
@Index({
  name: 'ndp_stuck_sending_index',
  expression: `create index "ndp_stuck_sending_index" on "notification_delivery_plans" ("status", "sending_at") where "status" = 'SENDING'`,
})
@Index({
  name: 'ndp_job_not_scheduled_index',
  expression: `create index "ndp_job_not_scheduled_index" on "notification_delivery_plans" ("status", "due_at") where "job_scheduled_at" is null and "status" in ('READY', 'RETRYING')`,
})
export class DeliveryPlanOrmEntity {
  @Property({ type: 'uuid', nullable: true }) originNotificationId!: string | null;
  @Property({ type: 'integer', nullable: true }) deliveryGeneration!: number | null;
  @PrimaryKey({ type: 'uuid' })
  id!: string;

  @Property({ type: 'uuid', index: true })
  tenantId!: string;

  @Property({ length: 120 })
  scheduleKey!: string;

  @Enum(() => ProviderType)
  provider!: ProviderType;

  @Enum(() => ChannelType)
  channel!: ChannelType;

  @Property({ length: 120, nullable: true })
  templateKey!: string | null;

  @Property({ type: 'int', nullable: true })
  templateVersion!: number | null;

  @Property({ type: 'jsonb', nullable: true })
  payload!: Record<string, unknown> | null;

  @Property({ type: 'jsonb', nullable: true })
  meta!: Record<string, unknown> | null;

  @Property({ type: 'timestamptz', nullable: true })
  anchorAt!: Date | null;

  @Property({ type: 'timestamptz' })
  dueAt!: Date;

  @Property({ type: 'timestamptz', nullable: true })
  retryAt!: Date | null;

  @Enum(() => DeliveryPlanStatus)
  status!: DeliveryPlanStatus;

  @Property({ type: 'text', nullable: true })
  lockedBy!: string | null;

  @Property({ type: 'timestamptz', nullable: true })
  lockedUntil!: Date | null;

  @Property()
  attemptNo!: number;

  @Property()
  maxAttempts!: number;

  @Property({ type: 'smallint', default: 10 })
  priority!: number;

  @Property()
  cancelRequested!: boolean;

  @Property({ type: 'timestamptz', nullable: true })
  sendingAt!: Date | null;

  @Property({ type: 'timestamptz', nullable: true })
  completedAt!: Date | null;

  @Property({ type: 'timestamptz', nullable: true })
  canceledAt!: Date | null;

  @Property({ type: 'text', nullable: true })
  lastErrorCode!: string | null;

  @Property({ type: 'text', nullable: true })
  lastErrorMessage!: string | null;

  @Property({ default: 0 })
  recipientCount!: number;

  @Property({ default: 0 })
  successCount!: number;

  @Property({ default: 0 })
  failureCount!: number;

  @Property({ type: 'timestamptz', nullable: true })
  jobScheduledAt!: Date | null;

  @Property({ type: 'timestamptz' })
  createdAt!: Date;

  @Property({ type: 'timestamptz', onUpdate: () => new Date() })
  updatedAt!: Date;
}
