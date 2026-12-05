export interface FinalizeDeliveryFailureInputDto {
  deliveryPlanId: string;
  workerId: string;
  isRetryable: boolean;
  errorCode: string;
  errorMessage: string;
}
