// 공개용 재구성: 이력서의 단건 발송 선택을 기존 채널 계약으로 표현합니다. 현재 운영 sender의 복사본이 아닙니다.
import type {
  BatchChannelSendParams,
  BatchChannelSendResult,
  BatchRecipientResult,
  ChannelSendParams,
  ChannelSendResult,
  INotificationChannelSender,
} from "./channel-sender.service.interface.ts";

/**
 * 외부 provider의 접수 성공만 반환하는 경계입니다. 최종 전달 완료를 뜻하지 않습니다.
 * 성공 응답은 정수 2xx httpStatus와 비어 있지 않은 providerMessageId를 포함해야 합니다.
 * HTTP 2xx 본문의 업무 오류도 transport가 해석해 예외로 전달합니다.
 * 미접수가 확인되어 재요청이 안전한 실패만 RecipientSendError(..., true)로 분류합니다.
 * timeout처럼 접수 여부를 모르는 실패는 일반 예외 또는 isRetryable=false로 전달합니다.
 */
export type SingleChannelTransport = Pick<
  INotificationChannelSender,
  "provider" | "channel" | "send"
>;

/** DispatchDeliveryPlan 연결 시 recipientId는 회원 ID가 아닌 DeliveryPlanRecipient 행 ID입니다. */
export type RecipientContentResolver = (
  recipient: BatchChannelSendParams["recipients"][number],
  content: Omit<ChannelSendParams, "recipientAddress">,
) => Promise<Omit<ChannelSendParams, "recipientAddress">>;

/** isRetryable=true는 provider 미접수가 확인되어 재요청이 안전한 실패에만 사용합니다. */
export class RecipientSendError extends Error {
  readonly code: string;
  readonly isRetryable: boolean;

  constructor(code: string, message: string, isRetryable: boolean) {
    super(message);
    this.name = "RecipientSendError";
    this.code = code;
    this.isRetryable = isRetryable;
  }
}

/** 여러 수신자를 받는 계약을 유지하면서 실제 외부 요청은 수신자당 한 번씩 보냅니다. 동시성 한도는 배치 호출별입니다. */
export class SingleRecipientBatchSender implements INotificationChannelSender {
  readonly provider: INotificationChannelSender["provider"];
  readonly channel: INotificationChannelSender["channel"];
  private readonly transport: SingleChannelTransport;
  private readonly concurrency: number;
  private readonly resolveContent: RecipientContentResolver;

  constructor(
    transport: SingleChannelTransport,
    options: { concurrency: number; resolveContent?: RecipientContentResolver },
  ) {
    if (!Number.isSafeInteger(options.concurrency) || options.concurrency < 1) {
      throw new RangeError("concurrency must be a positive safe integer");
    }
    this.transport = transport;
    this.provider = transport.provider;
    this.channel = transport.channel;
    this.concurrency = options.concurrency;
    this.resolveContent =
      options.resolveContent ?? (async (_recipient, content) => content);
  }

  async send(params: ChannelSendParams): Promise<ChannelSendResult> {
    const result = await this.transport.send(params);
    if (!this.isConfirmedAcceptance(result)) {
      // 계약을 어긴 응답도 성공으로 기록하지 않으며, 상태 코드만으로 재시도를 결정하지 않습니다.
      throw new RecipientSendError(
        "UNCONFIRMED_SEND_RESULT",
        "Transport did not confirm provider acceptance",
        false,
      );
    }
    return result;
  }

  private isConfirmedAcceptance(result: unknown): result is ChannelSendResult {
    return (
      typeof result === "object" &&
      result !== null &&
      "httpStatus" in result &&
      typeof result.httpStatus === "number" &&
      Number.isInteger(result.httpStatus) &&
      result.httpStatus >= 200 &&
      result.httpStatus < 300 &&
      "providerMessageId" in result &&
      typeof result.providerMessageId === "string" &&
      result.providerMessageId.trim().length > 0
    );
  }

  async sendBatch(
    params: BatchChannelSendParams,
  ): Promise<BatchChannelSendResult> {
    const recipientIds = params.recipients.map(
      (recipient) => recipient.recipientId,
    );
    if (new Set(recipientIds).size !== recipientIds.length) {
      throw new RangeError("recipientId must be unique within a batch");
    }

    const results: BatchRecipientResult[] = new Array(params.recipients.length);
    let nextIndex = 0;
    const runWorker = async (): Promise<void> => {
      while (nextIndex < params.recipients.length) {
        const index = nextIndex++;
        const recipient = params.recipients[index];
        try {
          if (
            recipient.address === null ||
            recipient.address.trim().length === 0
          ) {
            throw new RecipientSendError(
              "INVALID_ADDRESS",
              "Recipient address is missing",
              false,
            );
          }
          const content = await this.resolveContent(recipient, {
            subject: params.subject,
            body: params.body,
            templateCode: params.templateCode,
          });
          const sent = await this.send({
            ...content,
            recipientAddress: recipient.address,
          });
          results[index] = {
            recipientId: recipient.recipientId,
            success: true,
            providerMessageId: sent.providerMessageId,
            errorCode: null,
            errorMessage: null,
            isRetryable: false,
          };
        } catch (error: unknown) {
          const classified = error instanceof RecipientSendError;
          results[index] = {
            recipientId: recipient.recipientId,
            success: false,
            providerMessageId: null,
            errorCode: classified ? error.code : "UNCLASSIFIED_SEND_FAILURE",
            errorMessage: classified
              ? error.message
              : "Send outcome requires investigation",
            // 미분류 timeout을 "전송되지 않았다"고 가정해 자동 재발송하지 않습니다.
            isRetryable: classified && error.isRetryable,
          };
        }
      }
    };

    await Promise.all(
      Array.from(
        { length: Math.min(this.concurrency, params.recipients.length) },
        runWorker,
      ),
    );
    return {
      results,
      httpStatus: results.some((result) => !result.success) ? 207 : 200,
    };
  }
}
