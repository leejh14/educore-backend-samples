// 공개용 재구성: 알림의 중복 방지 키에 원본 이벤트 ID를 반영한다.
import { TransactionPropagation, UniqueConstraintViolationException } from '@mikro-orm/core';
import { Transactional } from '@mikro-orm/decorators/legacy';
import { EntityManager } from '@mikro-orm/postgresql';
import { Inject, Injectable, Logger } from '@nestjs/common';

import type { CreateNotificationInputDto } from '@domains/notification/application/dto/inputs/create-notification.input.dto';
import type {
  CreateNotificationOutputDto,
  NotificationRouteDto,
} from '@domains/notification/application/dto/outputs/create-notification.output.dto';
import { NotificationRoutingResolverService } from '@domains/notification/application/services/notification-routing-resolver.service';
import { Notification } from '@domains/notification/domain/aggregates/notification.aggregate';
import { CHANNEL_PROVIDER_MAP, NOTIFICATION_REPOSITORY } from '@domains/notification/domain/constants';
import type { INotificationRepository } from '@domains/notification/domain/repositories/notification.repository.interface';
import { DedupeKey } from '@domains/notification/domain/value-objects/dedupe-key.vo';
import { computeDueAt } from '@domains/notification/domain/value-objects/due-at.vo';
import { CURRENT_TENANT_TIMEZONE_SERVICE } from '@shared/domain/constants';
import type { ICurrentTenantTimezoneService } from '@shared/domain/services/current-tenant-timezone.service.interface';

/**
 * Notification 생성 + 라우팅 해석 UseCase
 *
 * REQUIRED 전파로 호출자의 트랜잭션에 참여한다.
 * ProcessDeliveryChunkUseCase의 REQUIRES_NEW TX 안에서 실행되어,
 * Notification + DeliveryPlan + Job의 원자성이 보장된다.
 * 수신자별 실패 격리는 호출자가 SAVEPOINT(em.transactional)로 처리한다.
 */
@Injectable()
export class CreateNotificationUseCase {
  private readonly logger = new Logger(CreateNotificationUseCase.name);

  constructor(
    private readonly em: EntityManager,
    @Inject(NOTIFICATION_REPOSITORY)
    private readonly notificationRepo: INotificationRepository,
    private readonly routingResolver: NotificationRoutingResolverService,
    @Inject(CURRENT_TENANT_TIMEZONE_SERVICE)
    private readonly currentTenantTimezoneService: ICurrentTenantTimezoneService,
  ) {}

  @Transactional({ propagation: TransactionPropagation.REQUIRED })
  async execute(input: CreateNotificationInputDto): Promise<CreateNotificationOutputDto> {
    const { delivery, resolvedRouting } = input;
    const deliveryTimezone = (await this.currentTenantTimezoneService.getCurrentTimezoneOrNull()) ?? delivery.timezone;
    const { channels, scheduleKeys, templateMap } =
      resolvedRouting ?? (await this.routingResolver.resolve(input.eventType, delivery.recipientRole));
    const firstScheduleKey = scheduleKeys[0] ?? null;

    const dedupeKey = DedupeKey.create({
      recipientId: input.recipientId,
      type: input.eventType,
      eventId: input.eventId,
      sourceEntityType: input.sourceEntityType ?? undefined,
      sourceEntityId: input.sourceEntityId ?? undefined,
      scheduleKey: firstScheduleKey ?? undefined,
    });

    const isAlreadyExists = await this.notificationRepo.existsByDedupeKey(dedupeKey.value);
    if (isAlreadyExists) {
      return {
        notificationId: null,
        recipientId: input.recipientId,
        recipientAddress: delivery.recipientAddress,
        recipientAddressRef: delivery.recipientAddressRef,
        payload: delivery.payload,
        meta: delivery.meta,
        anchorAt: delivery.anchorAt,
        routes: [],
        deduplicated: true,
      };
    }

    const notification = Notification.create({
      type: input.eventType,
      category: input.category,
      recipientId: input.recipientId,
      sourceEntityType: input.sourceEntityType,
      sourceEntityId: input.sourceEntityId,
      title: input.title,
      body: input.body,
      link: input.link,
      dedupeKey: dedupeKey.value,
      scheduleKey: firstScheduleKey,
    });

    // persist 시점이 아닌 savepoint commit 시점에 unique 충돌이 노출될 수 있으므로,
    // 최종 dedupe 흡수는 상위 orchestrator(ProcessDeliveryChunkUseCase)가 한 번 더 담당한다.
    try {
      await this.notificationRepo.save(notification);
    } catch (error: unknown) {
      if (error instanceof UniqueConstraintViolationException) {
        this.logger.log(`Deduplicated on insert: dedupeKey=${dedupeKey.value}`);
        return {
          notificationId: null,
          recipientId: input.recipientId,
          recipientAddress: delivery.recipientAddress,
          recipientAddressRef: delivery.recipientAddressRef,
          payload: delivery.payload,
          meta: delivery.meta,
          anchorAt: delivery.anchorAt,
          routes: [],
          deduplicated: true,
        };
      }
      throw error;
    }

    const routes: NotificationRouteDto[] = [];

    for (const channel of channels) {
      const provider = CHANNEL_PROVIDER_MAP[channel];
      const template = templateMap.get(channel) ?? null;

      for (const scheduleKey of scheduleKeys) {
        const { dueAt } = computeDueAt({
          scheduleKey,
          anchorAt: delivery.anchorAt,
          timezone: deliveryTimezone,
        });

        routes.push({
          channel,
          provider,
          templateKey: template?.templateKey ?? null,
          scheduleKey,
          dueAt,
        });
      }
    }

    return {
      notificationId: notification.id,
      recipientId: input.recipientId,
      recipientAddress: delivery.recipientAddress,
      recipientAddressRef: delivery.recipientAddressRef,
      payload: delivery.payload,
      meta: delivery.meta,
      anchorAt: delivery.anchorAt,
      routes,
      deduplicated: false,
    };
  }
}
