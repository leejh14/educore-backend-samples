import { MikroORM, RequestContext, TransactionPropagation } from '@mikro-orm/core';
import { ReflectMetadataProvider } from '@mikro-orm/decorators/legacy';
import { Migrator } from '@mikro-orm/migrations';
import { type EntityManager, PostgreSqlDriver } from '@mikro-orm/postgresql';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { v7 } from 'uuid';

import { Attendance } from '@domains/course/domain/aggregates/attendance.aggregate';
import { AttendanceStatus } from '@domains/course/domain/enums/attendance-status.enum';
import { AttendanceOrmEntity } from '@domains/course/infrastructure/persistence/attendance.orm-entity';
import { MikroAttendanceRepository } from '@domains/course/infrastructure/persistence/mikro-attendance.repository';
import { OptimisticLockConflictException } from '@shared/application/exceptions/optimistic-lock-conflict.exception';
import { SHARED_ERROR_CODES } from '@shared/constants/error-codes';
import { TENANT_FILTER_NAME } from '@shared/infrastructure/filters/tenant.filter';
import { OutboxMetricsService } from '@shared/infrastructure/observability/outbox-metrics.service';
import { DomainEventOutboxPublisher } from '@shared/infrastructure/outbox/domain-event-outbox-publisher';
import { DomainEventOutboxRegistryService } from '@shared/infrastructure/outbox/domain-event-outbox-registry.service';
import { DomainEventOutboxOrmEntity } from '@shared/infrastructure/outbox/domain-event-outbox.orm-entity';
import { ALL_ORM_ENTITIES } from '@shared/infrastructure/persistence/all-orm-entities';

import { updateTestPostgresPool } from '../../setup/test-postgres-pool';

const TENANT_REQUIRED_MIGRATION = 'Migration20260826094248';
const TENANT_ID = '019a0040-0000-7000-8000-000000000001';
const COURSE_ID = '019a0040-0000-7000-8000-000000000002';
const MEMBERSHIP_ID = '019a0040-0000-7000-8000-000000000003';
const MARKED_BY_MEMBERSHIP_ID = '019a0040-0000-7000-8000-000000000004';

interface Deferred {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

interface PausedTransaction<T> {
  readonly hasPaused: Promise<unknown>;
  readonly result: Promise<T>;
  readonly resume: () => void;
}

interface MarkFixture {
  readonly id: string;
  readonly lessonId: string;
  readonly classSessionId: string;
}

interface AttendanceFixture {
  readonly attendanceId: string;
  readonly marks: readonly MarkFixture[];
}

interface AttendanceSnapshot {
  readonly version: number;
  readonly attendanceRate: number;
  readonly marks: readonly { readonly id: string; readonly status: AttendanceStatus }[];
}

function createDeferred(): Deferred {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('출석 저장의 낙관적 version 검사 실제 PostgreSQL 동작', () => {
  let container: StartedPostgreSqlContainer;
  let orm: MikroORM<PostgreSqlDriver>;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:15.17-alpine')
      .withDatabase('attendance_optimistic_version')
      .withUsername('test')
      .withPassword('test')
      .start();
    orm = await MikroORM.init({
      driver: PostgreSqlDriver,
      clientUrl: container.getConnectionUri(),
      entities: ALL_ORM_ENTITIES,
      metadataProvider: ReflectMetadataProvider,
      extensions: [Migrator],
      migrations: { path: './database/migrations', pathTs: './database/migrations', glob: '!(*.d).{js,ts}' },
      pool: { min: 0, max: 10 },
      driverOptions: { onPoolCreated: updateTestPostgresPool },
    });
    await orm.migrator.up({ to: TENANT_REQUIRED_MIGRATION });
    await orm.em
      .fork()
      .execute(
        "insert into tenants (id, name, slug, status, site_base_url, created_at, updated_at) values (?, '출석 낙관적 잠금 테넌트', 'test-school', 'ACTIVE', 'https://attendance-optimistic-version.example', now(), now())",
        [TENANT_ID],
      );
    await orm.migrator.up();
  }, 600_000);

  afterAll(async () => {
    await orm?.close(true);
    await container?.stop();
  });

  beforeEach(async () => {
    await orm.em.fork().execute('truncate attendance_marks, attendances, domain_event_outbox cascade');
  });

  function createTenantContext<T>(callback: () => Promise<T>): Promise<T> {
    const em = orm.em.fork({ clear: true, useContext: false, keepTransactionContext: false });
    em.setFilterParams(TENANT_FILTER_NAME, { tenantId: TENANT_ID });
    return RequestContext.create(em, callback);
  }

  function createTenantTransaction<T>(work: (em: EntityManager) => Promise<T>): Promise<T> {
    return createTenantContext(async () => {
      const contextEm = RequestContext.getEntityManager() as EntityManager;
      return contextEm.transactional(
        async (transactionEm) => {
          transactionEm.setFilterParams(TENANT_FILTER_NAME, { tenantId: TENANT_ID });
          return work(transactionEm);
        },
        { propagation: TransactionPropagation.REQUIRED, clear: true },
      );
    });
  }

  function createPausedTransaction<T>(
    work: (props: { readonly em: EntityManager; readonly pause: () => Promise<void> }) => Promise<T>,
  ): PausedTransaction<T> {
    const hasPaused = createDeferred();
    const canResume = createDeferred();
    const result = createTenantTransaction((em) =>
      work({
        em,
        pause: async () => {
          hasPaused.resolve();
          await canResume.promise;
        },
      }),
    );
    return { hasPaused: Promise.race([hasPaused.promise, result.catch(() => undefined)]), result, resume: canResume.resolve };
  }

  async function createAttendanceFixture(props: {
    readonly membershipId?: string;
    readonly markCount: number;
  }): Promise<AttendanceFixture> {
    return createTenantTransaction(async (em) => {
      const attendance = Attendance.create({ id: v7(), courseId: COURSE_ID, membershipId: props.membershipId ?? MEMBERSHIP_ID });
      const marks = Array.from({ length: props.markCount }, (): MarkFixture => ({ id: v7(), lessonId: v7(), classSessionId: v7() }));
      for (const mark of marks) {
        updateAttendanceMark({ attendance, mark, status: AttendanceStatus.PRESENT, totalAssignableMarkCount: props.markCount });
      }
      attendance.clearDomainEvents();
      await new MikroAttendanceRepository(em).save(attendance);
      return { attendanceId: attendance.id, marks };
    });
  }

  async function getAttendance(props: {
    readonly repository: MikroAttendanceRepository;
    readonly membershipId?: string;
  }): Promise<Attendance> {
    const attendance = await props.repository.findByCourseIdAndMembershipId(COURSE_ID, props.membershipId ?? MEMBERSHIP_ID);
    expect(attendance).not.toBeNull();
    return attendance as Attendance;
  }

  function getFixtureValue<T>(value: T | null | undefined): T {
    expect(value).not.toBeNull();
    expect(value).toBeDefined();
    return value as T;
  }

  function updateAttendanceMark(props: {
    readonly attendance: Attendance;
    readonly mark: MarkFixture;
    readonly status: AttendanceStatus;
    readonly totalAssignableMarkCount: number;
  }): void {
    props.attendance.markAttendance({
      markId: props.mark.id,
      lessonId: props.mark.lessonId,
      classSessionId: props.mark.classSessionId,
      status: props.status,
      markedBy: MARKED_BY_MEMBERSHIP_ID,
      totalAssignableMarkCount: props.totalAssignableMarkCount,
    });
  }

  async function createOutboxRecords(props: { readonly em: EntityManager; readonly attendance: Attendance }): Promise<void> {
    const publisher = new DomainEventOutboxPublisher(props.em, new OutboxMetricsService(), new DomainEventOutboxRegistryService());
    await publisher.publish(props.attendance.domainEvents);
    props.attendance.clearDomainEvents();
  }

  async function getAttendanceSnapshot(attendanceId: string): Promise<AttendanceSnapshot> {
    return createTenantContext(async () => {
      const contextEm = RequestContext.getEntityManager() as EntityManager;
      const row = await contextEm.findOneOrFail(AttendanceOrmEntity, { id: attendanceId }, { populate: ['marks'] });
      return {
        version: row.version,
        attendanceRate: row.attendanceRate,
        marks: row.marks
          .getItems()
          .map((mark) => ({ id: mark.id, status: mark.status }))
          .sort((left, right) => left.id.localeCompare(right.id)),
      };
    });
  }

  function calculateOutboxCount(): Promise<number> {
    return createTenantContext(() => (RequestContext.getEntityManager() as EntityManager).count(DomainEventOutboxOrmEntity, {}));
  }

  it('다른 기존 mark를 바꾼 늦은 저장은 최초 version 충돌로 거부하고 먼저 commit한 mark와 Outbox만 보존한다', async () => {
    const fixture = await createAttendanceFixture({ markCount: 2 });
    const firstMark = getFixtureValue(fixture.marks[0]);
    const secondMark = getFixtureValue(fixture.marks[1]);
    const late = createPausedTransaction(async ({ em, pause }) => {
      const repository = new MikroAttendanceRepository(em);
      const staleAttendance = await getAttendance({ repository });
      await pause();
      const refreshedOrm = await em.findOneOrFail(AttendanceOrmEntity, { id: fixture.attendanceId }, { refresh: true });
      expect(staleAttendance.version).toBe(1);
      expect(refreshedOrm.version).toBe(2);
      updateAttendanceMark({ attendance: staleAttendance, mark: secondMark, status: AttendanceStatus.ABSENT, totalAssignableMarkCount: 2 });
      await repository.save(staleAttendance);
      await createOutboxRecords({ em, attendance: staleAttendance });
    });
    const lateOutcome = late.result.catch((error: unknown) => error);
    try {
      await late.hasPaused;
      await createTenantTransaction(async (em) => {
        const repository = new MikroAttendanceRepository(em);
        const attendance = await getAttendance({ repository });
        updateAttendanceMark({ attendance, mark: firstMark, status: AttendanceStatus.ABSENT, totalAssignableMarkCount: 2 });
        await repository.save(attendance);
        await createOutboxRecords({ em, attendance });
      });
    } finally {
      late.resume();
    }

    const failure = await lateOutcome;
    expect(failure).toBeInstanceOf(OptimisticLockConflictException);
    expect(failure).toMatchObject({ code: SHARED_ERROR_CODES.CONFLICT_ERROR, retryable: true });
    expect(await getAttendanceSnapshot(fixture.attendanceId)).toEqual({
      version: 2,
      attendanceRate: 50,
      marks: [
        { id: firstMark.id, status: AttendanceStatus.ABSENT },
        { id: secondMark.id, status: AttendanceStatus.PRESENT },
      ].sort((left, right) => left.id.localeCompare(right.id)),
    });
    expect(await calculateOutboxCount()).toBe(1);
  });

  it('서로 다른 신규 mark를 추가한 늦은 저장은 먼저 commit한 출석률과 mark를 덮어쓰지 못한다', async () => {
    const fixture = await createAttendanceFixture({ markCount: 1 });
    const existingMark = getFixtureValue(fixture.marks[0]);
    const firstNewMark: MarkFixture = { id: v7(), lessonId: v7(), classSessionId: v7() };
    const lateNewMark: MarkFixture = { id: v7(), lessonId: v7(), classSessionId: v7() };
    const late = createPausedTransaction(async ({ em, pause }) => {
      const repository = new MikroAttendanceRepository(em);
      const staleAttendance = await getAttendance({ repository });
      await pause();
      updateAttendanceMark({
        attendance: staleAttendance,
        mark: lateNewMark,
        status: AttendanceStatus.ABSENT,
        totalAssignableMarkCount: 3,
      });
      await repository.save(staleAttendance);
    });
    const lateOutcome = late.result.catch((error: unknown) => error);
    try {
      await late.hasPaused;
      await createTenantTransaction(async (em) => {
        const repository = new MikroAttendanceRepository(em);
        const attendance = await getAttendance({ repository });
        updateAttendanceMark({ attendance, mark: firstNewMark, status: AttendanceStatus.PRESENT, totalAssignableMarkCount: 3 });
        await repository.save(attendance);
      });
    } finally {
      late.resume();
    }

    expect(await lateOutcome).toBeInstanceOf(OptimisticLockConflictException);
    expect(await getAttendanceSnapshot(fixture.attendanceId)).toEqual({
      version: 2,
      attendanceRate: 66.67,
      marks: [
        { id: existingMark.id, status: AttendanceStatus.PRESENT },
        { id: firstNewMark.id, status: AttendanceStatus.PRESENT },
      ].sort((left, right) => left.id.localeCompare(right.id)),
    });
  });

  it('같은 mark를 다른 상태로 바꾸는 늦은 저장은 먼저 commit한 상태와 출석률을 덮어쓰지 못한다', async () => {
    const fixture = await createAttendanceFixture({ markCount: 1 });
    const mark = getFixtureValue(fixture.marks[0]);
    const late = createPausedTransaction(async ({ em, pause }) => {
      const repository = new MikroAttendanceRepository(em);
      const staleAttendance = await getAttendance({ repository });
      await pause();
      updateAttendanceMark({ attendance: staleAttendance, mark, status: AttendanceStatus.PRESENT, totalAssignableMarkCount: 1 });
      await repository.save(staleAttendance);
    });
    const lateOutcome = late.result.catch((error: unknown) => error);
    try {
      await late.hasPaused;
      await createTenantTransaction(async (em) => {
        const repository = new MikroAttendanceRepository(em);
        const attendance = await getAttendance({ repository });
        updateAttendanceMark({ attendance, mark, status: AttendanceStatus.ABSENT, totalAssignableMarkCount: 1 });
        await repository.save(attendance);
      });
    } finally {
      late.resume();
    }

    expect(await lateOutcome).toBeInstanceOf(OptimisticLockConflictException);
    expect(await getAttendanceSnapshot(fixture.attendanceId)).toEqual({
      version: 2,
      attendanceRate: 0,
      marks: [{ id: mark.id, status: AttendanceStatus.ABSENT }],
    });
  });

  it('같은 version으로 저장한 뒤 flush 후 새로 조회한 출석은 다시 저장할 수 있다', async () => {
    const fixture = await createAttendanceFixture({ markCount: 2 });
    const firstMark = getFixtureValue(fixture.marks[0]);
    const secondMark = getFixtureValue(fixture.marks[1]);

    await createTenantTransaction(async (em) => {
      const repository = new MikroAttendanceRepository(em);
      const firstAttendance = await getAttendance({ repository });
      updateAttendanceMark({ attendance: firstAttendance, mark: firstMark, status: AttendanceStatus.ABSENT, totalAssignableMarkCount: 2 });
      await repository.save(firstAttendance);
      await em.flush();
      const freshAttendance = await getAttendance({ repository });
      expect(freshAttendance.version).toBe(2);
      updateAttendanceMark({ attendance: freshAttendance, mark: secondMark, status: AttendanceStatus.ABSENT, totalAssignableMarkCount: 2 });
      await repository.save(freshAttendance);
    });

    expect(await getAttendanceSnapshot(fixture.attendanceId)).toEqual({
      version: 3,
      attendanceRate: 0,
      marks: [
        { id: firstMark.id, status: AttendanceStatus.ABSENT },
        { id: secondMark.id, status: AttendanceStatus.ABSENT },
      ].sort((left, right) => left.id.localeCompare(right.id)),
    });
  });

  it('saveCalculatedRates는 하나라도 stale이면 다른 출석률을 일부 반영하지 않는다', async () => {
    const firstFixture = await createAttendanceFixture({ markCount: 1 });
    const secondMembershipId = v7();
    const secondFixture = await createAttendanceFixture({ membershipId: secondMembershipId, markCount: 1 });
    const firstMark = getFixtureValue(firstFixture.marks[0]);
    const secondMark = getFixtureValue(secondFixture.marks[0]);
    const late = createPausedTransaction(async ({ em, pause }) => {
      const repository = new MikroAttendanceRepository(em);
      const staleFirst = await getAttendance({ repository });
      const currentSecond = await getAttendance({ repository, membershipId: secondMembershipId });
      await pause();
      const refreshedOrm = await em.findOneOrFail(AttendanceOrmEntity, { id: firstFixture.attendanceId }, { refresh: true });
      expect(staleFirst.version).toBe(1);
      expect(refreshedOrm.version).toBe(2);
      updateAttendanceMark({ attendance: currentSecond, mark: secondMark, status: AttendanceStatus.ABSENT, totalAssignableMarkCount: 1 });
      await repository.saveCalculatedRates([staleFirst, currentSecond]);
    });
    const lateOutcome = late.result.catch((error: unknown) => error);
    try {
      await late.hasPaused;
      await createTenantTransaction(async (em) => {
        const repository = new MikroAttendanceRepository(em);
        const attendance = await getAttendance({ repository });
        updateAttendanceMark({ attendance, mark: firstMark, status: AttendanceStatus.ABSENT, totalAssignableMarkCount: 1 });
        await repository.save(attendance);
      });
    } finally {
      late.resume();
    }

    expect(await lateOutcome).toBeInstanceOf(OptimisticLockConflictException);
    expect(await getAttendanceSnapshot(firstFixture.attendanceId)).toEqual({
      version: 2,
      attendanceRate: 0,
      marks: [{ id: firstMark.id, status: AttendanceStatus.ABSENT }],
    });
    expect(await getAttendanceSnapshot(secondFixture.attendanceId)).toEqual({
      version: 1,
      attendanceRate: 100,
      marks: [{ id: secondMark.id, status: AttendanceStatus.PRESENT }],
    });
    expect(await calculateOutboxCount()).toBe(0);
  });

  it('flush 뒤 같은 transaction의 stale version 충돌은 mark와 Outbox를 함께 rollback한다', async () => {
    const fixture = await createAttendanceFixture({ markCount: 1 });
    const mark = getFixtureValue(fixture.marks[0]);

    const outcome = await createTenantTransaction(async (em) => {
      const repository = new MikroAttendanceRepository(em);
      const firstAttendance = await getAttendance({ repository });
      const staleAttendance = await getAttendance({ repository });
      expect(firstAttendance).not.toBe(staleAttendance);
      expect(firstAttendance.version).toBe(1);
      expect(staleAttendance.version).toBe(1);
      updateAttendanceMark({ attendance: firstAttendance, mark, status: AttendanceStatus.ABSENT, totalAssignableMarkCount: 1 });
      await repository.save(firstAttendance);
      await createOutboxRecords({ em, attendance: firstAttendance });
      await em.flush();
      const current = await em.findOneOrFail(AttendanceOrmEntity, { id: fixture.attendanceId }, { populate: ['marks'] });
      expect(current.version).toBe(2);
      expect(current.attendanceRate).toBe(0);
      expect(current.marks.getItems()).toMatchObject([{ id: mark.id, status: AttendanceStatus.ABSENT }]);
      expect(await em.count(DomainEventOutboxOrmEntity, {})).toBe(1);
      await repository.save(staleAttendance);
    }).catch((error: unknown) => error);

    expect(outcome).toBeInstanceOf(OptimisticLockConflictException);
    expect(outcome).toMatchObject({ code: SHARED_ERROR_CODES.CONFLICT_ERROR, retryable: true });
    expect(await getAttendanceSnapshot(fixture.attendanceId)).toEqual({
      version: 1,
      attendanceRate: 100,
      marks: [{ id: mark.id, status: AttendanceStatus.PRESENT }],
    });
    expect(await calculateOutboxCount()).toBe(0);
  });
});
