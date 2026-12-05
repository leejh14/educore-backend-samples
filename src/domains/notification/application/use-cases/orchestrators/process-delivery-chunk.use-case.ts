// 공개용 재구성: 청크에서 원본 이벤트 ID를 알림 생성과 실패 항목 재예약에 보존한다.
import { TransactionPropagation } from '@mikro-orm/core';
import { Transactional } from '@mikro-orm/decorators/legacy';
import { EntityManager } from '@mikro-orm/postgresql';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { isNonNullish, isNullish } from 'remeda';

import type {
  CreateBatchDeliveryPlanInputDto,
  BatchDeliveryPlanRecipientDto,
} from '@domains/notification/application/dto/inputs/create-batch-delivery-plan.input.dto';
import type { DeliveryChunkItemInputDto } from '@domains/notification/application/dto/inputs/delivery-chunk-item.input.dto';
import type { ProcessDeliveryChunkInputDto } from '@domains/notification/application/dto/inputs/process-delivery-chunk.input.dto';
import type { ResolvedRouting } from '@domains/notification/application/dto/internals/resolved-routing';
import type { CreateNotificationOutputDto } from '@domains/notification/application/dto/outputs/create-notification.output.dto';
import { toCreateNotificationInput } from '@domains/notification/application/mappers/delivery-chunk-item.mapper';
import { NotificationRoutingResolverService } from '@domains/notification/application/services/notification-routing-resolver.service';
import { CreateBatchDeliveryPlanUseCase } from '@domains/notification/application/use-cases/commands/create-batch-delivery-plan.use-case';
import { CreateNotificationUseCase } from '@domains/notification/application/use-cases/commands/create-notification.use-case';
import type { NotificationTemplate } from '@domains/notification/domain/aggregates/notification-template.aggregate';
import { NOTIFICATION_FAN_OUT_SCHEDULER_SERVICE, resolveEventPriority } from '@domains/notification/domain/constants';
import { ChannelType } from '@domains/notification/domain/enums/channel-type.enum';
import { NotificationEventType } from '@domains/notification/domain/enums/notification-event-type.enum';
import type { ProviderType } from '@domains/notification/domain/enums/provider-type.enum';
import type { INotificationFanOutSchedulerService } from '@domains/notification/domain/services/notification-fan-out-scheduler.service.interface';
import type { IProcessDeliveryChunkService } from '@domains/notification/domain/services/process-delivery-chunk.service.interface';
import { PersistenceOperationFailedException } from '@shared/application/exceptions/persistence-operation-failed.exception';
import { BusinessException } from '@shared/exceptions/business.exception';

const UNKNOWN_EVENT_TYPE_MESSAGE = '등록되지 않은 알림 이벤트 타입입니다.';

const NOTIFICATION_DEDUPE_UNIQUE_CONSTRAINT = 'notifications_tenant_dedupe_key_unique';

interface RouteGroupKey {
  channel: ChannelType;
  provider: ProviderType;
  templateKey: string | null;
  scheduleKey: string;
  dueAt: Date;
  anchorAt: Date | null;
  payload: Record<string, unknown> | null;
  meta: Record<string, unknown> | null;
  priority: number;
}

type PayloadGroupValue = string | number | boolean | null | readonly PayloadGroupValue[] | { readonly [key: string]: PayloadGroupValue };

interface RouteGroupEntry {
  key: RouteGroupKey;
  recipients: BatchDeliveryPlanRecipientDto[];
}

/**
 * 청크 처리 오케스트레이터 (Transactional Outbox)
 *
 * 단일 REQUIRES_NEW 트랜잭션 안에서 Notification + DeliveryPlan + Worker Job을
 * 원자적으로 생성한다. 커밋 시 All-or-Nothing이 보장되어 고아 엔티티가 불가능하다.
 *
 * Pass 0: unique (eventType, recipientRole) 조합별 라우팅 정보 prefetch (N+1 방지)
 * Pass 1: 수신자별 Notification 생성 + 라우팅 해석 (SAVEPOINT로 개별 실패 격리)
 * Pass 2: 라우팅 결과를 (channel, provider, templateKey, scheduleKey)로 그룹핑
 *         → 그룹별 배치 DeliveryPlan 생성
 */
@Injectable()
export class ProcessDeliveryChunkUseCase implements IProcessDeliveryChunkService {
  private readonly logger = new Logger(ProcessDeliveryChunkUseCase.name);

  constructor(
    private readonly em: EntityManager,
    private readonly createNotificationUseCase: CreateNotificationUseCase,
    private readonly createBatchDeliveryPlanUseCase: CreateBatchDeliveryPlanUseCase,
    private readonly routingResolver: NotificationRoutingResolverService,
    @Inject(NOTIFICATION_FAN_OUT_SCHEDULER_SERVICE)
    private readonly fanOutSchedulerService: INotificationFanOutSchedulerService,
  ) {}

  @Transactional({ propagation: TransactionPropagation.REQUIRES_NEW })
  async execute(input: ProcessDeliveryChunkInputDto): Promise<void> {
    const chunkPriority = this.resolveChunkPriority(input.items);
    const routingCache = await this.routingResolver.prefetchForItems(input.items);
    const { successResults, failedItems } = await this.pass1CreateNotifications(input.items, routingCache);

    this.logger.debug(
      `Pass 1 completed: ${String(successResults.length)} success, ${String(failedItems.length)} failed out of ${String(input.items.length)}`,
    );

    if (successResults.length > 0) {
      await this.pass2CreateBatchPlans(successResults, chunkPriority);
    }

    await this.handleFailures(failedItems, successResults.length);
  }

  /**
   * Pass 1: 수신자별 Notification 생성 + 라우팅 해석
   *
   * 각 수신자를 SAVEPOINT(em.transactional)로 격리하여,
   * 한 수신자의 실패(UniqueConstraintViolation 등)가 다른 수신자에게 전파되지 않는다.
   */
  private async pass1CreateNotifications(
    items: ReadonlyArray<DeliveryChunkItemInputDto>,
    routingCache: Map<string, ResolvedRouting>,
  ): Promise<{
    successResults: CreateNotificationOutputDto[];
    failedItems: DeliveryChunkItemInputDto[];
  }> {
    const successResults: CreateNotificationOutputDto[] = [];
    const failedItems: DeliveryChunkItemInputDto[] = [];

    for (const item of items) {
      try {
        const routing = routingCache.get(`${item.eventType}:${item.recipientRole}`);
        const constrainedRouting = this.applyAllowedChannels(item, routing);
        if (constrainedRouting?.channels.length === 0) {
          this.logger.warn(
            `No allowed route remains for recipient=${item.recipientId}, eventType=${item.eventType}; skipping notification`,
          );
          continue;
        }
        const eventType = Object.values(NotificationEventType).find((candidate) => candidate === item.eventType);
        if (eventType === undefined) {
          throw new PersistenceOperationFailedException({ cause: new Error(UNKNOWN_EVENT_TYPE_MESSAGE), isRetryable: false });
        }
        const createInput = toCreateNotificationInput(item, eventType, constrainedRouting);
        const result = await this.em.transactional(async () => {
          return this.createNotificationUseCase.execute(createInput);
        });
        if (!result.deduplicated && isNonNullish(result.notificationId)) {
          successResults.push(result);
        }
      } catch (error: unknown) {
        if (this.isDedupeUniqueViolation(error)) {
          this.logger.debug(`Deduplicated on savepoint commit for recipient=${item.recipientId}`);
          continue;
        }

        failedItems.push(item);
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(`Failed to create notification for recipient=${item.recipientId}: ${message}`);
      }
    }

    return { successResults, failedItems };
  }

  /**
   * Pass 2: 라우팅 결과를 그룹핑하여 배치 DeliveryPlan 생성
   *
   * 외부 REQUIRES_NEW TX에 참여하므로, 실패 시 전체 TX가 롤백되어
   * GW가 청크를 재시도한다. 고아 Notification이 발생하지 않는다.
   */
  private async pass2CreateBatchPlans(results: CreateNotificationOutputDto[], chunkPriority: number): Promise<void> {
    const groups = this.groupByRoute(results, chunkPriority);

    this.logger.debug(`Pass 2: creating ${String(groups.length)} batch plan(s)`);

    for (const group of groups) {
      await this.createBatchDeliveryPlanUseCase.execute({
        channel: group.key.channel,
        provider: group.key.provider,
        templateKey: group.key.templateKey,
        scheduleKey: group.key.scheduleKey,
        dueAt: group.key.dueAt,
        anchorAt: group.key.anchorAt,
        payload: group.key.payload,
        meta: group.key.meta,
        recipients: group.recipients,
        priority: group.key.priority,
      } satisfies CreateBatchDeliveryPlanInputDto);
    }
  }

  private groupByRoute(results: CreateNotificationOutputDto[], chunkPriority: number): RouteGroupEntry[] {
    const groupMap = new Map<string, RouteGroupEntry>();

    for (const result of results) {
      if (isNullish(result.notificationId)) continue;

      for (const route of result.routes) {
        const groupKey = this.toRouteGroupKey({
          channel: route.channel,
          provider: route.provider,
          templateKey: route.templateKey,
          scheduleKey: route.scheduleKey,
          payload: result.payload,
        });

        let group = groupMap.get(groupKey);
        if (!group) {
          group = {
            key: {
              channel: route.channel,
              provider: route.provider,
              templateKey: route.templateKey,
              scheduleKey: route.scheduleKey,
              dueAt: route.dueAt,
              anchorAt: result.anchorAt,
              payload: result.payload,
              meta: result.meta,
              priority: chunkPriority,
            },
            recipients: [],
          };
          groupMap.set(groupKey, group);
        }

        const resolvedAddress = result.recipientAddress ?? this.resolveAddressFromPayload(route.channel, result.payload);

        group.recipients.push({
          notificationId: result.notificationId,
          recipientId: result.recipientId,
          recipientAddressRef: result.recipientAddressRef,
          recipientAddress: resolvedAddress,
        });
      }
    }

    return Array.from(groupMap.values());
  }

  private toRouteGroupKey(props: {
    channel: ChannelType;
    provider: ProviderType;
    templateKey: string | null;
    scheduleKey: string;
    payload: Record<string, unknown> | null;
  }): string {
    return JSON.stringify([props.channel, props.provider, props.templateKey, props.scheduleKey, this.toPayloadGroupValue(props.payload)]);
  }

  private toPayloadGroupValue(value: unknown): PayloadGroupValue {
    if (value === null) {
      return null;
    }

    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      return value;
    }

    if (value instanceof Date) {
      return value.toISOString();
    }

    if (Array.isArray(value)) {
      return value.map((item) => this.toPayloadGroupValue(item));
    }

    if (typeof value === 'object') {
      const normalized: Record<string, PayloadGroupValue> = {};
      const entries = Object.entries(value).filter(([, entryValue]) => entryValue !== undefined);

      for (const [entryKey, entryValue] of entries.sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey))) {
        normalized[entryKey] = this.toPayloadGroupValue(entryValue);
      }

      return normalized;
    }

    return String(value);
  }

  /**
   * recipientAddress가 null일 때 payload의 연락처 정보로 채널별 주소를 해석한다.
   * 멀티 채널(SMS + EMAIL) 발송 핸들러가 recipientAddress를 null로 두고
   * payload에 recipientEmail / recipientPhoneNumber를 포함하는 패턴을 지원한다.
   */
  private resolveAddressFromPayload(channel: ChannelType, payload: Record<string, unknown> | null): string | null {
    if (isNullish(payload)) return null;

    switch (channel) {
      case ChannelType.SMS:
      case ChannelType.ALIMTALK: {
        const phone = payload['recipientPhoneNumber'];
        return typeof phone === 'string' ? phone : null;
      }
      case ChannelType.EMAIL: {
        const email = payload['recipientEmail'];
        return typeof email === 'string' ? email : null;
      }
      default:
        return null;
    }
  }

  private async handleFailures(failedItems: DeliveryChunkItemInputDto[], successCount: number): Promise<void> {
    if (failedItems.length === 0) {
      return;
    }

    if (successCount === 0) {
      throw new BusinessException({
        message: `All ${String(failedItems.length)} recipients in chunk failed — triggering GW retry`,
      });
    }

    try {
      await this.fanOutSchedulerService.rescheduleFailedChunk(failedItems);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Failed to reschedule ${String(failedItems.length)} items: ${message}`);
      throw new BusinessException({
        message: `Failed to reschedule ${String(failedItems.length)} failed items — triggering GW retry`,
      });
    }
  }

  private isDedupeUniqueViolation(error: unknown): boolean {
    if (typeof error === 'string') {
      return error.includes(NOTIFICATION_DEDUPE_UNIQUE_CONSTRAINT);
    }

    if (!(error instanceof Error)) {
      return false;
    }

    if (error.message.includes(NOTIFICATION_DEDUPE_UNIQUE_CONSTRAINT)) {
      return true;
    }

    const cause = (error as Error & { cause?: unknown }).cause;
    if (typeof cause === 'string') {
      return cause.includes(NOTIFICATION_DEDUPE_UNIQUE_CONSTRAINT);
    }

    if (cause instanceof Error) {
      return cause.message.includes(NOTIFICATION_DEDUPE_UNIQUE_CONSTRAINT);
    }

    return false;
  }

  private resolveChunkPriority(items: ReadonlyArray<DeliveryChunkItemInputDto>): number {
    if (items.length === 0) {
      return resolveEventPriority('');
    }
    return Math.min(...items.map((item) => resolveEventPriority(item.eventType)));
  }

  private applyAllowedChannels(item: DeliveryChunkItemInputDto, resolvedRouting: ResolvedRouting | undefined): ResolvedRouting | undefined {
    if (!item.allowedChannels) {
      return resolvedRouting;
    }

    const allowed = new Set(item.allowedChannels);
    const channels = (resolvedRouting?.channels ?? [ChannelType.IN_APP]).filter((channel) => allowed.has(channel));
    const templateMap = new Map<ChannelType, NotificationTemplate | null>();

    for (const channel of channels) {
      templateMap.set(channel, resolvedRouting?.templateMap.get(channel) ?? null);
    }

    return {
      channels,
      scheduleKeys: resolvedRouting?.scheduleKeys ?? ['NOW'],
      templateMap,
    };
  }
}
