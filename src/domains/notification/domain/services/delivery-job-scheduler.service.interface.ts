/**
 * 전송 계획 Job 스케줄러 추상화
 *
 * DeliveryPlan의 dueAt/retryAt 시각에 맞춰 dispatch(claim+send)를 트리거하는
 * 지연 실행 job을 스케줄링/취소한다.
 *
 * jobKey 포맷: `${tenantId}:dispatch:${deliveryPlanId}`
 * 동일 deliveryPlanId로 재호출 시 기존 예약이 원자적으로 교체(replace)된다.
 */
export interface IDeliveryJobSchedulerService {
  /**
   * 지정된 시각에 DeliveryPlan dispatch(claim+send) job을 스케줄링한다.
   * 동일 deliveryPlanId로 재호출 시 기존 예약을 원자적으로 교체한다.
   */
  scheduleDispatch(params: ScheduleDispatchParams): Promise<void>;

  /**
   * 스케줄된 dispatch job을 취소한다.
   * 이미 실행 중이거나 존재하지 않는 job은 무시한다.
   */
  cancelDispatch(params: CancelDispatchParams): Promise<void>;
}

export interface ScheduleDispatchParams {
  deliveryPlanId: string;
  runAt: Date;
  priority?: number;
}

export interface CancelDispatchParams {
  deliveryPlanId: string;
}
