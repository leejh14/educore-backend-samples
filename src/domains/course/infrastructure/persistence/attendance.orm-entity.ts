import { Collection } from '@mikro-orm/core';
import { Entity, Enum, Filter, Index, OneToMany, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';

import { AttendanceIdentityType } from '@domains/course/domain/enums/attendance-identity-type.enum';
import { AttendanceMarkOrmEntity } from '@domains/course/infrastructure/persistence/attendance-mark.orm-entity';
import { TENANT_FILTER } from '@shared/infrastructure/filters/tenant.filter';

@Entity({ tableName: 'attendances' })
@Filter(TENANT_FILTER)
@Index({ properties: ['courseId', 'membershipId'] })
export class AttendanceOrmEntity {
  @Enum({ items: () => AttendanceIdentityType, default: AttendanceIdentityType.LESSON_SESSION })
  identityKind = AttendanceIdentityType.LESSON_SESSION;

  @PrimaryKey({ type: 'uuid' })
  id!: string;

  @Property({ type: 'uuid', index: true })
  tenantId!: string;

  @Property({ type: 'uuid', index: true })
  courseId!: string;

  @Property({ type: 'uuid', index: true })
  membershipId!: string;

  @Property({ type: 'float', default: 0 })
  attendanceRate!: number;

  @OneToMany(() => AttendanceMarkOrmEntity, (mark) => mark.attendance, { orphanRemoval: true })
  marks = new Collection<AttendanceMarkOrmEntity>(this);

  @Property()
  createdAt!: Date;

  @Property({ onUpdate: () => new Date() })
  updatedAt!: Date;

  @Property({ version: true })
  version!: number;
}
