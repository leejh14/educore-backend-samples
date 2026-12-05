// 공개용 발췌: 핵심 흐름의 DI 등록만 남겼습니다. 전체 실행 모듈은 아닙니다.
import { Module } from '@nestjs/common';

import { CreateBatchDeliveryPlanUseCase } from '@domains/notification/application/use-cases/commands/create-batch-delivery-plan.use-case';

import { CreateNotificationUseCase } from '@domains/notification/application/use-cases/commands/create-notification.use-case';
import { FinalizeDeliveryCompletedUseCase } from '@domains/notification/application/use-cases/commands/finalize-delivery-completed.use-case';
import { FinalizeDeliveryFailureUseCase } from '@domains/notification/application/use-cases/commands/finalize-delivery-failure.use-case';
import { MarkNotificationAsReadUseCase } from '@domains/notification/application/use-cases/commands/mark-notification-as-read.use-case';
import { PrepareDeliveryDispatchUseCase } from '@domains/notification/application/use-cases/commands/prepare-delivery-dispatch.use-case';

import { RecordAttemptOutcomeUseCase } from '@domains/notification/application/use-cases/commands/record-attempt-outcome.use-case';

import { ScheduleCourseTimetableNotificationUseCase } from '@domains/notification/application/use-cases/commands/schedule-course-timetable-notification.use-case';

import { DispatchDeliveryPlanUseCase } from '@domains/notification/application/use-cases/orchestrators/dispatch-delivery-plan.use-case';

import { ProcessDeliveryChunkUseCase } from '@domains/notification/application/use-cases/orchestrators/process-delivery-chunk.use-case';

import {
  CREATE_BATCH_DELIVERY_PLAN_SERVICE,
  DISPATCH_DELIVERY_PLAN_SERVICE,
  PROCESS_DELIVERY_CHUNK_SERVICE,
} from '@domains/notification/domain/constants';
import { NotificationInfrastructureModule } from '@domains/notification/infrastructure/notification.infrastructure.module';

@Module({
  imports: [NotificationInfrastructureModule],
  providers: [
    CreateNotificationUseCase,
    CreateBatchDeliveryPlanUseCase,
    PrepareDeliveryDispatchUseCase,
    RecordAttemptOutcomeUseCase,
    FinalizeDeliveryCompletedUseCase,
    FinalizeDeliveryFailureUseCase,
    DispatchDeliveryPlanUseCase,
    ProcessDeliveryChunkUseCase,
    ScheduleCourseTimetableNotificationUseCase,
    MarkNotificationAsReadUseCase,
    { provide: CREATE_BATCH_DELIVERY_PLAN_SERVICE, useExisting: CreateBatchDeliveryPlanUseCase },
    { provide: DISPATCH_DELIVERY_PLAN_SERVICE, useExisting: DispatchDeliveryPlanUseCase },
    { provide: PROCESS_DELIVERY_CHUNK_SERVICE, useExisting: ProcessDeliveryChunkUseCase },
  ],
  exports: [
    CreateNotificationUseCase,
    CreateBatchDeliveryPlanUseCase,
    PrepareDeliveryDispatchUseCase,
    RecordAttemptOutcomeUseCase,
    FinalizeDeliveryCompletedUseCase,
    FinalizeDeliveryFailureUseCase,
    DispatchDeliveryPlanUseCase,
    ProcessDeliveryChunkUseCase,
    ScheduleCourseTimetableNotificationUseCase,
    MarkNotificationAsReadUseCase,
    DISPATCH_DELIVERY_PLAN_SERVICE,
    PROCESS_DELIVERY_CHUNK_SERVICE,
  ],
})
export class NotificationApplicationModule {}
