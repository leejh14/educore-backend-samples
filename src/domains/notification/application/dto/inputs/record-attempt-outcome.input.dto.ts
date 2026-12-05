import type { AttemptResult } from '@domains/notification/domain/enums/attempt-result.enum';

export interface RecordAttemptOutcomeInputDto {
  attemptId: string;
  result: AttemptResult;
  providerMessageId: string | null;
  httpStatus: number | null;
  responsePayload: Record<string, unknown> | null;
  latencyMs: number;
  errorCode: string | null;
  errorMessage: string | null;
  errorCategory: string | null;
}
