import type { DeliveryPlanClaim } from '@domains/notification/domain/services/delivery-plan-transition.service.interface';

export interface PrepareDeliveryDispatchOutputDto {
  claimed: DeliveryPlanClaim;
  attemptId: string;
  currentAttemptNo: number;
}
