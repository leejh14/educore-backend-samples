import { DateTime } from 'luxon';

import { EVENT_PRIORITY_NORMAL, NOTIFICATION_CONSTANTS } from '@domains/notification/domain/constants';
import { DeliveryPlanRecipient } from '@domains/notification/domain/entities/delivery-plan-recipient.entity';
import { AttemptResult } from '@domains/notification/domain/enums/attempt-result.enum';
import type { ChannelType } from '@domains/notification/domain/enums/channel-type.enum';
import { DeliveryPlanRecipientStatus } from '@domains/notification/domain/enums/delivery-plan-recipient-status.enum';
import { DeliveryPlanStatus } from '@domains/notification/domain/enums/delivery-plan-status.enum';
import type { ProviderType } from '@domains/notification/domain/enums/provider-type.enum';
import { InvalidDeliveryOutcomeException } from '@domains/notification/domain/exceptions/invalid-delivery-outcome.exception';
import { InvalidDeliveryPlanTransitionException } from '@domains/notification/domain/exceptions/invalid-delivery-plan-transition.exception';
import { transition, DeliveryPlanEvent, isTerminalState } from '@domains/notification/domain/state-machines/delivery-plan-status.machine';
import type { DeliveryPlanEventType } from '@domains/notification/domain/state-machines/delivery-plan-status.machine';
import { AggregateRoot } from '@shared/domain/aggregate-root';
import type { BaseEntityProps } from '@shared/domain/base.entity';

export interface CreateDeliveryPlanProps {
  readonly originNotificationId?: string | null;
  readonly deliveryGeneration?: number | null;
  scheduleKey: string;
  provider: ProviderType;
  channel: ChannelType;
  templateKey: string | null;
  templateVersion: number | null;
  payload: Record<string, unknown> | null;
  meta: Record<string, unknown> | null;
  anchorAt: Date | null;
  dueAt: Date;
  recipientCount: number;
  maxAttempts?: number;
  priority?: number;
}

export interface DeliveryPlanProps extends BaseEntityProps {
  readonly recipientSnapshots?: readonly DeliveryPlanRecipientSnapshot[];
  readonly originNotificationId?: string | null;
  readonly deliveryGeneration?: number | null;
  scheduleKey: string;
  provider: ProviderType;
  channel: ChannelType;
  templateKey: string | null;
  templateVersion: number | null;
  payload: Record<string, unknown> | null;
  meta: Record<string, unknown> | null;
  anchorAt: Date | null;
  dueAt: Date;
  retryAt: Date | null;
  status: DeliveryPlanStatus;
  lockedBy: string | null;
  lockedUntil: Date | null;
  attemptNo: number;
  maxAttempts: number;
  priority: number;
  cancelRequested: boolean;
  sendingAt: Date | null;
  completedAt: Date | null;
  canceledAt: Date | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  recipientCount: number;
  successCount: number;
  failureCount: number;
  jobScheduledAt: Date | null;
}

export class DeliveryPlan extends AggregateRoot {
  static create(props: CreateDeliveryPlanProps): DeliveryPlan {
    return new DeliveryPlan({
      originNotificationId: props.originNotificationId,
      deliveryGeneration: props.deliveryGeneration,
      scheduleKey: props.scheduleKey,
      provider: props.provider,
      channel: props.channel,
      templateKey: props.templateKey,
      templateVersion: props.templateVersion,
      payload: props.payload,
      meta: props.meta,
      anchorAt: props.anchorAt,
      dueAt: props.dueAt,
      retryAt: null,
      status: DeliveryPlanStatus.READY,
      lockedBy: null,
      lockedUntil: null,
      attemptNo: 0,
      maxAttempts: props.maxAttempts ?? NOTIFICATION_CONSTANTS.DEFAULT_MAX_ATTEMPTS,
      priority: props.priority ?? EVENT_PRIORITY_NORMAL,
      cancelRequested: false,
      sendingAt: null,
      completedAt: null,
      canceledAt: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      recipientCount: props.recipientCount,
      successCount: 0,
      failureCount: 0,
      jobScheduledAt: null,
    });
  }

  static reconstitute(props: DeliveryPlanProps): DeliveryPlan {
    const plan = new DeliveryPlan(props);
    for (const recipient of props.recipientSnapshots ?? []) {
      plan.recipients.push(DeliveryPlanRecipient.reconstitute(recipient));
    }
    return plan;
  }
  readonly originNotificationId: string | null;
  readonly deliveryGeneration: number | null;
  private readonly recipients: DeliveryPlanRecipient[];
  private _scheduleKey: string;
  private _provider: ProviderType;
  private _channel: ChannelType;
  private _templateKey: string | null;
  private _templateVersion: number | null;
  private _payload: Record<string, unknown> | null;
  private _meta: Record<string, unknown> | null;
  private _anchorAt: Date | null;
  private _dueAt: Date;
  private _retryAt: Date | null;
  private _status: DeliveryPlanStatus;
  private _lockedBy: string | null;
  private _lockedUntil: Date | null;
  private _attemptNo: number;
  private _maxAttempts: number;
  private _priority: number;
  private _cancelRequested: boolean;
  private _sendingAt: Date | null;
  private _completedAt: Date | null;
  private _canceledAt: Date | null;
  private _lastErrorCode: string | null;
  private _lastErrorMessage: string | null;
  private _recipientCount: number;
  private _successCount: number;
  private _failureCount: number;
  private _jobScheduledAt: Date | null;

  private constructor(props: DeliveryPlanProps) {
    super(props);
    this.recipients = [];
    this.originNotificationId = props.originNotificationId ?? null;
    this.deliveryGeneration = props.deliveryGeneration ?? null;
    this._scheduleKey = props.scheduleKey;
    this._provider = props.provider;
    this._channel = props.channel;
    this._templateKey = props.templateKey;
    this._templateVersion = props.templateVersion;
    this._payload = props.payload;
    this._meta = props.meta;
    this._anchorAt = props.anchorAt;
    this._dueAt = props.dueAt;
    this._retryAt = props.retryAt;
    this._status = props.status;
    this._lockedBy = props.lockedBy;
    this._lockedUntil = props.lockedUntil;
    this._attemptNo = props.attemptNo;
    this._maxAttempts = props.maxAttempts;
    this._priority = props.priority;
    this._cancelRequested = props.cancelRequested;
    this._sendingAt = props.sendingAt;
    this._completedAt = props.completedAt;
    this._canceledAt = props.canceledAt;
    this._lastErrorCode = props.lastErrorCode;
    this._lastErrorMessage = props.lastErrorMessage;
    this._recipientCount = props.recipientCount;
    this._successCount = props.successCount;
    this._failureCount = props.failureCount;
    this._jobScheduledAt = props.jobScheduledAt;
  }

  addRecipient(input: {
    readonly notificationId: string;
    readonly recipientId: string;
    readonly recipientAddressRef: string | null;
    readonly recipientAddress: string | null;
  }): void {
    this.recipients.push(
      DeliveryPlanRecipient.create({
        planId: this.id,
        notificationId: input.notificationId,
        recipientId: input.recipientId,
        recipientAddressRef: input.recipientAddressRef,
        recipientAddress: input.recipientAddress,
      }),
    );
  }

  toRecipientSnapshots(): readonly DeliveryPlanRecipientSnapshot[] {
    return this.recipients.map((recipient) => ({
      id: recipient.id,
      planId: this.id,
      notificationId: recipient.notificationId,
      recipientId: recipient.recipientId,
      recipientAddressRef: recipient.recipientAddressRef,
      recipientAddress: recipient.recipientAddress,
      status: recipient.status,
      providerMessageId: recipient.providerMessageId,
      errorCode: recipient.errorCode,
      errorMessage: recipient.errorMessage,
      isRetryable: recipient.isRetryable,
      createdAt: new Date(recipient.createdAt),
      updatedAt: new Date(recipient.updatedAt),
    }));
  }

  checkDispatchOwnership(input: { readonly workerId: string; readonly attemptNo: number; readonly now: Date }): boolean {
    return (
      this._status === DeliveryPlanStatus.SENDING &&
      this._lockedBy === input.workerId &&
      this._attemptNo === input.attemptNo &&
      this._lockedUntil !== null &&
      this._lockedUntil > input.now
    );
  }

  updateDispatchOutcome(input: DeliveryPlanDispatchOutcomeProps): void {
    if (this._status !== DeliveryPlanStatus.SENDING || this.recipients.length !== this._recipientCount) {
      throw new InvalidDeliveryOutcomeException();
    }
    if (input.result !== AttemptResult.SUCCESS && input.recipients.length > 0) throw new InvalidDeliveryOutcomeException();
    if (input.result === AttemptResult.CANCELED_BEFORE_SEND) {
      this.requestCancel();
      this.markAsCanceled();
      return;
    }
    if (input.result === AttemptResult.SUCCESS) {
      this.updateRecipientOutcomes(input.recipients);
      return;
    }
    if (input.result !== AttemptResult.RETRYABLE_ERROR && input.result !== AttemptResult.NON_RETRYABLE_ERROR) {
      throw new InvalidDeliveryOutcomeException();
    }
    if (input.errorCode === null || input.errorMessage === null) throw new InvalidDeliveryOutcomeException();
    if (input.result === AttemptResult.RETRYABLE_ERROR && this._attemptNo < this._maxAttempts && !this._cancelRequested) {
      this.markAsRetrying(input.errorCode, input.errorMessage);
      return;
    }
    for (const recipient of this.recipients) {
      if (recipient.status !== DeliveryPlanRecipientStatus.PENDING) continue;
      recipient.updateDeliveryOutcome({
        isSuccessful: false,
        providerMessageId: null,
        errorCode: input.errorCode,
        errorMessage: input.errorMessage,
        isRetryable: false,
      });
    }
    this.markAsFailedFinal(input.errorCode, input.errorMessage);
    this._successCount = this.recipients.filter((recipient) => recipient.status === DeliveryPlanRecipientStatus.SENT).length;
    this._failureCount = this.recipients.filter((recipient) => recipient.status === DeliveryPlanRecipientStatus.FAILED).length;
  }

  /** Worker: starts provider call → SENDING */
  startSending(): void {
    this._attemptNo += 1;
    this.applyTransition(DeliveryPlanEvent.START_SENDING);
    this._sendingAt = new Date();
    this._lockedUntil = new Date(Date.now() + NOTIFICATION_CONSTANTS.SENDING_TIMEOUT_SECONDS * 1000);
  }

  /** Worker: batch send completed → COMPLETED */
  markAsCompleted(successCount: number, failureCount: number): void {
    this.applyTransition(DeliveryPlanEvent.MARK_COMPLETED);
    this._successCount = successCount;
    this._failureCount = failureCount;
    this._completedAt = new Date();
    this._lockedBy = null;
    this._lockedUntil = null;
  }

  /** Worker: retryable failure → RETRYING */
  markAsRetrying(errorCode: string, errorMessage: string): void {
    this.applyTransition(DeliveryPlanEvent.MARK_RETRYING);
    this._lastErrorCode = errorCode;
    this._lastErrorMessage = errorMessage;
    const backoff = Math.min(
      NOTIFICATION_CONSTANTS.RETRY_BASE_SECONDS * Math.pow(2, this._attemptNo - 1),
      NOTIFICATION_CONSTANTS.RETRY_MAX_BACKOFF_SECONDS,
    );
    this._retryAt = DateTime.utc().plus({ seconds: backoff }).toJSDate();
    this._lockedBy = null;
    this._lockedUntil = null;
  }

  /** Worker: non-retryable or max exceeded → FAILED_FINAL */
  markAsFailedFinal(errorCode: string, errorMessage: string): void {
    this.applyTransition(DeliveryPlanEvent.MARK_FAILED_FINAL);
    this._lastErrorCode = errorCode;
    this._lastErrorMessage = errorMessage;
    this._lockedBy = null;
    this._lockedUntil = null;
  }

  /** Request cancellation (sets flag for CLAIMED/SENDING) */
  requestCancel(): void {
    if (isTerminalState(this._status)) {
      return;
    }
    this._cancelRequested = true;
    if (this._status === DeliveryPlanStatus.READY || this._status === DeliveryPlanStatus.RETRYING) {
      this.applyTransition(DeliveryPlanEvent.CANCEL);
      this._canceledAt = new Date();
    }
    this.markAsUpdated();
  }

  /** Direct cancel (for CLAIMED/SENDING states when cancel_requested detected) */
  markAsCanceled(): void {
    this.applyTransition(DeliveryPlanEvent.CANCEL);
    this._canceledAt = new Date();
    this._lockedBy = null;
    this._lockedUntil = null;
  }

  /** Reconciler: stuck claim → READY */
  recoverFromStuckClaim(): void {
    this.applyTransition(DeliveryPlanEvent.RECOVER_CLAIM);
    this._lockedBy = null;
    this._lockedUntil = null;
  }

  /** Reconciler: stuck sending → READY */
  recoverFromStuckSending(): void {
    this.applyTransition(DeliveryPlanEvent.RECOVER_SENDING);
    this._lockedBy = null;
    this._lockedUntil = null;
  }

  isTerminal(): boolean {
    return isTerminalState(this._status);
  }

  isCancelRequested(): boolean {
    return this._cancelRequested;
  }

  /** Record that a GW dispatch job has been scheduled for this plan */
  markJobScheduled(): void {
    this._jobScheduledAt = new Date();
    this.markAsUpdated();
  }

  /** Update payload (for QueryService data enrichment) */
  updatePayload(payload: Record<string, unknown>): void {
    this._payload = payload;
    this.markAsUpdated();
  }

  private updateRecipientOutcomes(outcomes: readonly DeliveryPlanRecipientOutcome[]): void {
    const pendingRecipients = this.recipients.filter((recipient) => recipient.status === DeliveryPlanRecipientStatus.PENDING);
    const outcomesByRecipientId = new Map(outcomes.map((outcome) => [outcome.recipientId, outcome]));
    if (
      outcomesByRecipientId.size !== outcomes.length ||
      outcomes.length !== pendingRecipients.length ||
      pendingRecipients.some((recipient) => !outcomesByRecipientId.has(recipient.id))
    )
      throw new InvalidDeliveryOutcomeException();
    for (const recipient of pendingRecipients) {
      const outcome = outcomesByRecipientId.get(recipient.id);
      if (outcome === undefined) throw new InvalidDeliveryOutcomeException();
      recipient.updateDeliveryOutcome({
        isSuccessful: outcome.isSuccessful,
        providerMessageId: outcome.providerMessageId,
        errorCode: outcome.errorCode,
        errorMessage: outcome.errorMessage,
        isRetryable: outcome.isRetryable,
      });
    }
    this.markAsCompleted(
      this.recipients.filter((recipient) => recipient.status === DeliveryPlanRecipientStatus.SENT).length,
      this.recipients.filter((recipient) => recipient.status === DeliveryPlanRecipientStatus.FAILED).length,
    );
  }

  private applyTransition(event: DeliveryPlanEventType): void {
    const fromStatus = this._status;
    const result = transition(this._status, event, {
      attemptNo: this._attemptNo,
      maxAttempts: this._maxAttempts,
      cancelRequested: this._cancelRequested,
    });

    if (!result.success) {
      throw new InvalidDeliveryPlanTransitionException(
        `Cannot transition from ${fromStatus} via ${event}` + (result.failedGuard ? ` (guard failed: ${result.failedGuard})` : ''),
      );
    }

    this._status = result.nextStatus;
    this.markAsUpdated();
  }

  get scheduleKey(): string {
    return this._scheduleKey;
  }

  get provider(): ProviderType {
    return this._provider;
  }

  get channel(): ChannelType {
    return this._channel;
  }

  get templateKey(): string | null {
    return this._templateKey;
  }

  get templateVersion(): number | null {
    return this._templateVersion;
  }

  get payload(): Record<string, unknown> | null {
    return this._payload ? { ...this._payload } : null;
  }

  get meta(): Record<string, unknown> | null {
    return this._meta ? { ...this._meta } : null;
  }

  get anchorAt(): Date | null {
    return this._anchorAt;
  }

  get dueAt(): Date {
    return this._dueAt;
  }

  get retryAt(): Date | null {
    return this._retryAt;
  }

  get status(): DeliveryPlanStatus {
    return this._status;
  }

  get lockedBy(): string | null {
    return this._lockedBy;
  }

  get lockedUntil(): Date | null {
    return this._lockedUntil;
  }

  get attemptNo(): number {
    return this._attemptNo;
  }

  get maxAttempts(): number {
    return this._maxAttempts;
  }

  get priority(): number {
    return this._priority;
  }

  get cancelRequested(): boolean {
    return this._cancelRequested;
  }

  get sendingAt(): Date | null {
    return this._sendingAt;
  }

  get completedAt(): Date | null {
    return this._completedAt;
  }

  get canceledAt(): Date | null {
    return this._canceledAt;
  }

  get lastErrorCode(): string | null {
    return this._lastErrorCode;
  }

  get lastErrorMessage(): string | null {
    return this._lastErrorMessage;
  }

  get recipientCount(): number {
    return this._recipientCount;
  }

  get successCount(): number {
    return this._successCount;
  }

  get failureCount(): number {
    return this._failureCount;
  }

  get jobScheduledAt(): Date | null {
    return this._jobScheduledAt;
  }
}

export interface DeliveryPlanRecipientSnapshot {
  readonly id: string;
  readonly planId: string;
  readonly notificationId: string;
  readonly recipientId: string;
  readonly recipientAddressRef: string | null;
  readonly recipientAddress: string | null;
  readonly status: DeliveryPlanRecipientStatus;
  readonly providerMessageId: string | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly isRetryable: boolean | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface DeliveryPlanRecipientOutcome {
  readonly recipientId: string;
  readonly isSuccessful: boolean;
  readonly providerMessageId: string | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly isRetryable: boolean;
}

export interface DeliveryPlanDispatchOutcomeProps {
  readonly result: AttemptResult;
  readonly recipients: readonly DeliveryPlanRecipientOutcome[];
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
}
