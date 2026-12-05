import type { AttemptResult } from '@domains/notification/domain/enums/attempt-result.enum';
import type { ChannelType } from '@domains/notification/domain/enums/channel-type.enum';
import type { ProviderType } from '@domains/notification/domain/enums/provider-type.enum';

/**
 * 전송 시도 데이터 (인프라 추적 테이블 투영)
 *
 * DeliveryAttempt는 도메인 애그리거트가 아닌 append-only 감사 로그이다.
 * 비즈니스 판단에 필요한 정보는 DeliveryPlan에 비정규화되어 있으므로
 * 간소한 데이터 인터페이스를 사용한다.
 */
export interface DeliveryAttemptData {
  id: string;
  planId: string;
  attemptNo: number;
  workerId: string;
  provider: ProviderType;
  channel: ChannelType;
  startedAt: Date;
  finishedAt: Date | null;
  latencyMs: number | null;
  result: AttemptResult | null;
  requestPayload: Record<string, unknown> | null;
  responsePayload: Record<string, unknown> | null;
  providerMessageId: string | null;
  httpStatus: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  errorCategory: string | null;
  traceId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateDeliveryAttemptData {
  planId: string;
  attemptNo: number;
  workerId: string;
  provider: ProviderType;
  channel: ChannelType;
  requestPayload: Record<string, unknown> | null;
}

export interface UpdateDeliveryAttemptResultData {
  result: AttemptResult;
  providerMessageId: string | null;
  httpStatus: number | null;
  responsePayload: Record<string, unknown> | null;
  latencyMs: number;
  errorCode: string | null;
  errorMessage: string | null;
  errorCategory: string | null;
}

export interface IDeliveryAttemptRepository {
  findByPlanId(planId: string): Promise<DeliveryAttemptData[]>;
  save(data: CreateDeliveryAttemptData): Promise<string>;
  updateResult(id: string, data: UpdateDeliveryAttemptResultData): Promise<void>;
}
