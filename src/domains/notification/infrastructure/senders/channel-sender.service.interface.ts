import type { ChannelType } from '@domains/notification/domain/enums/channel-type.enum';
import type { ProviderType } from '@domains/notification/domain/enums/provider-type.enum';

/**
 * 채널별 실제 알림 발송을 담당하는 인프라 계층 인터페이스
 *
 * 도메인 인터페이스(단일 진입점, Router가 구현)와 구분된다.
 * INotificationChannelSender는 특정 provider+channel 조합의 실제 발송을 담당한다.
 */
export interface ChannelSendParams {
  recipientAddress: string | null;
  subject: string | null;
  body: string;
  templateCode: string | null;
}

export interface ChannelSendResult {
  providerMessageId: string;
  httpStatus: number;
}

export interface BatchChannelSendParams {
  recipients: ReadonlyArray<{ recipientId: string; address: string | null }>;
  subject: string | null;
  body: string;
  templateCode: string | null;
}

export interface BatchRecipientResult {
  recipientId: string;
  success: boolean;
  providerMessageId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  isRetryable: boolean;
}

export interface BatchChannelSendResult {
  results: BatchRecipientResult[];
  httpStatus: number;
}

export interface INotificationChannelSender {
  readonly provider: ProviderType;
  readonly channel: ChannelType;

  send(params: ChannelSendParams): Promise<ChannelSendResult>;
  sendBatch(params: BatchChannelSendParams): Promise<BatchChannelSendResult>;
}
