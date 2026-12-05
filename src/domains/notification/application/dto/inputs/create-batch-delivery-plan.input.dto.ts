import type { ChannelType } from '@domains/notification/domain/enums/channel-type.enum';
import type { ProviderType } from '@domains/notification/domain/enums/provider-type.enum';

export interface BatchDeliveryPlanRecipientDto {
  notificationId: string;
  recipientId: string;
  recipientAddressRef: string | null;
  recipientAddress: string | null;
}

export interface CreateBatchDeliveryPlanInputDto {
  channel: ChannelType;
  provider: ProviderType;
  templateKey: string | null;
  scheduleKey: string;
  dueAt: Date;
  anchorAt: Date | null;
  payload: Record<string, unknown> | null;
  meta: Record<string, unknown> | null;
  recipients: BatchDeliveryPlanRecipientDto[];
  maxAttempts?: number;
  priority?: number;
}
