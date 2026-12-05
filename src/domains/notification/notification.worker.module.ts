import { Module } from '@nestjs/common';

import { NotificationApplicationModule } from '@domains/notification/application/notification.application.module';
import { NotificationInfrastructureModule } from '@domains/notification/infrastructure/notification.infrastructure.module';
import { DeliveryReconciler } from '@domains/notification/infrastructure/workers/delivery-reconciler';
import { NotificationReconcilerSchedulerService } from '@domains/notification/infrastructure/workers/notification-reconciler-scheduler.service';
import { NotificationWorkerHandlerRegistrar } from '@domains/notification/infrastructure/workers/notification-worker-handler-registrar';
import { DispatchDeliveryPlanProcessor } from '@domains/notification/infrastructure/workers/processors/dispatch-delivery-plan.processor';
import { EnrollmentOpeningInAppReminderProcessor } from '@domains/notification/infrastructure/workers/processors/enrollment-opening-in-app-reminder.processor';
import { EnrollmentOpeningReminderProcessor } from '@domains/notification/infrastructure/workers/processors/enrollment-opening-reminder.processor';
import { GenerateClassDayBeforeReminderProcessor } from '@domains/notification/infrastructure/workers/processors/generate-class-day-before-reminder.processor';
import { GenerateClassStartReminderProcessor } from '@domains/notification/infrastructure/workers/processors/generate-class-start-reminder.processor';
import { GenerateSurveyOpenReminderProcessor } from '@domains/notification/infrastructure/workers/processors/generate-survey-open-reminder.processor';
import { RecoverEnrollmentOpeningReminderProcessor } from '@domains/notification/infrastructure/workers/processors/recover-enrollment-opening-reminder.processor';
import { RecoverFailedEnrollmentOpeningJobsProcessor } from '@domains/notification/infrastructure/workers/processors/recover-failed-enrollment-opening-jobs.processor';
import { ScheduleNotificationDeliveryChunkProcessor } from '@domains/notification/infrastructure/workers/processors/schedule-notification-delivery-chunk.processor';
import { MikroOrmTechnicalExceptionMapper } from '@shared/infrastructure/persistence/mikro-orm-technical-exception.mapper';

/**
 * Notification Worker Module
 *
 * Graphile Worker의 job 처리 관련 컴포넌트를 모은다.
 * - Worker processors (DispatchDeliveryPlanProcessor, ScheduleNotificationDeliveryChunkProcessor)
 * - Cron processors (GenerateClassDayBeforeReminderProcessor, GenerateClassStartReminderProcessor)
 * - Handler registrar (공유 Runner에 task handler + cron task 등록)
 * - Reconciler scheduler
 * - Reconciler (safety net — overdue/stuck plan 복구)
 *
 * ApplicationModule을 import하여 UseCase/Repository에 접근한다.
 * ApplicationModule이 InfrastructureModule을 re-export하므로
 * WorkerUtils, DeliveryPlanTransitionService 등 인프라 서비스도 사용 가능하다.
 *
 * GraphileJobQueueModule이 @Global()로 등록되어 있으므로
 * Runner와 JobClient는 별도 import 없이 주입 가능하다.
 */
@Module({
  imports: [NotificationApplicationModule, NotificationInfrastructureModule],
  providers: [
    MikroOrmTechnicalExceptionMapper,
    RecoverEnrollmentOpeningReminderProcessor,
    RecoverFailedEnrollmentOpeningJobsProcessor,
    EnrollmentOpeningReminderProcessor,
    EnrollmentOpeningInAppReminderProcessor,
    DispatchDeliveryPlanProcessor,
    ScheduleNotificationDeliveryChunkProcessor,
    GenerateClassDayBeforeReminderProcessor,
    GenerateClassStartReminderProcessor,
    GenerateSurveyOpenReminderProcessor,
    NotificationWorkerHandlerRegistrar,
    NotificationReconcilerSchedulerService,
    DeliveryReconciler,
  ],
})
export class NotificationWorkerModule {}
