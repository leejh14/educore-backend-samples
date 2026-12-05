import { DeliveryPlanRecipientStatus } from '@domains/notification/domain/enums/delivery-plan-recipient-status.enum';
import { BaseEntity } from '@shared/domain/base.entity';
import type { BaseEntityProps } from '@shared/domain/base.entity';

export interface CreateDeliveryPlanRecipientProps {
  planId: string;
  notificationId: string;
  recipientId: string;
  recipientAddressRef: string | null;
  recipientAddress: string | null;
}

export interface DeliveryPlanRecipientProps extends BaseEntityProps {
  planId: string;
  notificationId: string;
  recipientId: string;
  recipientAddressRef: string | null;
  recipientAddress: string | null;
  status: DeliveryPlanRecipientStatus;
  providerMessageId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  isRetryable: boolean | null;
}

export interface DeliveryPlanRecipientOutcomeProps {
  readonly isSuccessful: boolean;
  readonly providerMessageId: string | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly isRetryable: boolean;
}

export class DeliveryPlanRecipient extends BaseEntity {
  static create(props: CreateDeliveryPlanRecipientProps): DeliveryPlanRecipient {
    return new DeliveryPlanRecipient({
      planId: props.planId,
      notificationId: props.notificationId,
      recipientId: props.recipientId,
      recipientAddressRef: props.recipientAddressRef,
      recipientAddress: props.recipientAddress,
      status: DeliveryPlanRecipientStatus.PENDING,
      providerMessageId: null,
      errorCode: null,
      errorMessage: null,
      isRetryable: null,
    });
  }

  static reconstitute(props: DeliveryPlanRecipientProps): DeliveryPlanRecipient {
    return new DeliveryPlanRecipient(props);
  }
  private _planId: string;
  private _notificationId: string;
  private _recipientId: string;
  private _recipientAddressRef: string | null;
  private _recipientAddress: string | null;
  private _status: DeliveryPlanRecipientStatus;
  private _providerMessageId: string | null;
  private _errorCode: string | null;
  private _errorMessage: string | null;
  private _isRetryable: boolean | null;

  private constructor(props: DeliveryPlanRecipientProps) {
    super(props);
    this._planId = props.planId;
    this._notificationId = props.notificationId;
    this._recipientId = props.recipientId;
    this._recipientAddressRef = props.recipientAddressRef;
    this._recipientAddress = props.recipientAddress;
    this._status = props.status;
    this._providerMessageId = props.providerMessageId;
    this._errorCode = props.errorCode;
    this._errorMessage = props.errorMessage;
    this._isRetryable = props.isRetryable;
  }

  updateDeliveryOutcome(props: DeliveryPlanRecipientOutcomeProps): void {
    this._status = DeliveryPlanRecipientStatus.FAILED;
    this._providerMessageId = props.providerMessageId;
    this._errorCode = props.errorCode;
    this._errorMessage = props.errorMessage;
    this._isRetryable = props.isRetryable;
    if (props.isSuccessful) {
      this._status = DeliveryPlanRecipientStatus.SENT;
      this._errorCode = null;
      this._errorMessage = null;
      this._isRetryable = null;
    }
    this.markAsUpdated();
  }

  markAsSent(providerMessageId: string): void {
    this._status = DeliveryPlanRecipientStatus.SENT;
    this._providerMessageId = providerMessageId;
    this.markAsUpdated();
  }

  markAsFailed(errorCode: string, errorMessage: string): void {
    this._status = DeliveryPlanRecipientStatus.FAILED;
    this._errorCode = errorCode;
    this._errorMessage = errorMessage;
    this.markAsUpdated();
  }

  get isRetryable(): boolean | null {
    return this._isRetryable;
  }

  get planId(): string {
    return this._planId;
  }

  get notificationId(): string {
    return this._notificationId;
  }

  get recipientId(): string {
    return this._recipientId;
  }

  get recipientAddressRef(): string | null {
    return this._recipientAddressRef;
  }

  get recipientAddress(): string | null {
    return this._recipientAddress;
  }

  get status(): DeliveryPlanRecipientStatus {
    return this._status;
  }

  get providerMessageId(): string | null {
    return this._providerMessageId;
  }

  get errorCode(): string | null {
    return this._errorCode;
  }

  get errorMessage(): string | null {
    return this._errorMessage;
  }
}
