// 공개용 재구성: 기존 Provider에 단건 발송 전략을 연결하는 조립 예시입니다.
import { NotificationProviderService } from "./notification-provider.service";
import {
  SingleRecipientBatchSender,
  type RecipientContentResolver,
  type SingleChannelTransport,
} from "../senders/single-recipient-batch-sender";

/** 호출자는 실제 채널 transport와 발송계획 수신자 행 ID로 콘텐츠를 조회하는 함수를 주입합니다. */
export function createSingleRecipientProvider(
  transport: SingleChannelTransport,
  options: { concurrency: number; resolveContent?: RecipientContentResolver },
): NotificationProviderService {
  return new NotificationProviderService([
    new SingleRecipientBatchSender(transport, options),
  ]);
}
