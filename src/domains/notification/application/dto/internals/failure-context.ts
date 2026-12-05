import type { AttemptResult } from '@domains/notification/domain/enums/attempt-result.enum';

export interface FailureContext {
  attemptResult: AttemptResult.RETRYABLE_ERROR | AttemptResult.NON_RETRYABLE_ERROR;
  isRetryable: boolean;
  errorCode: string;
  errorMessage: string;
  errorCategory: 'RETRYABLE' | 'NON_RETRYABLE';
}
