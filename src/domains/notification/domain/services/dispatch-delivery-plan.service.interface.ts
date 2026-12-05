export interface DispatchDeliveryPlanServiceInput {
  deliveryPlanId: string;
}

export interface IDispatchDeliveryPlanService {
  execute(input: DispatchDeliveryPlanServiceInput): Promise<void>;
}
