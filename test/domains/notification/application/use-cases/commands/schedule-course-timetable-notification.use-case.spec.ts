// 공개용 재구성: 수신자별 예약에서 원본 이벤트 ID와 변경 이력 ID를 검증한다.
jest.mock('@mikro-orm/decorators/legacy', () => ({
  ...jest.requireActual('@mikro-orm/decorators/legacy'),
  Transactional: () => (_target: unknown, _key: string, descriptor: PropertyDescriptor) => descriptor,
}));

import { EntityManager } from '@mikro-orm/postgresql';
import { Test } from '@nestjs/testing';

import { NotificationDetailMapper } from '@domains/notification/application/mappers/notification-detail.mapper';
import { NotificationContentResolverService } from '@domains/notification/application/services/notification-content-resolver.service';
import { ScheduleCourseTimetableNotificationUseCase } from '@domains/notification/application/use-cases/commands/schedule-course-timetable-notification.use-case';
import { Notification } from '@domains/notification/domain/aggregates/notification.aggregate';
import { COURSE_CONTEXT_ACL, NOTIFICATION_FAN_OUT_SCHEDULER_SERVICE } from '@domains/notification/domain/constants';
import { ChannelType } from '@domains/notification/domain/enums/channel-type.enum';
import { NotificationEventType } from '@domains/notification/domain/enums/notification-event-type.enum';
import { DedupeKey } from '@domains/notification/domain/value-objects/dedupe-key.vo';
import { CURRENT_TENANT_TIMEZONE_SERVICE } from '@shared/domain/constants';

describe('학생 시간표 변경 인앱 알림', () => {
  const acl = { getCourseById: jest.fn(), findEnrolledStudentMembershipIdsByCourseId: jest.fn() };
  const scheduler = { scheduleBatch: jest.fn() };
  const resolver = { getContent: jest.fn().mockResolvedValue({ subject: '운영자 제목', body: '운영자 내용' }) };
  let useCase: ScheduleCourseTimetableNotificationUseCase;
  beforeEach(async () => {
    jest.clearAllMocks();
    acl.getCourseById.mockResolvedValue({ title: '수학', primaryInstructorMembershipId: 'teacher' });
    acl.findEnrolledStudentMembershipIdsByCourseId.mockResolvedValue(['student-a', 'student-b', 'student-a']);
    scheduler.scheduleBatch.mockResolvedValue(undefined);
    const module = await Test.createTestingModule({
      providers: [
        ScheduleCourseTimetableNotificationUseCase,
        { provide: EntityManager, useValue: {} },
        { provide: NotificationContentResolverService, useValue: resolver },
        { provide: COURSE_CONTEXT_ACL, useValue: acl },
        { provide: NOTIFICATION_FAN_OUT_SCHEDULER_SERVICE, useValue: scheduler },
        { provide: CURRENT_TENANT_TIMEZONE_SERVICE, useValue: { getCurrentTimezone: async () => 'Asia/Seoul' } },
      ],
    }).compile();
    useCase = module.get(ScheduleCourseTimetableNotificationUseCase);
  });

  it('수강생에게만 중복 없이 템플릿 변수와 IN_APP 채널로 예약한다', async () => {
    await useCase.execute({ courseId: 'course', changeId: 'change-1', eventId: 'event-1' });
    expect(acl.findEnrolledStudentMembershipIdsByCourseId).toHaveBeenCalledWith('course');
    expect(resolver.getContent).toHaveBeenCalledWith({
      templateKey: NotificationEventType.COURSE_TIMETABLE_CHANGED,
      channel: ChannelType.IN_APP,
      variables: { courseName: '수학' },
    });
    expect(scheduler.scheduleBatch).toHaveBeenCalledWith([
      expect.objectContaining({
        recipientId: 'student-a',
        recipientRole: 'STUDENT',
        eventId: 'event-1',
        title: '운영자 제목',
        body: '운영자 내용',
        payload: { courseId: 'course', courseName: '수학', changeId: 'change-1' },
        allowedChannels: [ChannelType.IN_APP],
        sourceEntityId: 'change-1',
        link: 'course',
      }),
      expect.objectContaining({
        recipientId: 'student-b',
        recipientRole: 'STUDENT',
        eventId: 'event-1',
        body: '운영자 내용',
        payload: { courseId: 'course', courseName: '수학', changeId: 'change-1' },
        allowedChannels: [ChannelType.IN_APP],
      }),
    ]);
  });

  it('같은 이벤트 재전달은 같은 키이며 같은 변경의 다른 이벤트는 다른 키를 가진다', async () => {
    await useCase.execute({ courseId: 'course', changeId: 'change-1', eventId: 'event-1' });
    await useCase.execute({ courseId: 'course', changeId: 'change-1', eventId: 'event-1' });
    await useCase.execute({ courseId: 'course', changeId: 'change-1', eventId: 'event-2' });
    const keys = scheduler.scheduleBatch.mock.calls.map(
      ([requests]) =>
        DedupeKey.create({
          recipientId: requests[0].recipientId,
          type: requests[0].eventType,
          eventId: requests[0].eventId,
          sourceEntityType: requests[0].sourceEntityType,
          sourceEntityId: requests[0].sourceEntityId,
          scheduleKey: 'NOW',
        }).value,
    );
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('변경 이력을 알림의 출처로 보존하고 화면 참조는 강좌를 가리킨다', async () => {
    await useCase.execute({ courseId: 'course', changeId: 'change-1', eventId: 'event-1' });
    const request = scheduler.scheduleBatch.mock.calls[0][0][0];
    const notification = Notification.create({
      type: request.eventType,
      category: request.category,
      recipientId: request.recipientId,
      sourceEntityType: request.sourceEntityType,
      sourceEntityId: request.sourceEntityId,
      title: request.title,
      body: request.body,
      link: request.link,
      dedupeKey: null,
      scheduleKey: 'NOW',
    });
    expect(NotificationDetailMapper.toDto(notification)).toMatchObject({ link: 'course', linkNodeType: 'Course' });
  });

  it('원본 이벤트 ID가 비어 있으면 예약을 시작하지 않는다', async () => {
    await expect(useCase.execute({ courseId: 'course', changeId: 'change-1', eventId: ' ' })).rejects.toThrow();
    expect(acl.getCourseById).not.toHaveBeenCalled();
    expect(scheduler.scheduleBatch).not.toHaveBeenCalled();
  });

  it('수강생이 없으면 발송 작업을 만들지 않는다', async () => {
    acl.findEnrolledStudentMembershipIdsByCourseId.mockResolvedValue([]);
    await useCase.execute({ courseId: 'course', changeId: 'change-1', eventId: 'event-1' });
    expect(scheduler.scheduleBatch).not.toHaveBeenCalled();
  });

  it('강좌가 삭제됐으면 발송 작업을 만들지 않는다', async () => {
    acl.getCourseById.mockResolvedValue(null);
    await useCase.execute({ courseId: 'course', changeId: 'change-1', eventId: 'event-1' });
    expect(scheduler.scheduleBatch).not.toHaveBeenCalled();
  });

  it('예약 실패는 Outbox 재시도를 위해 전파한다', async () => {
    scheduler.scheduleBatch.mockRejectedValue(new Error('queue failed'));
    await expect(useCase.execute({ courseId: 'course', changeId: 'change-1', eventId: 'event-1' })).rejects.toThrow('queue failed');
  });
});
