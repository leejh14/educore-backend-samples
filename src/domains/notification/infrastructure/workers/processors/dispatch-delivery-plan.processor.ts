import { Inject, Injectable } from '@nestjs/common';

import { DISPATCH_DELIVERY_PLAN_SERVICE, DISPATCH_DELIVERY_PLAN_TASK_ID } from '@domains/notification/domain/constants';
import type { IDispatchDeliveryPlanService } from '@domains/notification/domain/services/dispatch-delivery-plan.service.interface';
import type { DispatchDeliveryPlanTaskPayload } from '@domains/notification/infrastructure/workers/contracts/notification-worker-task-payload.contract';
import type { IGraphileTaskHandler } from '@shared/infrastructure/job-queue/contracts/graphile-task-handler.interface';

@Injectable()
export class DispatchDeliveryPlanProcessor implements IGraphileTaskHandler<DispatchDeliveryPlanTaskPayload> {
  readonly taskId = DISPATCH_DELIVERY_PLAN_TASK_ID;

  constructor(
    @Inject(DISPATCH_DELIVERY_PLAN_SERVICE)
    private readonly dispatchDeliveryPlanService: IDispatchDeliveryPlanService,
  ) {}

  extractTenantId(payload: DispatchDeliveryPlanTaskPayload): string {
    return payload.tenantId;
  }

  async handle(payload: DispatchDeliveryPlanTaskPayload): Promise<void> {
    await this.dispatchDeliveryPlanService.execute({
      deliveryPlanId: payload.deliveryPlanId,
    });
  }
}
