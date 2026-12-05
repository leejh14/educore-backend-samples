// 공개용 재구성: 시간표 정책 핸들러의 원본 이벤트 ID 전달과 누락 처리를 검증한다.
import { Test } from '@nestjs/testing';

import { ScheduleCourseTimetableNotificationUseCase } from '@domains/notification/application/use-cases/commands/schedule-course-timetable-notification.use-case';
import { NotifyCourseTimetableChangeHandler } from '@domains/notification/policy/notify-course-timetable-change.handler';
import { DomainEventOutboxProcessor } from '@shared/infrastructure/outbox/domain-event-outbox-processor';

describe('시간표 변경 이벤트 알림 연결', () => {
  const processor = { registerByName: jest.fn() };
  const schedule = { execute: jest.fn() };
  let handler: NotifyCourseTimetableChangeHandler;
  beforeEach(async () => {
    jest.clearAllMocks();
    schedule.execute.mockResolvedValue(undefined);
    const module = await Test.createTestingModule({
      providers: [
        NotifyCourseTimetableChangeHandler,
        { provide: DomainEventOutboxProcessor, useValue: processor },
        { provide: ScheduleCourseTimetableNotificationUseCase, useValue: schedule },
      ],
    }).compile();
    handler = module.get(NotifyCourseTimetableChangeHandler);
  });

  it('커밋된 시간표 변경 이벤트 하나에만 자기 등록한다', () => {
    handler.onModuleInit();
    expect(processor.registerByName).toHaveBeenCalledTimes(1);
    expect(processor.registerByName).toHaveBeenCalledWith(
      'CourseTimetableRevisedEvent',
      handler,
      expect.objectContaining({ requiresTenant: true, requiresIdempotencyKey: true, attemptLimit: 5 }),
    );
  });

  it('강좌 ID, 변경 이력 ID, 원본 Outbox 이벤트 ID를 학생 알림 명령으로 전달한다', async () => {
    const context = { sourceEventId: 'event-1', dispatchedAt: new Date() };

    await handler.handle({ courseId: 'course', changeId: 'change', dateTimeOccurred: new Date(), getAggregateId: () => 'course' }, context);

    expect(schedule.execute).toHaveBeenCalledWith({ courseId: 'course', changeId: 'change', eventId: 'event-1' });
  });

  it('변경 이력 ID가 없는 이벤트를 성공 처리하지 않는다', async () => {
    const context = { sourceEventId: 'event-1', dispatchedAt: new Date() };

    await expect(
      handler.handle({ courseId: 'course', changeId: null, dateTimeOccurred: new Date(), getAggregateId: () => 'course' }, context),
    ).rejects.toThrow();
    expect(schedule.execute).not.toHaveBeenCalled();
  });

  it('원본 Outbox 이벤트 ID가 없으면 변경 이력 ID로 대체하지 않는다', async () => {
    await expect(
      handler.handle({ courseId: 'course', changeId: 'change', dateTimeOccurred: new Date(), getAggregateId: () => 'course' }, {}),
    ).rejects.toThrow();
    expect(schedule.execute).not.toHaveBeenCalled();
  });
});
