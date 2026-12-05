import type { AttemptResult } from '@domains/notification/domain/enums/attempt-result.enum';

export interface DeliveryRecipientOutcomeDto {
  readonly recipientId: string;
  readonly isSuccessful: boolean;
  readonly providerMessageId: string | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly isRetryable: boolean;
}

export interface RecordDeliveryPlanOutcomeInput {
  readonly planId: string;
  readonly workerId: string;
  readonly attemptId: string;
  readonly attemptNo: number;
  readonly result: AttemptResult;
  readonly recipients: readonly DeliveryRecipientOutcomeDto[];
  readonly latencyMs: number;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
}
