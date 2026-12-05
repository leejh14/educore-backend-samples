import { Entity, Enum, Filter, Index, ManyToOne, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';

import { DeliveryPlanRecipientStatus } from '@domains/notification/domain/enums/delivery-plan-recipient-status.enum';
import { DeliveryPlanOrmEntity } from '@domains/notification/infrastructure/persistence/delivery-plan.orm-entity';
import { NotificationOrmEntity } from '@domains/notification/infrastructure/persistence/notification.orm-entity';
import { TENANT_FILTER } from '@shared/infrastructure/filters/tenant.filter';

@Entity({ tableName: 'delivery_plan_recipients' })
@Filter(TENANT_FILTER)
@Unique({
  name: 'dpr_plan_notification_unique',
  properties: ['planId', 'notificationId'],
})
@Index({
  name: 'dpr_plan_status_index',
  properties: ['planId', 'status'],
})
@Index({
  name: 'dpr_notification_id_index',
  properties: ['notificationId'],
})
@Index({
  name: 'dpr_recipient_id_index',
  properties: ['recipientId'],
})
export class DeliveryPlanRecipientOrmEntity {
  @PrimaryKey({ type: 'uuid' })
  id!: string;

  @Property({ type: 'uuid', index: true })
  tenantId!: string;

  @ManyToOne(() => DeliveryPlanOrmEntity, { mapToPk: true, fieldName: 'plan_id' })
  planId!: string;

  @ManyToOne(() => NotificationOrmEntity, { mapToPk: true, fieldName: 'notification_id' })
  notificationId!: string;

  @Property({ type: 'uuid' })
  recipientId!: string;

  @Property({ type: 'text', nullable: true })
  recipientAddressRef!: string | null;

  @Property({ type: 'text', nullable: true })
  recipientAddress!: string | null;

  @Enum(() => DeliveryPlanRecipientStatus)
  status!: DeliveryPlanRecipientStatus;

  @Property({ type: 'text', nullable: true })
  providerMessageId!: string | null;

  @Property({ type: 'text', nullable: true })
  errorCode!: string | null;

  @Property({ type: 'text', nullable: true })
  errorMessage!: string | null;

  @Property({ type: 'boolean', nullable: true })
  isRetryable!: boolean | null;

  @Property({ type: 'timestamptz' })
  createdAt!: Date;

  @Property({ type: 'timestamptz', onUpdate: () => new Date() })
  updatedAt!: Date;
}
