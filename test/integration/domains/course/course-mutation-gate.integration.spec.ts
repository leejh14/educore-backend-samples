// 공개용 발췌: 출석 잠금의 병렬성·직렬화·상호 배제·롤백을 확인하는 네 사례를 남겼습니다.
import { MikroORM, RequestContext, TransactionContext } from '@mikro-orm/core';
import { ReflectMetadataProvider } from '@mikro-orm/decorators/legacy';
import type { EntityManager } from '@mikro-orm/postgresql';
import { EntityManager as RuntimeEntityManager } from '@mikro-orm/postgresql';
import { PostgreSqlDriver } from '@mikro-orm/postgresql';

import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { v7 } from 'uuid';

import { MembershipStatusValue } from '@domains/course/application/acl/membership-context.acl.interface';

import { MarkAttendanceUseCase } from '@domains/course/application/use-cases/commands/mark-attendance.use-case';

import { UpdateClassSessionStatusUseCase } from '@domains/course/application/use-cases/commands/update-class-session-status.use-case';

import { Attendance } from '@domains/course/domain/aggregates/attendance.aggregate';
import type { CourseProps } from '@domains/course/domain/aggregates/course.aggregate';
import { Course } from '@domains/course/domain/aggregates/course.aggregate';

import { COURSE_ERROR_CODES } from '@domains/course/domain/constants/error-codes';
import { ApprovalStrategy } from '@domains/course/domain/enums/approval-strategy.enum';
import { AttendanceIdentityType } from '@domains/course/domain/enums/attendance-identity-type.enum';
import { AttendanceStatus } from '@domains/course/domain/enums/attendance-status.enum';
import { ClassSessionStatus } from '@domains/course/domain/enums/class-session-status.enum';

import { CourseInstructorRole } from '@domains/course/domain/enums/course-instructor-role.enum';
import { CourseStatus } from '@domains/course/domain/enums/course-status.enum';
import { CourseType } from '@domains/course/domain/enums/course-type.enum';

import { EnrollmentRoundStatus } from '@domains/course/domain/enums/enrollment-round-status.enum';
import { EnrollmentStatus } from '@domains/course/domain/enums/enrollment-status.enum';
import { EnrollmentType } from '@domains/course/domain/enums/enrollment-type.enum';
import { LessonStatus } from '@domains/course/domain/enums/lesson-status.enum';
import { PlatformContentStatus } from '@domains/course/domain/enums/platform-content-status.enum';
import { InvalidCourseStatusTransitionException } from '@domains/course/domain/exceptions/invalid-course-status-transition.exception';

import { CourseTitle } from '@domains/course/domain/value-objects/course-title.vo';
import { LessonOrder } from '@domains/course/domain/value-objects/lesson-order.vo';

import { AttendanceOrmEntity } from '@domains/course/infrastructure/persistence/attendance.orm-entity';

import { CourseOrmEntity } from '@domains/course/infrastructure/persistence/course.orm-entity';
import { EnrollmentRoundOrmEntity } from '@domains/course/infrastructure/persistence/enrollment-round.orm-entity';
import { EnrollmentOrmEntity } from '@domains/course/infrastructure/persistence/enrollment.orm-entity';

import { MikroAttendanceRepository } from '@domains/course/infrastructure/persistence/mikro-attendance.repository';
import { MikroClassroomRepository } from '@domains/course/infrastructure/persistence/mikro-classroom.repository';

import { MikroCourseRepository } from '@domains/course/infrastructure/persistence/mikro-course.repository';
import { MikroEnrollmentRoundRepository } from '@domains/course/infrastructure/persistence/mikro-enrollment-round.repository';

import { CourseMutationGateService } from '@domains/course/infrastructure/services/course-mutation-gate.service';
import { TechnicalException } from '@shared/application/exceptions/technical.exception';
import { SHARED_ERROR_CODES } from '@shared/constants/error-codes';

import { TENANT_FILTER_NAME } from '@shared/infrastructure/filters/tenant.filter';
import { OutboxMetricsService } from '@shared/infrastructure/observability/outbox-metrics.service';
import { DomainEventOutboxPublisher } from '@shared/infrastructure/outbox/domain-event-outbox-publisher';
import { DomainEventOutboxRegistryService } from '@shared/infrastructure/outbox/domain-event-outbox-registry.service';
import { DomainEventOutboxOrmEntity } from '@shared/infrastructure/outbox/domain-event-outbox.orm-entity';

import { ALL_ENTITIES } from '../../setup/all-entities';
import { startPostgresContainer } from '../../setup/create-test-app';
import { updateTestPostgresPool } from '../../setup/test-postgres-pool';

const TENANT_ID = '01950000-0000-7000-8000-000000000001';
const COURSE_ID = '01950000-0000-7000-8000-000000000011';
const INSTRUCTOR_ID = '01950000-0000-7000-8000-000000000021';
const INSTRUCTOR_ASSIGNMENT_ID = '01950000-0000-7000-8000-000000000022';
const LESSON_ID = '01950000-0000-7000-8000-000000000031';
const SESSION_A_ID = '01950000-0000-7000-8000-000000000041';
const CREATED_AT = new Date('2026-01-01T00:00:00.000Z');
const TIMEZONE = 'Asia/Seoul';

describe('Course 변경 점유 PostgreSQL 통합', () => {
  let container: StartedPostgreSqlContainer;
  let orm: MikroORM<PostgreSqlDriver>;
  let em: EntityManager;
  beforeAll(async () => {
    container = await startPostgresContainer();
    orm = await MikroORM.init({
      driverOptions: { onPoolCreated: updateTestPostgresPool },
      driver: PostgreSqlDriver,
      metadataProvider: ReflectMetadataProvider,
      host: container.getHost(),
      port: container.getMappedPort(5432),
      user: container.getUsername(),
      password: container.getPassword(),
      dbName: container.getDatabase(),
      entities: ALL_ENTITIES,
      allowGlobalContext: true,
      debug: false,
    });
    await orm.schema.create();
    em = orm.em;
  }, 60_000);

  beforeEach(async () => {
    await orm.schema.refresh();
    em = orm.em.fork();
    em.setFilterParams(TENANT_FILTER_NAME, { tenantId: TENANT_ID });
    const repository = new MikroCourseRepository(em);
    await repository.save(createCourse());
    await em.flush();
    em.clear();
  });

  afterAll(async () => {
    if (orm) await orm.close(true);
    if (container) await container.stop();
  }, 30_000);

  function execute(handler: () => Promise<{ id: string }>, requestId = v7()): Promise<{ id: string }> {
    return RequestContext.create(em, async () =>
      new CourseMutationGateService(em).executeTimetable({
        input: {
          courseId: COURSE_ID,
          requestId,
          actorMembershipId: INSTRUCTOR_ID,
          requestContent: 'same-input',
        },
        handler: handler,
      }),
    );
  }

  async function updateTitle(title: string): Promise<{ id: string }> {
    const tx = TransactionContext.getEntityManager();
    if (tx === undefined)
      throw new TechnicalException({
        code: SHARED_ERROR_CODES.TECHNICAL_ERROR,
        message: '업무 transaction context 누락',
        cause: new Error('injected test failure'),
        retryable: false,
      });
    const course = await tx.findOneOrFail(CourseOrmEntity, { id: COURSE_ID });
    course.title = title;
    await tx.flush();
    return { id: COURSE_ID };
  }

  async function persistAttendanceMark(props: { membershipId: string; shouldFail?: boolean }): Promise<string> {
    const tx = TransactionContext.getEntityManager();
    if (!(tx instanceof RuntimeEntityManager))
      throw new TechnicalException({
        code: SHARED_ERROR_CODES.TECHNICAL_ERROR,
        message: '출석 transaction context 누락',
        cause: new Error('injected test failure'),
        retryable: false,
      });
    const repository = new MikroAttendanceRepository(tx);
    const attendance = Attendance.create({
      id: v7(),
      courseId: COURSE_ID,
      membershipId: props.membershipId,
      identityKind: AttendanceIdentityType.LESSON_SESSION,
    });
    attendance.markAttendance({
      markId: v7(),
      lessonId: LESSON_ID,
      classSessionId: SESSION_A_ID,
      status: AttendanceStatus.PRESENT,
      markedBy: INSTRUCTOR_ID,
      totalAssignableMarkCount: 1,
      assignedLessonIds: new Set([LESSON_ID]),
    });
    await repository.save(attendance);
    const publisher = new DomainEventOutboxPublisher(tx, new OutboxMetricsService(), new DomainEventOutboxRegistryService());
    await publisher.publish(attendance.domainEvents);
    attendance.clearDomainEvents();
    await tx.flush();
    if (props.shouldFail === true)
      throw new TechnicalException({
        code: SHARED_ERROR_CODES.TECHNICAL_ERROR,
        message: '출석 handler 강제 실패',
        cause: new Error('injected test failure'),
        retryable: false,
      });
    return attendance.id;
  }

  async function waitForBlockedCourseMutation(queryFragment: 'courses' | 'pg_advisory_xact_lock'): Promise<void> {
    const observer = em.fork();
    const queryPattern = `%${queryFragment}%`;
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const blocked = await observer.execute<Array<{ query: string }>>(
        `select query
           from pg_stat_activity
          where datname = current_database()
            and pid <> pg_backend_pid()
            and wait_event_type = 'Lock'
            and cardinality(pg_blocking_pids(pid)) > 0
            and lower(query) like lower(?)`,
        [queryPattern],
      );
      if (blocked.length > 0) return;
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 25);
      });
    }
    throw new TechnicalException({
      code: SHARED_ERROR_CODES.TECHNICAL_ERROR,
      message: `PostgreSQL이 ${queryFragment} 잠금 대기를 관측하지 못했습니다.`,
      cause: new Error('lock wait was not observed'),
      retryable: false,
    });
  }

  async function prepareCompletedClassSession(): Promise<void> {
    const courses = new MikroCourseRepository(em);
    const course = await courses.findById(COURSE_ID);
    if (course === null)
      throw new TechnicalException({
        code: SHARED_ERROR_CODES.TECHNICAL_ERROR,
        message: '강좌 fixture 누락',
        cause: new Error('course fixture missing'),
        retryable: false,
      });
    course.addClassSession({
      id: SESSION_A_ID,
      courseId: COURSE_ID,
      date: new Date('2026-09-18T00:00:00Z'),
      startTime: '09:00:00',
      endTime: '10:00:00',
    });
    course.assignLessonToClassSession(LESSON_ID, SESSION_A_ID);
    course.completeClassSession(SESSION_A_ID);
    course.clearDomainEvents();
    await courses.save(course);
    await em.flush();
    em.clear();
  }

  async function seedApprovedEnrollment(membershipId: string): Promise<void> {
    const round = new EnrollmentRoundOrmEntity();
    round.id = v7();
    round.tenantId = TENANT_ID;
    round.courseId = COURSE_ID;
    round.roundNumber = 1;
    round.name = null;
    round.approvalStrategy = ApprovalStrategy.FIRST_COME;
    round.capacity = 30;
    round.waitlistPolicy = null;
    round.enrollmentPeriod = null;
    round.status = EnrollmentRoundStatus.OPEN;
    round.createdAt = CREATED_AT;
    round.updatedAt = CREATED_AT;
    round.waitlistRejectionAt = null;
    round.openingScheduleRevision = 0;
    round.openingScheduleEffectiveAt = null;
    const enrollment = new EnrollmentOrmEntity();
    enrollment.id = v7();
    enrollment.tenantId = TENANT_ID;
    enrollment.enrollmentRound = round;
    enrollment.membershipId = membershipId;
    enrollment.type = EnrollmentType.INDIVIDUAL;
    enrollment.status = EnrollmentStatus.APPROVED;
    enrollment.appliedAt = CREATED_AT;
    enrollment.processedAt = CREATED_AT;
    enrollment.processedBy = INSTRUCTOR_ID;
    enrollment.rejectionReason = null;
    enrollment.cancellationReason = null;
    enrollment.diligenceAcknowledged = false;
    enrollment.commitmentNote = null;
    enrollment.absencePolicyAcknowledged = null;
    enrollment.accessExpiresAt = null;
    enrollment.opportunityOfferedAt = null;
    enrollment.extraQuota = false;
    enrollment.createdAt = CREATED_AT;
    enrollment.updatedAt = CREATED_AT;
    em.persist([round, enrollment]);
    await em.flush();
    em.clear();
  }

  function createMarkAttendanceUseCase(rootEm: EntityManager): MarkAttendanceUseCase {
    return new MarkAttendanceUseCase(
      new MikroCourseRepository(rootEm),
      new MikroEnrollmentRoundRepository(rootEm),
      new MikroAttendanceRepository(rootEm),
      {
        getMembershipsByIds: async (membershipIds: string[]) =>
          membershipIds.map((membershipId) => ({
            id: membershipId,
            userId: v7(),
            roles: [],
            status: MembershipStatusValue.ACTIVE,
            joinedAt: CREATED_AT,
            policyAgreements: [],
            name: null,
            createdAt: CREATED_AT,
            updatedAt: CREATED_AT,
          })),
      } as unknown as ConstructorParameters<typeof MarkAttendanceUseCase>[3],
      rootEm,
      new DomainEventOutboxPublisher(rootEm, new OutboxMetricsService(), new DomainEventOutboxRegistryService()),
    );
  }

  async function awaitHandlerEntry(props: { entered: Promise<void>; task: Promise<unknown>; description: string }): Promise<void> {
    await Promise.race([
      props.entered,
      props.task.then(
        () =>
          Promise.reject(
            new TechnicalException({
              code: SHARED_ERROR_CODES.TECHNICAL_ERROR,
              message: `${props.description}가 rendezvous 전에 종료되었습니다.`,
              cause: new Error('handler completed before rendezvous'),
              retryable: false,
            }),
          ),
        (error: unknown) => Promise.reject(error),
      ),
    ]);
  }

  function observeTask<T>(
    task: Promise<T>,
  ): Promise<{ readonly isFulfilled: true; readonly value: T } | { readonly isFulfilled: false; readonly error: unknown }> {
    return task.then(
      (value) => ({ isFulfilled: true, value }),
      (error: unknown) => ({ isFulfilled: false, error }),
    );
  }

  function runAttendanceHandler<T>(props: { membershipId: string; handler: () => Promise<T>; rootEm?: EntityManager }): Promise<T> {
    const attendanceEm = props.rootEm ?? em.fork();
    attendanceEm.setFilterParams(TENANT_FILTER_NAME, { tenantId: TENANT_ID });
    return RequestContext.create(attendanceEm, async () =>
      new CourseMutationGateService(attendanceEm).run({
        input: { courseIds: [COURSE_ID], attendanceMembershipId: props.membershipId },
        handler: props.handler,
      }),
    );
  }

  it('서로 다른 수강생 출석 handler는 Course SHARE 잠금에서 함께 진입하고 각 출석을 저장한다', async () => {
    const firstMembershipId = v7();
    const secondMembershipId = v7();
    let signalFirstEntered: () => void = () => undefined;
    const firstEntered = new Promise<void>((resolve) => {
      signalFirstEntered = resolve;
    });
    let signalSecondEntered: () => void = () => undefined;
    const secondEntered = new Promise<void>((resolve) => {
      signalSecondEntered = resolve;
    });
    let releaseHandlers: () => void = () => undefined;
    const handlersReleased = new Promise<void>((resolve) => {
      releaseHandlers = resolve;
    });
    const courseVersion = (await em.findOneOrFail(CourseOrmEntity, { id: COURSE_ID })).version;

    const first = runAttendanceHandler({
      membershipId: firstMembershipId,
      handler: async () => {
        await persistAttendanceMark({ membershipId: firstMembershipId });
        signalFirstEntered();
        await handlersReleased;
      },
    });
    let second: Promise<void> | undefined;
    try {
      await awaitHandlerEntry({ entered: firstEntered, task: first, description: '첫 출석 handler' });
      second = runAttendanceHandler({
        membershipId: secondMembershipId,
        handler: async () => {
          await persistAttendanceMark({ membershipId: secondMembershipId });
          signalSecondEntered();
          await handlersReleased;
        },
      });
      await awaitHandlerEntry({ entered: secondEntered, task: second, description: '두 번째 출석 handler' });
      releaseHandlers();
      await Promise.all([first, second]);

      em.clear();
      expect(await em.count(AttendanceOrmEntity, { courseId: COURSE_ID })).toBe(2);
      expect(await em.count(DomainEventOutboxOrmEntity, {})).toBe(2);
      expect((await em.findOneOrFail(CourseOrmEntity, { id: COURSE_ID })).version).toBe(courseVersion);
    } finally {
      releaseHandlers();
      await Promise.allSettled([first, ...(second === undefined ? [] : [second])]);
    }
  });

  it('같은 수강생 출석 handler는 advisory lock 뒤 기존 Attendance를 재사용한다', async () => {
    const membershipId = v7();
    let signalFirstEntered: () => void = () => undefined;
    const firstEntered = new Promise<void>((resolve) => {
      signalFirstEntered = resolve;
    });
    let releaseFirst: () => void = () => undefined;
    const firstReleased = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let isSecondObservedExisting = false;
    const first = runAttendanceHandler({
      membershipId,
      handler: async () => {
        const attendanceId = await persistAttendanceMark({ membershipId });
        signalFirstEntered();
        await firstReleased;
        return attendanceId;
      },
    });
    let second: Promise<string | null> | undefined;
    try {
      await awaitHandlerEntry({ entered: firstEntered, task: first, description: '첫 출석 handler' });
      second = runAttendanceHandler({
        membershipId,
        handler: async () => {
          const existing = await new MikroAttendanceRepository(em).findByCourseIdAndMembershipId(COURSE_ID, membershipId);
          isSecondObservedExisting = existing !== null;
          return existing?.id ?? null;
        },
      });
      await waitForBlockedCourseMutation('pg_advisory_xact_lock');
      releaseFirst();
      const [firstAttendanceId, secondAttendanceId] = await Promise.all([first, second]);

      em.clear();
      expect(isSecondObservedExisting).toBe(true);
      expect(secondAttendanceId).toBe(firstAttendanceId);
      expect(await em.count(AttendanceOrmEntity, { courseId: COURSE_ID, membershipId })).toBe(1);
    } finally {
      releaseFirst();
      await Promise.allSettled([first, ...(second === undefined ? [] : [second])]);
    }
  });

  it('exclusive와 shared 출석 handler는 서로의 commit 뒤 최신 상태를 다시 확인한다', async () => {
    await prepareCompletedClassSession();
    const membershipId = v7();
    let signalAttendanceEntered: () => void = () => undefined;
    const attendanceEntered = new Promise<void>((resolve) => {
      signalAttendanceEntered = resolve;
    });
    let releaseAttendance: () => void = () => undefined;
    const attendanceReleased = new Promise<void>((resolve) => {
      releaseAttendance = resolve;
    });
    const attendance = runAttendanceHandler({
      membershipId,
      handler: async () => {
        await persistAttendanceMark({ membershipId });
        signalAttendanceEntered();
        await attendanceReleased;
      },
    });
    const writerEm = em.fork();
    writerEm.setFilterParams(TENANT_FILTER_NAME, { tenantId: TENANT_ID });
    let cancellation: Promise<{ id: string }> | undefined;
    try {
      await awaitHandlerEntry({ entered: attendanceEntered, task: attendance, description: '출석 handler' });
      cancellation = RequestContext.create(writerEm, async () =>
        new CourseMutationGateService(writerEm).run({
          input: { courseIds: [COURSE_ID] },
          handler: async () =>
            new UpdateClassSessionStatusUseCase(
              new MikroCourseRepository(writerEm),
              new MikroClassroomRepository(writerEm),
              new MikroAttendanceRepository(writerEm),
              new DomainEventOutboxPublisher(writerEm, new OutboxMetricsService(), new DomainEventOutboxRegistryService()),
              writerEm,
            ).execute({ courseId: COURSE_ID, classSessionId: SESSION_A_ID, targetStatus: ClassSessionStatus.SCHEDULED }),
        }),
      );
      const cancellationOutcome = observeTask(cancellation);
      await waitForBlockedCourseMutation('courses');
      releaseAttendance();
      await attendance;
      const outcome = await cancellationOutcome;
      expect(outcome.isFulfilled).toBe(false);
      if (!outcome.isFulfilled) expect(outcome.error).toMatchObject({ code: COURSE_ERROR_CODES.CLASS_SESSION_REVERT_BLOCKED });
    } finally {
      releaseAttendance();
      await Promise.allSettled([attendance, ...(cancellation === undefined ? [] : [cancellation])]);
    }

    let signalWriterEntered: () => void = () => undefined;
    const writerEntered = new Promise<void>((resolve) => {
      signalWriterEntered = resolve;
    });
    let releaseWriter: () => void = () => undefined;
    const writerReleased = new Promise<void>((resolve) => {
      releaseWriter = resolve;
    });
    const readerMembershipId = v7();
    await seedApprovedEnrollment(readerMembershipId);
    const writer = RequestContext.create(writerEm, async () =>
      new CourseMutationGateService(writerEm).run({
        input: { courseIds: [COURSE_ID] },
        handler: async () => {
          const tx = TransactionContext.getEntityManager();
          if (!(tx instanceof RuntimeEntityManager))
            throw new TechnicalException({
              code: SHARED_ERROR_CODES.TECHNICAL_ERROR,
              message: 'writer transaction context 누락',
              cause: new Error('transaction context missing'),
              retryable: false,
            });
          const courses = new MikroCourseRepository(tx);
          const course = await courses.findById(COURSE_ID);
          if (course === null)
            throw new TechnicalException({
              code: SHARED_ERROR_CODES.TECHNICAL_ERROR,
              message: 'writer 강좌 fixture 누락',
              cause: new Error('course fixture missing'),
              retryable: false,
            });
          course.close();
          await courses.save(course);
          await tx.flush();
          signalWriterEntered();
          await writerReleased;
        },
      }),
    );
    const readerEm = em.fork();
    readerEm.setFilterParams(TENANT_FILTER_NAME, { tenantId: TENANT_ID });
    const markAttendance = createMarkAttendanceUseCase(readerEm);
    let reader: Promise<{ courseId: string; membershipId: string }> | undefined;
    try {
      await awaitHandlerEntry({ entered: writerEntered, task: writer, description: 'writer handler' });
      reader = runAttendanceHandler({
        membershipId: readerMembershipId,
        rootEm: readerEm,
        handler: async () =>
          markAttendance.execute({
            courseId: COURSE_ID,
            membershipId: readerMembershipId,
            lessonId: LESSON_ID,
            classSessionId: SESSION_A_ID,
            status: AttendanceStatus.PRESENT,
            markedByMembershipId: INSTRUCTOR_ID,
          }),
      });
      const readerOutcome = observeTask(reader);
      await waitForBlockedCourseMutation('courses');
      releaseWriter();
      await writer;
      const outcome = await readerOutcome;
      expect(outcome.isFulfilled).toBe(false);
      if (!outcome.isFulfilled) expect(outcome.error).toBeInstanceOf(InvalidCourseStatusTransitionException);
    } finally {
      releaseWriter();
      await Promise.allSettled([writer, ...(reader === undefined ? [] : [reader])]);
    }
  });

  it('shared 출석 handler 실패는 Attendance와 Outbox를 함께 롤백하고 잠금을 해제한다', async () => {
    const membershipId = v7();
    await expect(
      runAttendanceHandler({ membershipId, handler: async () => persistAttendanceMark({ membershipId, shouldFail: true }) }),
    ).rejects.toMatchObject({ code: SHARED_ERROR_CODES.TECHNICAL_ERROR });

    em.clear();
    expect(await em.count(AttendanceOrmEntity, { courseId: COURSE_ID, membershipId })).toBe(0);
    expect(await em.count(DomainEventOutboxOrmEntity, {})).toBe(0);
    await expect(runAttendanceHandler({ membershipId, handler: async () => persistAttendanceMark({ membershipId }) })).resolves.toEqual(
      expect.any(String),
    );
    em.clear();
    expect(await em.count(AttendanceOrmEntity, { courseId: COURSE_ID, membershipId })).toBe(1);
    await expect(
      RequestContext.create(em.fork(), async () =>
        new CourseMutationGateService(em).run({ input: { courseIds: [COURSE_ID] }, handler: async () => 'exclusive-after-rollback' }),
      ),
    ).resolves.toBe('exclusive-after-rollback');
  });

  function createCourse(courseId = COURSE_ID): Course {
    const props: CourseProps = {
      id: courseId,
      createdByMembershipId: INSTRUCTOR_ID,
      instructors: [
        {
          id: courseId === COURSE_ID ? INSTRUCTOR_ASSIGNMENT_ID : v7(),
          courseId,
          membershipId: INSTRUCTOR_ID,
          role: CourseInstructorRole.PRIMARY,
          orderNumber: 0,
          isPublic: true,
          assignedAt: CREATED_AT,
          createdAt: CREATED_AT,
          updatedAt: CREATED_AT,
        },
      ],
      courseType: CourseType.LIVE,
      title: CourseTitle.reconstitute('통합 테스트 강좌'),
      description: null,
      thumbnailFileId: null,
      categories: [],
      targetAudience: null,
      goal: null,
      isTranscriptEligible: false,
      isAbsenceSanctionExcluded: false,
      guestAccessAllowed: false,
      status: CourseStatus.ACTIVE,
      completionCriteria: null,
      exposurePeriod: null,
      accessDurationDays: null,
      builderChecklist: null,
      curriculumId: null,
      customCurriculumId: null,
      platformGroupId: null,
      platformContentStatus: PlatformContentStatus.NONE,
      capacity: null,
      operationPeriod: null,
      classSessionPattern: null,
      meetingLink: null,
      rejectionReason: null,
      lessons: [
        {
          id: courseId === COURSE_ID ? LESSON_ID : v7(),
          courseId,
          order: LessonOrder.reconstitute(1),
          title: '1차시',
          description: '',
          durationMinutes: 50,
          status: LessonStatus.PENDING,
          isRecordingPublic: false,
          customDailyCurriculumId: null,
          createdAt: CREATED_AT,
          updatedAt: CREATED_AT,
        },
      ],
      classSessions: [],
      lessonSessionMap: {},
      timetableRevision: 1,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      submittedForReviewAt: null,
      submittedForReviewByMembershipId: null,
      submittedForReviewByName: null,
      approvedAt: CREATED_AT,
      closedAt: null,
      deletionReason: null,
      deletionRequestedAt: null,
      deletionRequestedBy: null,
      statusBeforeDeletion: null,
      closeReasonDetail: null,
      closeReason: null,
      totalClassMinutes: null,
      completionCriteriaConfirmedAt: null,
      completionCriteriaConfirmedByMembershipId: null,
    };
    return Course.reconstitute(props);
  }
});
