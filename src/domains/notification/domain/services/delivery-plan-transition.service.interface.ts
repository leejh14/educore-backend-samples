import type { ChannelType } from '@domains/notification/domain/enums/channel-type.enum';
import type { ProviderType } from '@domains/notification/domain/enums/provider-type.enum';

export interface DeliveryPlanClaimRecipient {
  recipientId: string;
  recipientPlanRecipientId: string;
  notificationId: string;
  recipientAddressRef: string | null;
  recipientAddress: string | null;
}

export interface DeliveryPlanClaim {
  id: string;
  tenantId: string;
  provider: ProviderType;
  channel: ChannelType;
  templateKey: string | null;
  templateVersion: number | null;
  payload: Record<string, unknown> | null;
  meta: Record<string, unknown> | null;
  scheduleKey: string;
  anchorAt: Date | null;
  dueAt: Date;
  attemptNo: number;
  maxAttempts: number;
  priority: number;
  cancelRequested: boolean;
  retryAt: string | null;
  recipients: DeliveryPlanClaimRecipient[];
}

export interface TransitionToSendingParams {
  planId: string;
  workerId: string;
}

export interface TransitionToCompletedParams {
  planId: string;
  workerId: string;
  successCount: number;
  failureCount: number;
}

export interface TransitionToRetryingParams {
  planId: string;
  workerId: string;
  errorCode: string;
  errorMessage: string;
}

export interface TransitionToRetryingResult {
  readonly isTransitioned: boolean;
  readonly retryAt: Date | null;
}

export interface TransitionToFailedFinalParams {
  planId: string;
  workerId: string;
  errorCode: string;
  errorMessage: string;
}

export interface TransitionToCanceledParams {
  planId: string;
  workerId: string;
}

export interface IDeliveryPlanTransitionService {
  atomicClaim(planId: string, workerId: string): Promise<DeliveryPlanClaim | null>;
  transitionToSending(params: TransitionToSendingParams): Promise<boolean>;
  transitionToCompleted(params: TransitionToCompletedParams): Promise<boolean>;
  transitionToRetrying(params: TransitionToRetryingParams): Promise<TransitionToRetryingResult>;
  transitionToFailedFinal(params: TransitionToFailedFinalParams): Promise<boolean>;
  transitionToCanceled(params: TransitionToCanceledParams): Promise<boolean>;
}
