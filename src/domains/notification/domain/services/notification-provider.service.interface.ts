import type { ChannelType } from '@domains/notification/domain/enums/channel-type.enum';
import type { ProviderType } from '@domains/notification/domain/enums/provider-type.enum';

export interface SendNotificationParams {
  provider: ProviderType;
  channel: ChannelType;
  recipientAddress: string | null;
  subject: string | null;
  body: string;
  templateCode: string | null;
}

export interface SendNotificationResult {
  providerMessageId: string;
  httpStatus: number;
}

export interface SendBatchNotificationParams {
  provider: ProviderType;
  channel: ChannelType;
  recipients: ReadonlyArray<{ recipientId: string; address: string | null }>;
  subject: string | null;
  body: string;
  templateCode: string | null;
}

export interface BatchRecipientSendResult {
  recipientId: string;
  success: boolean;
  providerMessageId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  isRetryable: boolean;
}

export interface SendBatchNotificationResult {
  results: BatchRecipientSendResult[];
}

export interface INotificationProviderService {
  send(params: SendNotificationParams): Promise<SendNotificationResult>;
  sendBatch(params: SendBatchNotificationParams): Promise<SendBatchNotificationResult>;
}
