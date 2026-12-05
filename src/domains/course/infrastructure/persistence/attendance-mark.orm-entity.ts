import { type Rel } from '@mikro-orm/core';
import { Entity, Enum, Filter, Index, ManyToOne, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { PostgreSqlPlatform } from '@mikro-orm/postgresql';

import { AttendanceIdentityType } from '@domains/course/domain/enums/attendance-identity-type.enum';
import { AttendanceStatus } from '@domains/course/domain/enums/attendance-status.enum';
import { AttendanceOrmEntity } from '@domains/course/infrastructure/persistence/attendance.orm-entity';
import { TENANT_FILTER } from '@shared/infrastructure/filters/tenant.filter';

@Entity({ tableName: 'attendance_marks' })
@Filter(TENANT_FILTER)
@Index({ properties: ['attendance'] })
@Index({ properties: ['classSessionId'] })
@Index({
  name: 'attendance_marks_lesson_identity_unique',
  expression: (_columns, table) =>
    `create unique index "attendance_marks_lesson_identity_unique" on ${new PostgreSqlPlatform().quoteIdentifier(table.qualifiedName)} (tenant_id, attendance_id, lesson_id) where identity_kind = 'LESSON'`,
})
export class AttendanceMarkOrmEntity {
  @Enum({ items: () => AttendanceIdentityType, default: AttendanceIdentityType.LESSON_SESSION })
  identityKind = AttendanceIdentityType.LESSON_SESSION;

  @PrimaryKey({ type: 'uuid' })
  id!: string;

  @Property({ type: 'uuid', index: true })
  tenantId!: string;

  @ManyToOne(() => AttendanceOrmEntity)
  attendance!: Rel<AttendanceOrmEntity>;

  @Property({ type: 'uuid' })
  lessonId!: string;

  @Property({ type: 'uuid' })
  classSessionId!: string;

  @Enum(() => AttendanceStatus)
  status!: AttendanceStatus;

  @Property({ type: 'uuid', nullable: true })
  markedBy!: string | null;

  @Property({ type: 'timestamptz', nullable: true })
  markedAt!: Date | null;

  @Property()
  createdAt!: Date;

  @Property({ onUpdate: () => new Date() })
  updatedAt!: Date;
}
