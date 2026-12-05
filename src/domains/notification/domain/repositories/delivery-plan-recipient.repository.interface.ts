import type { DeliveryPlanRecipient } from '@domains/notification/domain/entities/delivery-plan-recipient.entity';

export interface RecipientStatusUpdate {
  recipientId: string;
  status: string;
  providerMessageId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  isRetryable: boolean | null;
}

export interface IDeliveryPlanRecipientRepository {
  findByPlanId(planId: string): Promise<DeliveryPlanRecipient[]>;
  save(recipient: DeliveryPlanRecipient): Promise<void>;
  bulkSave(recipients: DeliveryPlanRecipient[]): Promise<void>;
  updateStatus(
    recipientId: string,
    status: string,
    providerMessageId: string | null,
    errorCode: string | null,
    errorMessage: string | null,
    isRetryable?: boolean | null,
  ): Promise<void>;
  bulkUpdateStatuses(updates: RecipientStatusUpdate[]): Promise<void>;
  bulkFailPendingByPlanId(planId: string, errorCode: string, errorMessage: string): Promise<number>;
}
