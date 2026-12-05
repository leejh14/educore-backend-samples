// 공개용 재구성: 시간표 변경 알림에 Outbox 행 ID를 전달한다.
import { Injectable, OnModuleInit } from '@nestjs/common';

import { ScheduleCourseTimetableNotificationUseCase } from '@domains/notification/application/use-cases/commands/schedule-course-timetable-notification.use-case';
import { toScheduleCourseTimetableNotificationInput } from '@domains/notification/policy/course-timetable-notification-input.mapper';
import { ValidationException } from '@shared/application/exceptions/validation.exception';
import type { EventDispatchContext, IDomainEventHandler } from '@shared/domain/interfaces/domain-event-handler.interface';
import type { IDomainEvent } from '@shared/domain/interfaces/domain-event.interface';
import { DomainEventOutboxProcessor } from '@shared/infrastructure/outbox/domain-event-outbox-processor';

interface CourseTimetableRevisedFact extends IDomainEvent {
  readonly courseId: unknown;
  readonly changeId: unknown;
}

const INVALID_TIMETABLE_FACT_MESSAGE = '시간표 변경 알림에 강좌, 변경 이력 및 원본 이벤트 ID가 필요합니다.';
const TIMETABLE_REVISED_EVENT_NAME = 'CourseTimetableRevisedEvent';

@Injectable()
export class NotifyCourseTimetableChangeHandler implements IDomainEventHandler<CourseTimetableRevisedFact>, OnModuleInit {
  private static readonly PROCESSING_POLICY = {
    leaseMs: 300_000,
    attemptLimit: 5,
    retryDelaysMs: [60_000, 120_000, 240_000, 480_000],
    requiresTenant: true,
    requiresIdempotencyKey: true,
  };

  constructor(
    private readonly processor: DomainEventOutboxProcessor,
    private readonly schedule: ScheduleCourseTimetableNotificationUseCase,
  ) {}

  onModuleInit(): void {
    this.processor.registerByName(TIMETABLE_REVISED_EVENT_NAME, this, NotifyCourseTimetableChangeHandler.PROCESSING_POLICY);
  }

  async handle(event: CourseTimetableRevisedFact, context: EventDispatchContext): Promise<void> {
    const input = toScheduleCourseTimetableNotificationInput(event, context);
    if (input === null) {
      throw new ValidationException({ message: INVALID_TIMETABLE_FACT_MESSAGE });
    }
    await this.schedule.execute(input);
  }
}
