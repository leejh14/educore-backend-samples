import { Module } from '@nestjs/common';

import { NotificationApplicationModule } from '@domains/notification/application/notification.application.module';
import { NotificationInfrastructureModule } from '@domains/notification/infrastructure/notification.infrastructure.module';
import { NotificationWorkerModule } from '@domains/notification/notification.worker.module';
import { NotificationPolicyModule } from '@domains/notification/policy/notification.policy.module';
import { NotificationPresentationModule } from '@domains/notification/presentation/notification.presentation.module';

/**
 * Notification Module
 *
 * Notification 도메인의 루트 모듈입니다.
 * 5개의 하위 모듈을 통합합니다:
 * - Infrastructure: repos, schedulers, WorkerUtils
 * - Application: UseCases, Adapters
 * - Policy: 도메인 이벤트 핸들러 (DomainEventOutboxProcessor 등록)
 * - Worker: Graphile task handlers, Runner, Reconciler
 * - Presentation: GraphQL Resolvers, 이벤트 버스 Consumer
 */
@Module({
  imports: [
    NotificationInfrastructureModule,
    NotificationApplicationModule,
    NotificationPolicyModule,
    NotificationWorkerModule,
    NotificationPresentationModule,
  ],
})
export class NotificationModule {}
