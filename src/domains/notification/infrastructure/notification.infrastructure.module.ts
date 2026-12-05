// 공개용 발췌: 핵심 흐름의 DI 등록만 남겼습니다. 전체 실행 모듈은 아닙니다.
import { MikroOrmModule } from '@mikro-orm/nestjs';

import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import {
  DELIVERY_ATTEMPT_REPOSITORY,
  DELIVERY_JOB_SCHEDULER_SERVICE,
  DELIVERY_PLAN_RECIPIENT_REPOSITORY,
  DELIVERY_PLAN_TRANSITION_SERVICE,
  NOTIFICATION_FAN_OUT_SCHEDULER_SERVICE,
} from '@domains/notification/domain/constants';

import { GraphileDeliveryJobScheduler } from '@domains/notification/infrastructure/jobs/graphile-delivery-job-scheduler';

import { GraphileFanOutScheduler } from '@domains/notification/infrastructure/jobs/graphile-fan-out-scheduler';

import { DeliveryAttemptOrmEntity } from '@domains/notification/infrastructure/persistence/delivery-attempt.orm-entity';
import { DeliveryPlanRecipientOrmEntity } from '@domains/notification/infrastructure/persistence/delivery-plan-recipient.orm-entity';
import { DeliveryPlanTransitionService } from '@domains/notification/infrastructure/persistence/delivery-plan-transition.service';
import { DeliveryPlanOrmEntity } from '@domains/notification/infrastructure/persistence/delivery-plan.orm-entity';

import { MikroDeliveryAttemptRepository } from '@domains/notification/infrastructure/persistence/mikro-delivery-attempt.repository';
import { MikroDeliveryPlanRecipientRepository } from '@domains/notification/infrastructure/persistence/mikro-delivery-plan-recipient.repository';

import { NotificationOrmEntity } from '@domains/notification/infrastructure/persistence/notification.orm-entity';

@Module({
  imports: [
    ConfigModule,
    MikroOrmModule.forFeature([NotificationOrmEntity, DeliveryPlanOrmEntity, DeliveryPlanRecipientOrmEntity, DeliveryAttemptOrmEntity]),
  ],
  providers: [
    { provide: DELIVERY_PLAN_RECIPIENT_REPOSITORY, useClass: MikroDeliveryPlanRecipientRepository },
    { provide: DELIVERY_ATTEMPT_REPOSITORY, useClass: MikroDeliveryAttemptRepository },
    DeliveryPlanTransitionService,
    { provide: DELIVERY_PLAN_TRANSITION_SERVICE, useExisting: DeliveryPlanTransitionService },
    { provide: DELIVERY_JOB_SCHEDULER_SERVICE, useClass: GraphileDeliveryJobScheduler },
    { provide: NOTIFICATION_FAN_OUT_SCHEDULER_SERVICE, useClass: GraphileFanOutScheduler },
  ],
  exports: [
    DELIVERY_PLAN_RECIPIENT_REPOSITORY,
    DELIVERY_ATTEMPT_REPOSITORY,
    DELIVERY_JOB_SCHEDULER_SERVICE,
    DELIVERY_PLAN_TRANSITION_SERVICE,
    NOTIFICATION_FAN_OUT_SCHEDULER_SERVICE,
    DeliveryPlanTransitionService,
  ],
})
export class NotificationInfrastructureModule {}
