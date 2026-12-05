export interface FinalizeDeliveryCompletedInputDto {
  planId: string;
  workerId: string;
  successCount: number;
  failureCount: number;
}
