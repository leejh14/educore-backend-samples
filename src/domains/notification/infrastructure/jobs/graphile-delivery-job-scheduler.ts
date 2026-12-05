import { Inject, Injectable, Logger } from '@nestjs/common';

import { DISPATCH_DELIVERY_PLAN_TASK_ID } from '@domains/notification/domain/constants';
import type {
  CancelDispatchParams,
  IDeliveryJobSchedulerService,
  ScheduleDispatchParams,
} from '@domains/notification/domain/services/delivery-job-scheduler.service.interface';
import type { DispatchDeliveryPlanTaskPayload } from '@domains/notification/infrastructure/workers/contracts/notification-worker-task-payload.contract';
import { GraphileJobClient } from '@shared/infrastructure/job-queue/graphile-job-client';
import { GRAPHILE_JOB_CLIENT } from '@shared/infrastructure/job-queue/job-queue.constants';

const DISPATCH_JOB_MAX_ATTEMPTS = 5;

/**
 * Graphile Worker 기반 IDeliveryJobSchedulerService 구현체 (Transactional Outbox)
 *
 * GraphileJobClient를 통해 호출자의 DB 트랜잭션 안에서 job을 예약한다.
 * 트랜잭션 커밋 시 엔티티와 job이 함께 확정되므로 좀비 job이 원천 차단된다.
 *
 * jobKey = `${tenantId}:dispatch:${deliveryPlanId}` 로 고정하여,
 * 동일 plan에 대해 재호출 시 기존 예약을 원자적으로 교체(replace)한다.
 */
@Injectable()
export class GraphileDeliveryJobScheduler implements IDeliveryJobSchedulerService {
  private readonly logger = new Logger(GraphileDeliveryJobScheduler.name);

  constructor(
    @Inject(GRAPHILE_JOB_CLIENT)
    private readonly jobClient: GraphileJobClient,
  ) {}

  async scheduleDispatch(params: ScheduleDispatchParams): Promise<void> {
    const tenantId = this.jobClient.getCurrentTenantId();
    const jobKey = this.buildJobKey(tenantId, params.deliveryPlanId);
    const payload: DispatchDeliveryPlanTaskPayload = {
      deliveryPlanId: params.deliveryPlanId,
      tenantId,
    };

    await this.jobClient.addJob({
      taskId: DISPATCH_DELIVERY_PLAN_TASK_ID,
      payload,
      runAt: params.runAt,
      jobKey,
      jobKeyMode: 'replace',
      maxAttempts: DISPATCH_JOB_MAX_ATTEMPTS,
      priority: params.priority,
    });

    const em = this.jobClient.getEntityManager();
    await em.execute(`UPDATE notification_delivery_plans SET job_scheduled_at = NOW() WHERE id = ?`, [params.deliveryPlanId]);

    this.logger.debug(`Scheduled dispatch: key=${jobKey}, runAt=${params.runAt.toISOString()}`);
  }

  async cancelDispatch(params: CancelDispatchParams): Promise<void> {
    const tenantId = this.jobClient.getCurrentTenantId();
    const jobKey = this.buildJobKey(tenantId, params.deliveryPlanId);

    await this.jobClient.removeJob(jobKey);

    this.logger.debug(`Cancelled dispatch: key=${jobKey}`);
  }

  private buildJobKey(tenantId: string, deliveryPlanId: string): string {
    return `${tenantId}:dispatch:${deliveryPlanId}`;
  }
}
