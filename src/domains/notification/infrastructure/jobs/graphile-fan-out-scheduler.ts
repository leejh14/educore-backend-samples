// 공개용 재구성: 최초 청크 예약과 실패 청크 재예약에 같은 JSON 매퍼를 사용한다.
import { Inject, Injectable, Logger } from '@nestjs/common';

import { NOTIFICATION_CONSTANTS, SCHEDULE_DELIVERY_CHUNK_TASK_ID } from '@domains/notification/domain/constants';
import { resolveEventPriority } from '@domains/notification/domain/constants';
import type {
  INotificationFanOutSchedulerService,
  NotificationDeliveryScheduleRequest,
  NotificationFanOutDeliveryRequest,
} from '@domains/notification/domain/services/notification-fan-out-scheduler.service.interface';
import type { ScheduleDeliveryChunkTaskPayload } from '@domains/notification/infrastructure/workers/contracts/notification-worker-task-payload.contract';
import { toScheduleDeliveryChunkTaskItem } from '@domains/notification/infrastructure/workers/contracts/schedule-delivery-chunk-payload.mapper';
import { GraphileJobClient } from '@shared/infrastructure/job-queue/graphile-job-client';
import { GRAPHILE_JOB_CLIENT } from '@shared/infrastructure/job-queue/job-queue.constants';

const RESCHEDULE_DELAY_MS = 60_000;

/**
 * Graphile Worker 기반 INotificationFanOutSchedulerService 구현체
 *
 * 수신자 배열을 FAN_OUT_CHUNK_SIZE(50)씩 분할하여
 * 청크당 1개의 Graphile Worker job으로 예약한다.
 *
 * GraphileJobClient를 통해 호출자의 DB 트랜잭션 안에서 job을 예약한다.
 */
@Injectable()
export class GraphileFanOutScheduler implements INotificationFanOutSchedulerService {
  private readonly logger = new Logger(GraphileFanOutScheduler.name);

  constructor(
    @Inject(GRAPHILE_JOB_CLIENT)
    private readonly jobClient: GraphileJobClient,
  ) {}

  async scheduleBatch(requests: NotificationFanOutDeliveryRequest[]): Promise<void> {
    if (requests.length === 0) {
      return;
    }

    const tenantId = this.jobClient.getCurrentTenantId();
    const chunks = this.chunkArray(requests, NOTIFICATION_CONSTANTS.FAN_OUT_CHUNK_SIZE);

    for (const chunk of chunks) {
      const payload: ScheduleDeliveryChunkTaskPayload = {
        tenantId,
        inputs: chunk.map(toScheduleDeliveryChunkTaskItem),
      };

      const priority = Math.min(...chunk.map((req) => resolveEventPriority(req.eventType)));

      await this.jobClient.addJob({
        taskId: SCHEDULE_DELIVERY_CHUNK_TASK_ID,
        payload,
        priority,
      });
    }

    this.logger.debug(`Scheduled ${String(chunks.length)} chunk job(s) for ${String(requests.length)} recipient(s)`);
  }

  async rescheduleFailedChunk(items: NotificationDeliveryScheduleRequest[]): Promise<void> {
    if (items.length === 0) {
      return;
    }

    const tenantId = this.jobClient.getCurrentTenantId();

    const payload: ScheduleDeliveryChunkTaskPayload = {
      tenantId,
      inputs: items.map(toScheduleDeliveryChunkTaskItem),
    };

    const runAt = new Date(Date.now() + RESCHEDULE_DELAY_MS);
    const priority = Math.min(...items.map((item) => resolveEventPriority(item.eventType)));

    await this.jobClient.addJob({
      taskId: SCHEDULE_DELIVERY_CHUNK_TASK_ID,
      payload,
      runAt,
      maxAttempts: 3,
      priority,
    });

    this.logger.warn(`Rescheduled ${String(items.length)} failed items for tenantId=${tenantId}`);
  }

  private chunkArray<T>(array: T[], size: number): T[][] {
    const result: T[][] = [];
    for (let i = 0; i < array.length; i += size) {
      result.push(array.slice(i, i + size));
    }
    return result;
  }
}
