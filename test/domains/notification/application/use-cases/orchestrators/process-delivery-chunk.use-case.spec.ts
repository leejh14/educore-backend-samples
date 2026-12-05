// 공개용 재구성: 청크 처리와 부분 실패 재예약이 원본 이벤트 ID를 보존하는지 검증한다.
jest.mock('@mikro-orm/decorators/legacy', () => ({
  ...jest.requireActual('@mikro-orm/decorators/legacy'),
  Transactional: () => (_target: unknown, _key: string, descriptor: PropertyDescriptor) => descriptor,
}));

import type { EntityManager } from '@mikro-orm/postgresql';

import type { DeliveryChunkItemInputDto } from '@domains/notification/application/dto/inputs/delivery-chunk-item.input.dto';
import type { CreateNotificationOutputDto } from '@domains/notification/application/dto/outputs/create-notification.output.dto';
import type { NotificationRoutingResolverService } from '@domains/notification/application/services/notification-routing-resolver.service';
import type { CreateBatchDeliveryPlanUseCase } from '@domains/notification/application/use-cases/commands/create-batch-delivery-plan.use-case';
import type { CreateNotificationUseCase } from '@domains/notification/application/use-cases/commands/create-notification.use-case';
import { ProcessDeliveryChunkUseCase } from '@domains/notification/application/use-cases/orchestrators/process-delivery-chunk.use-case';
import { ChannelRoutingRule } from '@domains/notification/domain/aggregates/channel-routing-rule.aggregate';
import { ChannelType } from '@domains/notification/domain/enums/channel-type.enum';
import { DueAtStrategy } from '@domains/notification/domain/enums/due-at-strategy.enum';
import { NotificationCategory } from '@domains/notification/domain/enums/notification-category.enum';
import { NotificationEventType } from '@domains/notification/domain/enums/notification-event-type.enum';
import { ProviderType } from '@domains/notification/domain/enums/provider-type.enum';
import { RecipientRole } from '@domains/notification/domain/enums/recipient-role.enum';

describe('ProcessDeliveryChunkUseCase delivery compatibility', () => {
  it('recipientAddress가 null이면 payload에서 SMS/EMAIL 주소를 채널별로 해석한다', () => {
    const useCase = new ProcessDeliveryChunkUseCase(
      Object.create(null) as EntityManager,
      Object.create(null) as CreateNotificationUseCase,
      Object.create(null) as CreateBatchDeliveryPlanUseCase,
      Object.create(null) as NotificationRoutingResolverService,
      { scheduleBatch: jest.fn(), rescheduleFailedChunk: jest.fn() },
    );
    const groupByRoute = Reflect.get(useCase, 'groupByRoute') as (
      results: CreateNotificationOutputDto[],
      chunkPriority: number,
    ) => Array<{ recipients: Array<{ recipientAddress: string | null }> }>;

    const groups = groupByRoute.call(useCase, [buildNotificationOutput()], 5);

    expect(groups.map((group) => group.recipients[0]?.recipientAddress)).toEqual(['01000000000', 'student@example.com']);
  });

  it('동일 SMS route라도 payload가 다른 수신자는 별도 delivery plan으로 분리한다', () => {
    const useCase = new ProcessDeliveryChunkUseCase(
      Object.create(null) as EntityManager,
      Object.create(null) as CreateNotificationUseCase,
      Object.create(null) as CreateBatchDeliveryPlanUseCase,
      Object.create(null) as NotificationRoutingResolverService,
      { scheduleBatch: jest.fn(), rescheduleFailedChunk: jest.fn() },
    );
    const groupByRoute = Reflect.get(useCase, 'groupByRoute') as (
      results: CreateNotificationOutputDto[],
      chunkPriority: number,
    ) => Array<{
      key: { channel: ChannelType; payload: Record<string, unknown> | null };
      recipients: Array<{ recipientId: string }>;
    }>;

    const groups = groupByRoute.call(
      useCase,
      [
        buildNotificationOutput({
          notificationId: 'notification-1',
          recipientId: 'membership-1',
          recipientName: '홍길동',
          recipientPhoneNumber: '01011112222',
        }),
        buildNotificationOutput({
          notificationId: 'notification-2',
          recipientId: 'membership-2',
          recipientName: '김학생',
          recipientPhoneNumber: '01033334444',
        }),
      ],
      5,
    );
    const smsGroups = groups.filter((group) => group.key.channel === ChannelType.SMS);

    expect(smsGroups).toHaveLength(2);
    expect(smsGroups.map((group) => group.recipients.map((recipient) => recipient.recipientId))).toEqual([
      ['membership-1'],
      ['membership-2'],
    ]);
    expect(smsGroups.map((group) => group.key.payload?.recipientName)).toEqual(['홍길동', '김학생']);
  });

  it('라우팅 규칙은 seed rule에 IN_APP이 없어도 IN_APP을 자동 포함한다', () => {
    const rule = ChannelRoutingRule.create({
      eventType: NotificationEventType.SURVEY_PRE_OPEN,
      recipientRole: RecipientRole.STUDENT,
      channels: [ChannelType.SMS, ChannelType.EMAIL],
      dueAtStrategy: DueAtStrategy.IMMEDIATE,
      schedulePolicies: null,
    });

    expect(rule.resolveEffectiveChannels()).toEqual(expect.arrayContaining([ChannelType.IN_APP, ChannelType.SMS, ChannelType.EMAIL]));
  });

  it('allowedChannels가 있으면 routing 결과와 교집합만 사용한다', () => {
    const useCase = new ProcessDeliveryChunkUseCase(
      Object.create(null) as EntityManager,
      Object.create(null) as CreateNotificationUseCase,
      Object.create(null) as CreateBatchDeliveryPlanUseCase,
      Object.create(null) as NotificationRoutingResolverService,
      { scheduleBatch: jest.fn(), rescheduleFailedChunk: jest.fn() },
    );
    const applyAllowedChannels = Reflect.get(useCase, 'applyAllowedChannels') as (
      item: { allowedChannels?: ChannelType[] },
      routing: { channels: ChannelType[]; scheduleKeys: string[]; templateMap: Map<ChannelType, null> },
    ) => { channels: ChannelType[] };

    const constrained = applyAllowedChannels.call(
      useCase,
      { allowedChannels: [ChannelType.IN_APP] },
      {
        channels: [ChannelType.IN_APP, ChannelType.SMS],
        scheduleKeys: ['NOW'],
        templateMap: new Map([
          [ChannelType.IN_APP, null],
          [ChannelType.SMS, null],
        ]),
      },
    );

    expect(constrained.channels).toEqual([ChannelType.IN_APP]);
  });

  it('알림 생성과 실패 항목 재예약에 원본 이벤트 ID를 전달한다', async () => {
    const create = jest
      .fn()
      .mockResolvedValueOnce({ ...buildNotificationOutput(), routes: [] })
      .mockRejectedValueOnce(new Error('temporary failure'));
    const rescheduleFailedChunk = jest.fn();
    const useCase = new ProcessDeliveryChunkUseCase(
      { transactional: async (operation: () => Promise<unknown>) => operation() } as EntityManager,
      { execute: create } as unknown as CreateNotificationUseCase,
      Object.create(null) as CreateBatchDeliveryPlanUseCase,
      { prefetchForItems: jest.fn().mockResolvedValue(new Map()) } as unknown as NotificationRoutingResolverService,
      { scheduleBatch: jest.fn(), rescheduleFailedChunk },
    );
    const firstItem: DeliveryChunkItemInputDto = {
      recipientId: 'membership-1',
      recipientRole: RecipientRole.STUDENT,
      eventType: NotificationEventType.COURSE_TIMETABLE_CHANGED,
      eventId: 'event-1',
      sourceEntityType: 'COURSE_CHANGE',
      sourceEntityId: 'change-1',
      title: '시간표가 변경되었습니다.',
      body: null,
      link: 'course-1',
      category: NotificationCategory.CLASS_INFO,
      payload: null,
      meta: null,
      anchorAt: null,
      timezone: 'Asia/Seoul',
      recipientAddressRef: null,
      recipientAddress: null,
    };
    const failedItem = { ...firstItem, recipientId: 'membership-2' };

    await useCase.execute({ items: [firstItem, failedItem] });

    expect(create).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ recipientId: 'membership-2', eventId: 'event-1', sourceEntityId: 'change-1' }),
    );
    expect(rescheduleFailedChunk).toHaveBeenCalledWith([failedItem]);
  });

  function buildNotificationOutput(
    overrides: {
      notificationId?: string;
      recipientId?: string;
      recipientName?: string;
      recipientPhoneNumber?: string;
      recipientEmail?: string;
    } = {},
  ): CreateNotificationOutputDto {
    return {
      notificationId: overrides.notificationId ?? 'notification-1',
      recipientId: overrides.recipientId ?? 'membership-1',
      recipientAddress: null,
      recipientAddressRef: null,
      payload: {
        recipientName: overrides.recipientName ?? '학생',
        recipientPhoneNumber: overrides.recipientPhoneNumber ?? '01000000000',
        recipientEmail: overrides.recipientEmail ?? 'student@example.com',
      },
      meta: null,
      anchorAt: null,
      routes: [
        {
          channel: ChannelType.SMS,
          provider: ProviderType.SENS,
          templateKey: NotificationEventType.SURVEY_PRE_OPEN,
          scheduleKey: 'NOW',
          dueAt: new Date('2026-05-11T00:00:00.000Z'),
        },
        {
          channel: ChannelType.EMAIL,
          provider: ProviderType.NCLOUD_EMAIL,
          templateKey: NotificationEventType.SURVEY_PRE_OPEN,
          scheduleKey: 'NOW',
          dueAt: new Date('2026-05-11T00:00:00.000Z'),
        },
      ],
      deduplicated: false,
    };
  }
});
