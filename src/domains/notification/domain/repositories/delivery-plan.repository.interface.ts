import type { ConnectionArgsDto, ConnectionDto } from '@sample/relay';

import type { DeliveryPlan } from '@domains/notification/domain/aggregates/delivery-plan.aggregate';
import type { ChannelType } from '@domains/notification/domain/enums/channel-type.enum';
import type { DeliveryPlanOrderField } from '@domains/notification/domain/enums/delivery-plan-order-field.enum';
import type { DeliveryPlanStatus } from '@domains/notification/domain/enums/delivery-plan-status.enum';
import type { ProviderType } from '@domains/notification/domain/enums/provider-type.enum';
import type { OrderDirection } from '@shared/domain/enums/order-direction.enum';

export interface DeliveryPlanFilterParams {
  readonly status?: DeliveryPlanStatus;
  readonly channel?: ChannelType;
  readonly provider?: ProviderType;
  readonly createdAtFrom?: Date;
  readonly createdAtTo?: Date;
}

export interface DeliveryPlanOrderParams {
  readonly field: DeliveryPlanOrderField;
  readonly direction: OrderDirection;
}

export interface IDeliveryPlanRepository {
  acquireOriginNotificationLock(notificationId: string): Promise<void>;
  findByOriginNotification(input: { readonly notificationId: string; readonly deliveryGeneration: number }): Promise<DeliveryPlan | null>;
  findByIdForUpdate(id: string): Promise<DeliveryPlan | null>;
  findById(id: string): Promise<DeliveryPlan | null>;
  findByNotificationId(notificationId: string): Promise<DeliveryPlan[]>;
  findAll(
    args: ConnectionArgsDto,
    filter?: DeliveryPlanFilterParams,
    order?: DeliveryPlanOrderParams,
  ): Promise<ConnectionDto<DeliveryPlan>>;
  countByStatus(): Promise<Record<DeliveryPlanStatus, number>>;
  save(plan: DeliveryPlan): Promise<void>;
}
