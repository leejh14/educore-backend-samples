import { Entity, Enum, Filter, Index, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';

import { NotificationCategory } from '@domains/notification/domain/enums/notification-category.enum';
import { NotificationStatus } from '@domains/notification/domain/enums/notification-status.enum';
import { TENANT_FILTER } from '@shared/infrastructure/filters/tenant.filter';

@Entity({ tableName: 'notifications' })
@Filter(TENANT_FILTER)
@Index({
  name: 'notifications_recipient_status_read_index',
  properties: ['recipientId', 'status', 'readAt'],
})
@Index({
  name: 'notifications_recipient_cursor_index',
  expression: 'create index "notifications_recipient_cursor_index" on "notifications" ("recipient_id", "created_at" desc, "id" desc)',
})
@Index({
  name: 'notifications_recipient_done_cursor_index',
  expression:
    'create index "notifications_recipient_done_cursor_index" on "notifications" ("recipient_id", "done_at" desc, "id" desc) where "done_at" is not null',
})
@Unique({
  name: 'notifications_tenant_dedupe_key_unique',
  expression:
    'create unique index "notifications_tenant_dedupe_key_unique" on "notifications" ("tenant_id", "dedupe_key") where "dedupe_key" is not null',
})
export class NotificationOrmEntity {
  @PrimaryKey({ type: 'uuid' })
  id!: string;

  @Property({ type: 'uuid', index: true })
  tenantId!: string;

  @Property({ length: 80, index: true })
  type!: string;

  @Enum({ items: () => NotificationCategory, nullable: false })
  category!: NotificationCategory;

  @Property({ type: 'uuid' })
  recipientId!: string;

  @Property({ length: 80, nullable: true })
  sourceEntityType!: string | null;

  @Property({ type: 'uuid', nullable: true })
  sourceEntityId!: string | null;

  @Property({ length: 500 })
  title!: string;

  @Property({ type: 'text', nullable: true })
  body!: string | null;

  @Property({ length: 500, nullable: true })
  link!: string | null;

  @Enum(() => NotificationStatus)
  status!: NotificationStatus;

  @Property({ type: 'timestamptz', nullable: true })
  readAt!: Date | null;

  @Property({ length: 300, nullable: true })
  dedupeKey!: string | null;

  @Property({ length: 80, nullable: true })
  scheduleKey!: string | null;

  @Property({ type: 'timestamptz', nullable: true })
  doneAt!: Date | null;

  @Property({ type: 'timestamptz' })
  createdAt!: Date;

  @Property({ type: 'timestamptz', onUpdate: () => new Date() })
  updatedAt!: Date;
}
