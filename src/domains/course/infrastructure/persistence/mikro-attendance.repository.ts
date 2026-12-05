import { LockMode, RequestContext, TransactionContext } from '@mikro-orm/core';
import { EntityManager } from '@mikro-orm/postgresql';
import { Injectable } from '@nestjs/common';

import { Attendance } from '@domains/course/domain/aggregates/attendance.aggregate';
import type { AttendanceMarkProps } from '@domains/course/domain/entities/attendance-mark.entity';
import { AttendanceStatus } from '@domains/course/domain/enums/attendance-status.enum';
import { AttendanceIdentityConflictException } from '@domains/course/domain/exceptions/attendance-identity-conflict.exception';
import type { CountRecordedMarksInput, IAttendanceRepository } from '@domains/course/domain/repositories/attendance.repository.interface';
import { AttendanceMarkOrmEntity } from '@domains/course/infrastructure/persistence/attendance-mark.orm-entity';
import { AttendanceOrmEntity } from '@domains/course/infrastructure/persistence/attendance.orm-entity';
import { toPersistenceException } from '@shared/infrastructure/persistence/persistence-error.util';
import { requireTenantIdFromFilter } from '@shared/infrastructure/persistence/tenant-filter.util';

@Injectable()
export class MikroAttendanceRepository implements IAttendanceRepository {
  constructor(private readonly rootEm: EntityManager) {}

  async listByCourseMemberships(pairs: readonly { courseId: string; membershipId: string }[]): Promise<Attendance[]> {
    if (pairs.length === 0) return [];
    try {
      const rows = await this.getEntityManager().find(
        AttendanceOrmEntity,
        { $or: pairs.map((pair) => ({ courseId: pair.courseId, membershipId: pair.membershipId })) },
        { populate: ['marks'] },
      );
      return rows.map((row) => this.toDomainEntity(row));
    } catch (error) {
      throw toPersistenceException(error);
    }
  }

  async findByCourseIdAndMembershipId(courseId: string, membershipId: string): Promise<Attendance | null> {
    const em = this.getEntityManager();
    const orm = await em.findOne(AttendanceOrmEntity, { courseId, membershipId }, { populate: ['marks'] });
    return orm ? this.toDomainEntity(orm) : null;
  }

  async findAllByCourseId(courseId: string): Promise<Attendance[]> {
    const em = this.getEntityManager();
    const ormEntities = await em.find(AttendanceOrmEntity, { courseId }, { populate: ['marks'] });
    return ormEntities.map((orm) => this.toDomainEntity(orm));
  }

  async findAllByCourseIds(courseIds: string[]): Promise<Map<string, Attendance[]>> {
    try {
      const result = new Map<string, Attendance[]>(courseIds.map((courseId) => [courseId, []]));
      if (courseIds.length === 0) {
        return result;
      }

      const em = this.getEntityManager();
      const ormEntities = await em.find(AttendanceOrmEntity, { courseId: { $in: courseIds } }, { populate: ['marks'] });
      for (const orm of ormEntities) {
        const attendances = result.get(orm.courseId);
        if (attendances) {
          attendances.push(this.toDomainEntity(orm));
        }
      }

      return result;
    } catch (error) {
      throw toPersistenceException(error);
    }
  }

  async countPresentMarksByMembershipIdAndCourseIds(membershipId: string, courseIds: string[]): Promise<Map<string, number>> {
    try {
      const result = new Map<string, number>(courseIds.map((courseId) => [courseId, 0]));
      if (courseIds.length === 0) return result;

      const em = this.getEntityManager();
      const tenantId = requireTenantIdFromFilter(em);
      const idPlaceholders = courseIds.map(() => '?').join(', ');
      const rows = await em.execute<Array<{ course_id: string; presentCount: string }>>(
        `SELECT a.course_id,
              COUNT(*)::text AS "presentCount"
         FROM attendance_marks am
         JOIN attendances a ON a.id = am.attendance_id
        WHERE a.membership_id = ?
          AND a.course_id IN (${idPlaceholders})
          AND am.status = ?
          AND (am.identity_kind = 'LESSON_SESSION' OR EXISTS (
            SELECT 1 FROM class_session_lessons csl
            JOIN class_sessions cs ON cs.id = csl.class_session_id
            WHERE csl.lesson_id = am.lesson_id AND cs.course_id = a.course_id AND cs.tenant_id = a.tenant_id
          ))
          AND a.tenant_id = ?
          AND am.tenant_id = ?
        GROUP BY a.course_id`,
        [membershipId, ...courseIds, AttendanceStatus.PRESENT, tenantId, tenantId],
      );

      for (const row of rows) {
        result.set(row.course_id, parseInt(row.presentCount, 10));
      }

      return result;
    } catch (error) {
      throw toPersistenceException(error);
    }
  }

  async countPresentByClassSessionIds(classSessionIds: string[]): Promise<Map<string, { presentCount: number; recordedCount: number }>> {
    try {
      const result = new Map<string, { presentCount: number; recordedCount: number }>();
      if (classSessionIds.length === 0) return result;

      const em = this.getEntityManager();
      const tenantId = requireTenantIdFromFilter(em);
      const idPlaceholders = classSessionIds.map(() => '?').join(', ');
      const rows = await em.execute<Array<{ class_session_id: string; recordedCount: string; presentCount: string }>>(
        `SELECT cs.id AS class_session_id,
              COUNT(*)::text AS "recordedCount",
              COUNT(*) FILTER (WHERE am.status = ?) ::text AS "presentCount"
         FROM attendance_marks am
         JOIN attendances a ON a.id = am.attendance_id AND a.tenant_id = am.tenant_id
         JOIN class_sessions cs ON cs.course_id = a.course_id AND cs.tenant_id = a.tenant_id
          AND ((am.identity_kind = 'LESSON_SESSION' AND cs.id = am.class_session_id)
            OR (am.identity_kind = 'LESSON' AND EXISTS (
              SELECT 1 FROM class_session_lessons csl WHERE csl.lesson_id = am.lesson_id AND csl.class_session_id = cs.id
            )))
        WHERE cs.id IN (${idPlaceholders}) AND am.tenant_id = ?
        GROUP BY cs.id`,
        [AttendanceStatus.PRESENT, ...classSessionIds, tenantId],
      );

      for (const row of rows) {
        result.set(row.class_session_id, {
          presentCount: parseInt(row.presentCount, 10),
          recordedCount: parseInt(row.recordedCount, 10),
        });
      }

      return result;
    } catch (error) {
      throw toPersistenceException(error);
    }
  }

  async countRecordedMarks(input: CountRecordedMarksInput): Promise<number> {
    try {
      if (input.membershipIds.length === 0 || input.slots.length === 0) {
        return 0;
      }

      const em = this.getEntityManager();
      const tenantId = requireTenantIdFromFilter(em);
      const slotPlaceholders = input.slots.map(() => '(?::uuid, ?::uuid)').join(', ');
      const membershipPlaceholders = input.membershipIds.map(() => '?::uuid').join(', ');
      const slotParams = input.slots.flatMap((slot) => [slot.lessonId, slot.classSessionId]);
      const rows = await em.execute<Array<{ recordedCount: string }>>(
        `WITH valid_slots(lesson_id, class_session_id) AS (
         VALUES ${slotPlaceholders}
       )
       SELECT COUNT(DISTINCT (a.membership_id, am.lesson_id, CASE WHEN am.identity_kind = 'LESSON_SESSION' THEN am.class_session_id END))::text AS "recordedCount"
         FROM attendance_marks am
         JOIN attendances a ON a.id = am.attendance_id
         JOIN valid_slots vs
           ON vs.lesson_id = am.lesson_id
          AND (
            (am.identity_kind = 'LESSON_SESSION' AND vs.class_session_id = am.class_session_id)
            OR (am.identity_kind = 'LESSON' AND EXISTS (
              SELECT 1 FROM class_session_lessons csl
              JOIN class_sessions cs ON cs.id = csl.class_session_id
              WHERE csl.lesson_id = am.lesson_id
                AND csl.class_session_id = vs.class_session_id
                AND cs.course_id = a.course_id AND cs.tenant_id = a.tenant_id
            ))
          )
        WHERE a.course_id = ?::uuid
          AND a.membership_id IN (${membershipPlaceholders})
          AND am.status IN (?, ?)
          AND a.tenant_id = ?::uuid
          AND am.tenant_id = ?::uuid`,
        [...slotParams, input.courseId, ...input.membershipIds, AttendanceStatus.PRESENT, AttendanceStatus.ABSENT, tenantId, tenantId],
      );

      return parseInt(rows[0]?.recordedCount ?? '0', 10);
    } catch (error) {
      throw toPersistenceException(error);
    }
  }

  async countPresentMarks(input: CountRecordedMarksInput): Promise<Map<string, number>> {
    try {
      const result = new Map<string, number>(input.membershipIds.map((membershipId) => [membershipId, 0]));
      if (input.membershipIds.length === 0 || input.slots.length === 0) {
        return result;
      }

      const em = this.getEntityManager();
      const tenantId = requireTenantIdFromFilter(em);
      const slotPlaceholders = input.slots.map(() => '(?::uuid, ?::uuid)').join(', ');
      const membershipPlaceholders = input.membershipIds.map(() => '?::uuid').join(', ');
      const slotParams = input.slots.flatMap((slot) => [slot.lessonId, slot.classSessionId]);
      const rows = await em.execute<Array<{ membership_id: string; presentCount: string }>>(
        `WITH valid_slots(lesson_id, class_session_id) AS (
         VALUES ${slotPlaceholders}
       )
       SELECT a.membership_id,
              COUNT(DISTINCT (am.lesson_id, CASE WHEN am.identity_kind = 'LESSON_SESSION' THEN am.class_session_id END))::text AS "presentCount"
         FROM attendance_marks am
         JOIN attendances a ON a.id = am.attendance_id
         JOIN valid_slots vs
           ON vs.lesson_id = am.lesson_id
          AND (
            (am.identity_kind = 'LESSON_SESSION' AND vs.class_session_id = am.class_session_id)
            OR (am.identity_kind = 'LESSON' AND EXISTS (
              SELECT 1 FROM class_session_lessons csl
              JOIN class_sessions cs ON cs.id = csl.class_session_id
              WHERE csl.lesson_id = am.lesson_id
                AND csl.class_session_id = vs.class_session_id
                AND cs.course_id = a.course_id AND cs.tenant_id = a.tenant_id
            ))
          )
        WHERE a.course_id = ?::uuid
          AND a.membership_id IN (${membershipPlaceholders})
          AND am.status = ?
          AND a.tenant_id = ?::uuid
          AND am.tenant_id = ?::uuid
        GROUP BY a.membership_id`,
        [...slotParams, input.courseId, ...input.membershipIds, AttendanceStatus.PRESENT, tenantId, tenantId],
      );

      for (const row of rows) {
        result.set(row.membership_id, parseInt(row.presentCount, 10));
      }

      return result;
    } catch (error) {
      throw toPersistenceException(error);
    }
  }

  async save(attendance: Attendance): Promise<void> {
    const em = this.getEntityManager();
    const existing = await em.findOne(AttendanceOrmEntity, { id: attendance.id }, { populate: ['marks'] });

    if (existing) {
      await this.validateLoadedVersion({ ormEntity: existing, attendance });
      this.updateOrmEntity(existing, attendance);
      this.syncMarks(existing, attendance, em);
    } else {
      em.persist(this.toOrmEntity(attendance, em));
    }
  }

  async saveCalculatedRates(attendances: readonly Attendance[]): Promise<void> {
    try {
      if (attendances.length === 0) return;
      const em = this.getEntityManager();
      const ormEntities = await em.find(AttendanceOrmEntity, { id: { $in: attendances.map((attendance) => attendance.id) } });
      const attendancesById = new Map(attendances.map((attendance) => [attendance.id, attendance]));
      if (attendancesById.size !== attendances.length || ormEntities.length !== attendances.length)
        throw new AttendanceIdentityConflictException();
      for (const orm of ormEntities) {
        const attendance = attendancesById.get(orm.id);
        if (attendance === undefined) continue;
        await this.validateLoadedVersion({ ormEntity: orm, attendance });
      }
      for (const orm of ormEntities) {
        const attendance = attendancesById.get(orm.id);
        if (attendance === undefined) continue;
        orm.attendanceRate = attendance.attendanceRate;
        orm.updatedAt = attendance.updatedAt;
      }
    } catch (error) {
      throw toPersistenceException(error);
    }
  }

  // ─── Private ──────────────────────────────────────────────────────────────

  private async validateLoadedVersion(props: { readonly ormEntity: AttendanceOrmEntity; readonly attendance: Attendance }): Promise<void> {
    try {
      await this.getEntityManager().lock(props.ormEntity, LockMode.OPTIMISTIC, props.attendance.version);
    } catch (error) {
      throw toPersistenceException(error);
    }
  }

  private toDomainEntity(orm: AttendanceOrmEntity): Attendance {
    const marks: AttendanceMarkProps[] = orm.marks.getItems().map((m) => ({
      id: m.id,
      lessonId: m.lessonId,
      classSessionId: m.classSessionId,
      status: m.status,
      markedBy: m.markedBy,
      markedAt: m.markedAt,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
    }));

    return Attendance.reconstitute({
      version: orm.version,
      identityKind: orm.identityKind,
      id: orm.id,
      courseId: orm.courseId,
      membershipId: orm.membershipId,
      attendanceRate: orm.attendanceRate,
      marks,
      createdAt: orm.createdAt,
      updatedAt: orm.updatedAt,
    });
  }

  private toOrmEntity(ag: Attendance, em: EntityManager): AttendanceOrmEntity {
    const tenantId = requireTenantIdFromFilter(em);
    const orm = new AttendanceOrmEntity();
    orm.id = ag.id;
    orm.identityKind = ag.identityKind;
    orm.tenantId = tenantId;
    orm.courseId = ag.courseId;
    orm.membershipId = ag.membershipId;
    orm.attendanceRate = ag.attendanceRate;
    orm.createdAt = ag.createdAt;
    orm.updatedAt = ag.updatedAt;

    for (const mark of ag.marks) {
      const markOrm = new AttendanceMarkOrmEntity();
      markOrm.id = mark.id;
      markOrm.identityKind = ag.identityKind;
      markOrm.tenantId = tenantId;
      markOrm.attendance = orm;
      markOrm.lessonId = mark.lessonId;
      markOrm.classSessionId = mark.classSessionId;
      markOrm.status = mark.status;
      markOrm.markedBy = mark.markedBy;
      markOrm.markedAt = mark.markedAt;
      markOrm.createdAt = mark.createdAt;
      markOrm.updatedAt = mark.updatedAt;
      orm.marks.add(markOrm);
    }

    return orm;
  }

  private updateOrmEntity(orm: AttendanceOrmEntity, ag: Attendance): void {
    orm.identityKind = ag.identityKind;
    orm.attendanceRate = ag.attendanceRate;
    orm.updatedAt = ag.updatedAt;
  }

  private syncMarks(orm: AttendanceOrmEntity, ag: Attendance, em: EntityManager): void {
    const existingMap = new Map(orm.marks.getItems().map((m) => [m.id, m]));
    const domainIds = new Set(ag.marks.map((m) => m.id));
    const tenantId = requireTenantIdFromFilter(em);

    for (const mark of ag.marks) {
      const existing = existingMap.get(mark.id);
      if (existing) {
        existing.identityKind = ag.identityKind;
        existing.status = mark.status;
        existing.markedBy = mark.markedBy;
        existing.markedAt = mark.markedAt;
        existing.updatedAt = mark.updatedAt;
      } else {
        const markOrm = new AttendanceMarkOrmEntity();
        markOrm.id = mark.id;
        markOrm.identityKind = ag.identityKind;
        markOrm.tenantId = tenantId;
        markOrm.attendance = orm;
        markOrm.lessonId = mark.lessonId;
        markOrm.classSessionId = mark.classSessionId;
        markOrm.status = mark.status;
        markOrm.markedBy = mark.markedBy;
        markOrm.markedAt = mark.markedAt;
        markOrm.createdAt = mark.createdAt;
        markOrm.updatedAt = mark.updatedAt;
        orm.marks.add(markOrm);
      }
    }

    for (const [id, existing] of existingMap) {
      if (!domainIds.has(id)) {
        orm.marks.remove(existing);
        em.remove(existing);
      }
    }
  }
  private getEntityManager(): EntityManager {
    return (
      (TransactionContext.getEntityManager() as EntityManager | undefined) ??
      (RequestContext.getEntityManager() as EntityManager | undefined) ??
      this.rootEm
    );
  }
}
