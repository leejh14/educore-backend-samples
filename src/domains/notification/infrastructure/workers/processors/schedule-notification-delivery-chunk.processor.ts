// 공개용 재구성: 큐 JSON의 원본 이벤트 ID를 청크 서비스에 넘긴다.
import { Inject, Injectable } from '@nestjs/common';

import { PROCESS_DELIVERY_CHUNK_SERVICE, SCHEDULE_DELIVERY_CHUNK_TASK_ID } from '@domains/notification/domain/constants';
import { ChannelType } from '@domains/notification/domain/enums/channel-type.enum';
import type { IProcessDeliveryChunkService } from '@domains/notification/domain/services/process-delivery-chunk.service.interface';
import type { ScheduleDeliveryChunkTaskPayload } from '@domains/notification/infrastructure/workers/contracts/notification-worker-task-payload.contract';
import { toProcessDeliveryChunkItem } from '@domains/notification/infrastructure/workers/contracts/schedule-delivery-chunk-payload.mapper';
import type { IGraphileTaskHandler } from '@shared/infrastructure/job-queue/contracts/graphile-task-handler.interface';

@Injectable()
export class ScheduleNotificationDeliveryChunkProcessor implements IGraphileTaskHandler<ScheduleDeliveryChunkTaskPayload> {
  readonly taskId = SCHEDULE_DELIVERY_CHUNK_TASK_ID;

  constructor(
    @Inject(PROCESS_DELIVERY_CHUNK_SERVICE)
    private readonly processDeliveryChunkService: IProcessDeliveryChunkService,
  ) {}

  extractTenantId(payload: ScheduleDeliveryChunkTaskPayload): string {
    return payload.tenantId;
  }

  async handle(payload: ScheduleDeliveryChunkTaskPayload): Promise<void> {
    await this.processDeliveryChunkService.execute({
      items: payload.inputs.map((item) =>
        toProcessDeliveryChunkItem(
          item,
          item.allowedChannels?.filter((channel): channel is ChannelType => Object.values(ChannelType).includes(channel as ChannelType)),
        ),
      ),
    });
  }
}
