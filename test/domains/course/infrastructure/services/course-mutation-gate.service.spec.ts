import { LockMode, LockWaitTimeoutException } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';

import { ClassSessionNotFoundException } from '@domains/course/domain/exceptions/class-session-not-found.exception';
import { CourseNotFoundException } from '@domains/course/domain/exceptions/course-not-found.exception';
import { CourseAttendanceTransitionOrmEntity } from '@domains/course/infrastructure/persistence/course-attendance-transition.orm-entity';
import { CourseTimetableExecutionOrmEntity } from '@domains/course/infrastructure/persistence/course-timetable-execution.orm-entity';
import { CourseOrmEntity } from '@domains/course/infrastructure/persistence/course.orm-entity';
import { CourseMutationGateService } from '@domains/course/infrastructure/services/course-mutation-gate.service';
import { ConcurrentWorkDeferredException } from '@shared/application/exceptions/concurrent-work-deferred.exception';
import { TechnicalException } from '@shared/application/exceptions/technical.exception';
import { SHARED_ERROR_CODES } from '@shared/constants/error-codes';
import { toPersistenceException } from '@shared/infrastructure/persistence/persistence-error.util';

describe('CourseMutationGate 기술 오류 경계', () => {
  it.each(['55P03', '40P01', '40001'])('DB 잠금·교착·직렬화 장애 %s는 점유 연기가 아닌 기술 장애다', async (code) => {
    const driver = Object.assign(new Error('lock timeout'), { code });
    const cause = new LockWaitTimeoutException(driver);
    const transactional = jest.fn().mockRejectedValue(cause);
    const gate = new CourseMutationGateService({ transactional } as unknown as EntityManager);
    const result = gate.run({ input: { courseIds: ['course'] }, handler: async () => undefined });
    await expect(result).rejects.toBeInstanceOf(TechnicalException);
    await expect(result).rejects.not.toBeInstanceOf(ConcurrentWorkDeferredException);
    await expect(result).rejects.toMatchObject({ cause, retryable: true });
  });
  it('실행 결과 조회의 driver 오류는 원인을 보존한 기술 예외로 변환한다', async () => {
    const cause = Object.assign(new Error('connection lost'), { code: 'ECONNRESET' });
    const gate = new CourseMutationGateService({ find: jest.fn().mockRejectedValue(cause) } as unknown as EntityManager);
    await expect(
      gate.findExecutions({ requests: [{ courseId: 'course', requestId: 'request' }], actorMembershipId: 'actor' }),
    ).rejects.toMatchObject({ cause, retryable: true });
  });
  it('기존 Command의 업무 거절은 동일한 예외로 전파한다', async () => {
    const failure = new ClassSessionNotFoundException('missing');
    const tx = { getTransactionContext: () => undefined } satisfies Pick<EntityManager, 'getTransactionContext'>;
    const transactional = jest.fn(async (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx));
    const gate = new CourseMutationGateService({ transactional } as unknown as EntityManager);
    const handler = jest.fn(async () => {
      throw failure;
    });
    await expect(
      gate.run({
        input: { courseIds: [] },
        handler,
      }),
    ).rejects.toBe(failure);
    expect(handler).toHaveBeenCalledTimes(1);
  });
  it('강좌 미존재는 기술 장애로 변환하지 않는다', () => {
    const failure = new CourseNotFoundException('missing');
    expect(toPersistenceException(failure)).toBe(failure);
  });
});

function createCourseMutationTransaction() {
  const transaction = Symbol('transaction');
  const course = { id: 'course' };
  const tx = {
    execute: jest.fn().mockResolvedValue([]),
    find: jest.fn().mockResolvedValue([course]),
    findOne: jest.fn().mockImplementation(async (entity: unknown) => (entity === CourseOrmEntity ? course : null)),
    getFilterParams: jest.fn().mockReturnValue({ tenantId: 'tenant' }),
    getTransactionContext: jest.fn().mockReturnValue(transaction),
  };
  const transactional = jest.fn(async (callback: (em: typeof tx) => Promise<unknown>) => callback(tx));
  return { transactional, tx };
}

describe('CourseMutationGate 출석 공유 잠금', () => {
  it('출석 scope는 강좌 공유 잠금과 학생별 advisory lock을 얻은 뒤 handler를 실행한다', async () => {
    const { transactional, tx } = createCourseMutationTransaction();
    const gate = new CourseMutationGateService({ transactional } as unknown as EntityManager);
    const handler = jest.fn().mockResolvedValue('done');

    await expect(gate.run({ input: { courseIds: ['course'], attendanceMembershipId: 'MEMBERSHIP-A' }, handler })).resolves.toBe('done');

    expect(tx.findOne).toHaveBeenCalledWith(
      CourseOrmEntity,
      { id: 'course' },
      expect.objectContaining({ lockMode: LockMode.PESSIMISTIC_READ, refresh: true }),
    );
    expect(tx.execute).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [
      'course-attendance:tenant:course:membership-a',
    ]);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['공유에서 공유', { attendanceMembershipId: 'membership' }, { attendanceMembershipId: 'membership' }, LockMode.PESSIMISTIC_READ],
    ['배타에서 공유', {}, { attendanceMembershipId: 'membership' }, LockMode.PESSIMISTIC_WRITE],
    ['배타에서 배타', {}, {}, LockMode.PESSIMISTIC_WRITE],
  ])('%s 중첩 호출은 같은 transaction의 강좌 행을 한 번만 잠근다', async (_name, outerScope, innerScope, expectedLockMode) => {
    const { transactional, tx } = createCourseMutationTransaction();
    const gate = new CourseMutationGateService({ transactional } as unknown as EntityManager);
    const innerHandler = jest.fn().mockResolvedValue(undefined);

    await gate.run({
      input: { courseIds: ['course'], ...outerScope },
      handler: async () => gate.run({ input: { courseIds: ['course'], ...innerScope }, handler: innerHandler }),
    });

    const courseLockCalls = tx.findOne.mock.calls.filter(([entity]) => entity === CourseOrmEntity);
    expect(courseLockCalls).toHaveLength(1);
    expect(courseLockCalls[0][2]).toEqual(expect.objectContaining({ lockMode: expectedLockMode, refresh: true }));
    expect(innerHandler).toHaveBeenCalledTimes(1);
  });

  it('공유 잠금 안에서 배타 잠금을 요청하면 내부 handler 전에 비재시도 기술 오류로 거절한다', async () => {
    const { transactional } = createCourseMutationTransaction();
    const gate = new CourseMutationGateService({ transactional } as unknown as EntityManager);
    const innerHandler = jest.fn().mockResolvedValue(undefined);

    await expect(
      gate.run({
        input: { courseIds: ['course'], attendanceMembershipId: 'membership' },
        handler: async () => gate.run({ input: { courseIds: ['course'] }, handler: innerHandler }),
      }),
    ).rejects.toMatchObject({ code: SHARED_ERROR_CODES.TECHNICAL_ERROR, cause: expect.any(Error), retryable: false });

    expect(innerHandler).not.toHaveBeenCalled();
  });

  it.each([
    ['실행 중인 시간표', CourseTimetableExecutionOrmEntity, 'COURSE_TIMETABLE_BUSY'],
    ['진행 중인 출석 전환', CourseAttendanceTransitionOrmEntity, 'COURSE_ATTENDANCE_CONVERSION_REQUIRED'],
  ])('%s가 있으면 공유 출석 scope도 handler 전에 점유 연기로 막는다', async (_name, blockedEntity, expectedCode) => {
    const { transactional, tx } = createCourseMutationTransaction();
    tx.findOne.mockImplementation(async (entity: unknown) => {
      if (entity === CourseOrmEntity) return { id: 'course' };
      if (entity === blockedEntity) return { id: 'blocked' };
      return null;
    });
    const gate = new CourseMutationGateService({ transactional } as unknown as EntityManager);
    const handler = jest.fn().mockResolvedValue(undefined);

    await expect(gate.run({ input: { courseIds: ['course'], attendanceMembershipId: 'membership' }, handler })).rejects.toMatchObject({
      code: expectedCode,
    });

    expect(handler).not.toHaveBeenCalled();
  });
});

describe('시간표 요청의 강좌 미존재', () => {
  it('점유 생성 전 미존재를 업무 오류로 반환하고 handler를 실행하지 않는다', async () => {
    const tx = {
      getFilterParams: () => ({ tenantId: 'tenant' }),
      execute: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockResolvedValue(null),
    };
    const transactional = jest.fn(async (handler: (em: unknown) => Promise<unknown>) => handler(tx));
    const em = { isInTransaction: () => false, fork: () => ({ transactional }) };
    const handler = jest.fn();
    const gate = new CourseMutationGateService(em as unknown as EntityManager);
    await expect(
      gate.executeTimetable({
        input: { courseId: 'missing', requestId: 'request', actorMembershipId: 'actor', requestContent: '{}' },
        handler,
      }),
    ).rejects.toBeInstanceOf(CourseNotFoundException);
    expect(handler).not.toHaveBeenCalled();
    expect(transactional).toHaveBeenCalledTimes(1);
  });
});

describe('시간표 점유 복구 조회 오류', () => {
  it.each(['clock', 'candidates'])('%s 조회 장애를 원인과 재시도 가능 상태로 변환한다', async (stage) => {
    const cause = Object.assign(new Error('connection lost'), { code: 'ECONNRESET' });
    const execute = jest.fn().mockResolvedValue([{ now: new Date('2026-09-01T00:00:00Z') }]);
    if (stage === 'clock') execute.mockRejectedValue(cause);
    const find = jest.fn().mockRejectedValue(cause);
    const gate = new CourseMutationGateService({ execute, find } as unknown as EntityManager);
    const result = gate.recoverExpiredExecutions();
    await expect(result).rejects.toBeInstanceOf(TechnicalException);
    await expect(result).rejects.toMatchObject({ cause, retryable: true });
    expect(find).toHaveBeenCalledTimes(stage === 'clock' ? 0 : 1);
  });
});
