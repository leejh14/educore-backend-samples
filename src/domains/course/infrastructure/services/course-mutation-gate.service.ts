import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';

import { DriverException, LockMode, RequestContext, TransactionContext, TransactionPropagation } from '@mikro-orm/core';
import { EntityManager } from '@mikro-orm/postgresql';
import { Injectable, Logger } from '@nestjs/common';
import { bulkhead } from 'cockatiel';
import { DateTime } from 'luxon';
import { v7 } from 'uuid';

import type {
  CourseMutationScope,
  CourseTimetableExecutionInput,
  CourseTimetableExecutionStatus,
  ICourseMutationGateService,
} from '@domains/course/application/services/course-mutation-gate.service.interface';
import { COURSE_TIMETABLE_RECALCULATION_CONCURRENCY } from '@domains/course/domain/constants';
import { COURSE_ERROR_CODES } from '@domains/course/domain/constants/error-codes';
import { CourseType } from '@domains/course/domain/enums/course-type.enum';
import { CourseNotFoundException } from '@domains/course/domain/exceptions/course-not-found.exception';
import {
  CourseTimetableExecutionException,
  COURSE_TIMETABLE_EXECUTION_MESSAGES,
} from '@domains/course/infrastructure/exceptions/course-timetable-execution.exception';
import { CourseAttendanceTransitionOrmEntity } from '@domains/course/infrastructure/persistence/course-attendance-transition.orm-entity';
import { CourseTimetableExecutionStatus as ExecutionStatus } from '@domains/course/infrastructure/persistence/course-timetable-execution-status.enum';
import { CourseTimetableExecutionOrmEntity } from '@domains/course/infrastructure/persistence/course-timetable-execution.orm-entity';
import { CourseOrmEntity } from '@domains/course/infrastructure/persistence/course.orm-entity';
import { ApplicationException } from '@shared/application/exceptions/application.exception';
import { ConcurrentWorkDeferredException } from '@shared/application/exceptions/concurrent-work-deferred.exception';
import { PersistenceOperationFailedException } from '@shared/application/exceptions/persistence-operation-failed.exception';
import { DomainException } from '@shared/domain/exceptions/domain.exception';
import { toPersistenceException } from '@shared/infrastructure/persistence/persistence-error.util';
import { requireTenantIdFromFilter } from '@shared/infrastructure/persistence/tenant-filter.util';

const BUSY_MESSAGE = '강좌 변경이 진행 중입니다. 완료 후 다시 시도해 주세요.';
const LOCK_UPGRADE_MESSAGE = '공유 잠금으로 시작한 강좌 작업에서는 독점 변경을 실행할 수 없습니다.';
const ATTENDANCE_LOCK_NAMESPACE = 'course-attendance';
const LEASE_SECONDS = 90;
const RECOVERY_BATCH_SIZE = 10;
const LOCK_TIMEOUT = '5s';
const STATEMENT_TIMEOUT = '30s';
const IDLE_TRANSACTION_TIMEOUT = '30s';

const TIMETABLE_QUEUE_CAPACITY = 0;

@Injectable()
export class CourseMutationGateService implements ICourseMutationGateService {
  private readonly logger = new Logger(CourseMutationGateService.name);
  private readonly authority = new AsyncLocalStorage<{ id: string; owner: string; fence: number }>();
  private readonly conversionScope = new AsyncLocalStorage<{
    courseIds: ReadonlySet<string>;
    transaction: ReturnType<EntityManager['getTransactionContext']>;
  }>();
  private readonly lockedCourseScope = new AsyncLocalStorage<{
    readonly transaction: ReturnType<EntityManager['getTransactionContext']>;
    readonly lockModesByCourseKey: Map<string, LockMode>;
  }>();
  private readonly capacity = bulkhead(COURSE_TIMETABLE_RECALCULATION_CONCURRENCY, TIMETABLE_QUEUE_CAPACITY);

  constructor(private readonly rootEm: EntityManager) {}

  async run<T>(props: { input: CourseMutationScope; handler: () => Promise<T> }): Promise<T> {
    const handlerFailures = new Set<unknown>();
    const executeHandler = async (): Promise<T> => {
      try {
        return await props.handler();
      } catch (error) {
        const failure = error instanceof DriverException ? toPersistenceException(error) : error;
        handlerFailures.add(failure);
        throw failure;
      }
    };
    try {
      const { input } = props;
      const em = this.getEntityManager();
      return await em.transactional(
        async (tx) => {
          const inherited = this.lockedCourseScope.getStore();
          const transaction = tx.getTransactionContext();
          const lockModesByCourseKey =
            inherited !== undefined && inherited.transaction === transaction ? inherited.lockModesByCourseKey : new Map<string, LockMode>();
          return this.lockedCourseScope.run({ transaction, lockModesByCourseKey }, async () => {
            const courseIds = new Set(input.courseIds);
            const roundIds = [...new Set(input.enrollmentRoundIds ?? [])];
            if (roundIds.length > 0) {
              const rows = await tx.execute<{ course_id: string }[]>(
                'select distinct course_id from enrollment_rounds where id in (select jsonb_array_elements_text(?::jsonb)::uuid) and tenant_id = ?',
                [JSON.stringify(roundIds), requireTenantIdFromFilter(tx)],
              );
              for (const row of rows) courseIds.add(row.course_id);
            }
            let liveCourseIds: string[] = [];
            if (courseIds.size > 0) {
              const liveCourses = await tx.find(
                CourseOrmEntity,
                { id: { $in: [...courseIds] }, courseType: CourseType.LIVE },
                { fields: ['id'] },
              );
              liveCourseIds = liveCourses.map((course) => course.id).sort();
            }
            for (const courseId of liveCourseIds) {
              if (input.isGeneralChange !== true) {
                const pending = await tx.findOne(CourseTimetableExecutionOrmEntity, { courseId, status: ExecutionStatus.RUNNING });
                if (pending !== null && pending.id !== this.authority.getStore()?.id) {
                  throw new ConcurrentWorkDeferredException({ code: COURSE_ERROR_CODES.TIMETABLE_BUSY, message: BUSY_MESSAGE });
                }
              }
              const lockMode = input.attendanceMembershipId === undefined ? LockMode.PESSIMISTIC_WRITE : LockMode.PESSIMISTIC_READ;
              if (!(await this.getLockedCourse({ em: tx, courseId, isMissingAllowed: true, lockMode }))) continue;
              if (input.attendanceMembershipId !== undefined) {
                // 첫 출석에는 잠글 Attendance 행이 없으므로 동일 학생의 생성과 수정을 같은 키로 보호한다.
                const attendanceKey = `${ATTENDANCE_LOCK_NAMESPACE}:${requireTenantIdFromFilter(tx)}:${courseId}:${input.attendanceMembershipId.toLowerCase()}`;
                await tx.execute('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [attendanceKey]);
              }
              const conversion = this.conversionScope.getStore();
              const isConversionTransaction =
                conversion?.transaction === tx.getTransactionContext() && conversion?.courseIds.has(courseId) === true;
              if (input.isAttendanceConversion !== true && input.isGeneralChange !== true && !isConversionTransaction) {
                const transition = await tx.findOne(CourseAttendanceTransitionOrmEntity, { courseId, completedAt: null });
                if (transition !== null)
                  throw new ConcurrentWorkDeferredException({
                    code: COURSE_ERROR_CODES.ATTENDANCE_CONVERSION_REQUIRED,
                    message: BUSY_MESSAGE,
                  });
              }
              if (input.isGeneralChange === true) continue;
              const active = await tx.findOne(CourseTimetableExecutionOrmEntity, { courseId, status: ExecutionStatus.RUNNING });
              if (active === null) continue;
              const authority = this.authority.getStore();
              if (authority?.id === active.id && authority.owner === active.leaseOwner && authority.fence === active.fence) continue;
              throw new ConcurrentWorkDeferredException({ code: COURSE_ERROR_CODES.TIMETABLE_BUSY, message: BUSY_MESSAGE });
            }
            if (input.isAttendanceConversion === true) {
              const conversion = this.conversionScope.getStore();
              const inheritedCourseIds =
                conversion !== undefined && conversion.transaction === tx.getTransactionContext() ? conversion.courseIds : [];
              const protectedCourseIds = new Set([...inheritedCourseIds, ...liveCourseIds]);
              return this.conversionScope.run({ courseIds: protectedCourseIds, transaction: tx.getTransactionContext() }, executeHandler);
            }
            return executeHandler();
          });
        },
        { propagation: TransactionPropagation.REQUIRED, clear: true },
      );
    } catch (error) {
      if (handlerFailures.has(error)) throw error;
      throw toPersistenceException(error);
    }
  }

  async executeTimetable(props: {
    input: CourseTimetableExecutionInput;
    handler: () => Promise<{ id: string }>;
    afterMutation?: () => Promise<void>;
  }): Promise<{ id: string }> {
    const { input, handler, afterMutation } = props;
    const em = this.getEntityManager();
    if (em.isInTransaction()) throw new ConcurrentWorkDeferredException({ code: COURSE_ERROR_CODES.TIMETABLE_BUSY, message: BUSY_MESSAGE });
    const fingerprint = createHash('sha256').update(input.requestContent).digest('hex');
    const owner = v7();
    let intent: CourseTimetableExecutionOrmEntity;
    try {
      intent = await em.fork().transactional(async (tx) => {
        await this.getLockedCourse({ em: tx, courseId: input.courseId });
        const transition = await tx.findOne(CourseAttendanceTransitionOrmEntity, { courseId: input.courseId, completedAt: null });
        if (transition !== null)
          throw new ConcurrentWorkDeferredException({ code: COURSE_ERROR_CODES.ATTENDANCE_CONVERSION_REQUIRED, message: BUSY_MESSAGE });
        const existing = await tx.findOne(CourseTimetableExecutionOrmEntity, { courseId: input.courseId, requestId: input.requestId });
        if (existing !== null) {
          if (existing.fingerprint !== fingerprint || existing.actorMembershipId !== input.actorMembershipId) {
            throw new ConcurrentWorkDeferredException({ code: COURSE_ERROR_CODES.TIMETABLE_BUSY, message: BUSY_MESSAGE });
          }
          if (existing.status === ExecutionStatus.SUCCEEDED) return existing;
          if (existing.status === ExecutionStatus.FAILED)
            throw new ApplicationException({
              code: COURSE_ERROR_CODES.TIMETABLE_REVISION_FAILED,
              message: COURSE_TIMETABLE_EXECUTION_MESSAGES[COURSE_ERROR_CODES.TIMETABLE_REVISION_FAILED],
            });
          throw new ApplicationException({
            code: COURSE_ERROR_CODES.TIMETABLE_OUTCOME_UNKNOWN,
            message: COURSE_TIMETABLE_EXECUTION_MESSAGES[COURSE_ERROR_CODES.TIMETABLE_OUTCOME_UNKNOWN],
          });
        }
        const active = await tx.findOne(CourseTimetableExecutionOrmEntity, { courseId: input.courseId, status: ExecutionStatus.RUNNING });
        const now = await this.getDatabaseTime(tx);
        if (active !== null) {
          if (active.leaseExpiresAt > now)
            throw new ConcurrentWorkDeferredException({ code: COURSE_ERROR_CODES.TIMETABLE_BUSY, message: BUSY_MESSAGE });
          active.fence += 1;
          active.status = ExecutionStatus.FAILED;
          active.completedAt = now;
          await tx.flush();
        }
        const execution = new CourseTimetableExecutionOrmEntity();
        execution.id = v7();
        execution.tenantId = requireTenantIdFromFilter(tx);
        execution.courseId = input.courseId;
        execution.requestId = input.requestId;
        execution.actorMembershipId = input.actorMembershipId;
        execution.fingerprint = fingerprint;
        execution.status = ExecutionStatus.RUNNING;
        execution.leaseOwner = owner;
        execution.acquiredAt = now;
        execution.leaseExpiresAt = DateTime.fromJSDate(now).plus({ seconds: LEASE_SECONDS }).toJSDate();
        tx.persist(execution);
        return execution;
      });
    } catch (error) {
      if (this.checkKnownRejection(error)) throw error;
      this.logger.error({ message: '시간표 실행 등록 결과 확인 필요', requestId: input.requestId, error });
      let confirmed: CourseTimetableExecutionOrmEntity | null;
      try {
        confirmed = await em.fork().transactional(async (tx) => {
          await this.getLockedCourse({ em: tx, courseId: input.courseId });
          return tx.findOne(CourseTimetableExecutionOrmEntity, { courseId: input.courseId, requestId: input.requestId });
        });
      } catch (confirmationError) {
        throw new CourseTimetableExecutionException({ code: COURSE_ERROR_CODES.TIMETABLE_OUTCOME_UNKNOWN, cause: confirmationError });
      }
      if (
        confirmed?.status === ExecutionStatus.SUCCEEDED &&
        confirmed.fingerprint === fingerprint &&
        confirmed.actorMembershipId === input.actorMembershipId
      )
        return { id: input.courseId };
      if (confirmed !== null)
        throw new CourseTimetableExecutionException({ code: COURSE_ERROR_CODES.TIMETABLE_OUTCOME_UNKNOWN, cause: error });
      throw new CourseTimetableExecutionException({ code: COURSE_ERROR_CODES.TIMETABLE_REVISION_FAILED, cause: error });
    }
    if (intent.status === ExecutionStatus.SUCCEEDED) {
      em.clear();
      return { id: input.courseId };
    }
    try {
      const result = await this.capacity.execute(async () =>
        em.fork().transactional(async (tx) =>
          this.lockedCourseScope.run(
            { transaction: tx.getTransactionContext(), lockModesByCourseKey: new Map<string, LockMode>() },
            async () => {
              await this.getLockedCourse({ em: tx, courseId: input.courseId });
              const current = await tx.findOneOrFail(CourseTimetableExecutionOrmEntity, { id: intent.id });
              if (current.status !== ExecutionStatus.RUNNING || current.leaseOwner !== owner || current.fence !== intent.fence) {
                throw new ConcurrentWorkDeferredException({ code: COURSE_ERROR_CODES.TIMETABLE_BUSY, message: BUSY_MESSAGE });
              }
              const result = await this.authority.run({ id: intent.id, owner, fence: intent.fence }, async () => {
                const output = await handler();
                // Pivot 변경을 같은 TX에서 먼저 flush해야 후속 조회가 변경 전 ManyToMany 목록을 다시 적재하지 않는다.
                await tx.flush();
                await afterMutation?.();
                return output;
              });
              current.status = ExecutionStatus.SUCCEEDED;
              current.completedAt = await this.getDatabaseTime(tx);
              return result;
            },
          ),
        ),
      );
      em.clear();
      return result;
    } catch (error) {
      this.logger.error({
        message: '시간표 업무 transaction 실패 또는 결과 확인 필요',
        courseId: input.courseId,
        requestId: input.requestId,
        error,
      });
      let isCommitted: boolean;
      try {
        isCommitted = await em.fork().transactional(async (tx) => {
          await this.getLockedCourse({ em: tx, courseId: input.courseId });
          const current = await tx.findOneOrFail(CourseTimetableExecutionOrmEntity, { id: intent.id });
          if (current.status === ExecutionStatus.SUCCEEDED) return true;
          if (current.leaseOwner === owner && current.fence === intent.fence) {
            current.status = ExecutionStatus.FAILED;
            current.completedAt = await this.getDatabaseTime(tx);
          }
          return false;
        });
      } catch (confirmationError) {
        this.logger.error({ message: '시간표 결과 확인 실패', requestId: input.requestId, error: confirmationError });
        throw new CourseTimetableExecutionException({ code: COURSE_ERROR_CODES.TIMETABLE_OUTCOME_UNKNOWN, cause: confirmationError });
      }
      if (isCommitted) {
        em.clear();
        return { id: input.courseId };
      }
      if (this.checkKnownRejection(error)) throw error;
      throw new CourseTimetableExecutionException({ code: COURSE_ERROR_CODES.TIMETABLE_REVISION_FAILED, cause: error });
    }
  }

  async recoverExpiredExecutions(): Promise<number> {
    try {
      const em = this.getEntityManager();
      const now = await this.getDatabaseTime(em);
      const candidates = await em.find(
        CourseTimetableExecutionOrmEntity,
        {
          status: ExecutionStatus.RUNNING,
          leaseExpiresAt: { $lte: now },
        },
        { orderBy: { leaseExpiresAt: 'ASC', id: 'ASC' }, limit: RECOVERY_BATCH_SIZE },
      );
      let recoveredCount = 0;
      for (const candidate of candidates) {
        try {
          const isRecovered = await em.fork().transactional(async (tx) => {
            await this.getLockedCourse({ em: tx, courseId: candidate.courseId });
            const execution = await tx.findOne(CourseTimetableExecutionOrmEntity, { id: candidate.id }, { refresh: true });
            const checkedAt = await this.getDatabaseTime(tx);
            if (execution?.status !== ExecutionStatus.RUNNING || execution.leaseExpiresAt > checkedAt) return false;
            // 같은 Course 잠금 획득은 이전 업무 TX 종료를 증명하고 성공 표시는 업무와 함께 commit된다.
            execution.fence += 1;
            execution.leaseOwner = v7();
            execution.status = ExecutionStatus.FAILED;
            execution.completedAt = checkedAt;
            return true;
          });
          if (isRecovered) recoveredCount += 1;
        } catch (error) {
          this.logger.error(
            { message: '만료 시간표 실행 자동 확인 실패: 운영 확인 필요', executionId: candidate.id, courseId: candidate.courseId, error },
            error instanceof Error ? error.stack : undefined,
          );
        }
      }
      return recoveredCount;
    } catch (error) {
      throw toPersistenceException(error);
    }
  }

  async findExecutions(input: {
    requests: readonly { courseId: string; requestId: string }[];
    actorMembershipId: string;
  }): Promise<(CourseTimetableExecutionStatus | null)[]> {
    try {
      if (input.requests.length === 0) return [];
      const executions = await this.getEntityManager().find(
        CourseTimetableExecutionOrmEntity,
        {
          $or: input.requests.map((request) => ({ courseId: request.courseId, requestId: request.requestId })),
          actorMembershipId: input.actorMembershipId,
        },
        { connectionType: 'write' },
      );
      const executionsByKey = new Map(executions.map((execution) => [`${execution.courseId}:${execution.requestId}`, execution]));
      return input.requests.map((request) => {
        const execution = executionsByKey.get(`${request.courseId}:${request.requestId}`);
        return execution === undefined ? null : { courseId: execution.courseId, requestId: execution.requestId, status: execution.status };
      });
    } catch (error) {
      throw toPersistenceException(error);
    }
  }

  private async getLockedCourse(props: {
    em: EntityManager;
    courseId: string;
    isMissingAllowed?: boolean;
    lockMode?: LockMode.PESSIMISTIC_READ | LockMode.PESSIMISTIC_WRITE;
  }): Promise<boolean> {
    const tenantId = requireTenantIdFromFilter(props.em);
    const scope = this.lockedCourseScope.getStore();
    const courseKey = `${tenantId}:${props.courseId}`;
    const isSameTransaction = scope !== undefined && scope.transaction === props.em.getTransactionContext();
    const lockMode = props.lockMode ?? LockMode.PESSIMISTIC_WRITE;
    const heldLockMode = isSameTransaction ? scope.lockModesByCourseKey.get(courseKey) : undefined;
    if (heldLockMode === LockMode.PESSIMISTIC_WRITE || heldLockMode === lockMode) return true;
    if (heldLockMode === LockMode.PESSIMISTIC_READ) {
      // 여러 공유 보유자가 동시에 독점 잠금으로 승격하면 서로의 해제를 기다리는 교착이 생긴다.
      throw new PersistenceOperationFailedException({
        cause: new Error(LOCK_UPGRADE_MESSAGE),
        isRetryable: false,
      });
    }
    await props.em.execute(
      "select set_config('lock_timeout', ?, true), set_config('statement_timeout', ?, true), set_config('idle_in_transaction_session_timeout', ?, true)",
      [LOCK_TIMEOUT, STATEMENT_TIMEOUT, IDLE_TRANSACTION_TIMEOUT],
    );
    try {
      const course = await props.em.findOne(CourseOrmEntity, { id: props.courseId }, { lockMode, refresh: true });
      if (course === null && props.isMissingAllowed !== true) throw new CourseNotFoundException(props.courseId);
      if (course !== null && isSameTransaction) scope.lockModesByCourseKey.set(courseKey, lockMode);
      return course !== null;
    } catch (error) {
      throw toPersistenceException(error);
    }
  }

  private async getDatabaseTime(em: EntityManager): Promise<Date> {
    const rows = await em.execute<{ now: Date }[]>('select clock_timestamp() as now');
    return new Date(rows[0].now);
  }

  private checkKnownRejection(error: unknown): boolean {
    if (error instanceof DomainException || error instanceof ApplicationException) return true;
    return (
      error instanceof Error &&
      'code' in error &&
      typeof error.code === 'string' &&
      Object.values(COURSE_ERROR_CODES).some((code) => code === error.code)
    );
  }

  private getEntityManager(): EntityManager {
    return (
      (TransactionContext.getEntityManager() as EntityManager | undefined) ??
      (RequestContext.getEntityManager() as EntityManager | undefined) ??
      this.rootEm
    );
  }
}
