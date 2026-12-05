import { Logger } from '@nestjs/common';

import type { ChannelType } from '@domains/notification/domain/enums/channel-type.enum';
import type { ProviderType } from '@domains/notification/domain/enums/provider-type.enum';
import { DuplicateSenderException } from '@domains/notification/domain/exceptions/duplicate-sender.exception';
import { UnsupportedProviderException } from '@domains/notification/domain/exceptions/unsupported-provider.exception';
import type {
  INotificationProviderService,
  SendBatchNotificationParams,
  SendBatchNotificationResult,
  SendNotificationParams,
  SendNotificationResult,
} from '@domains/notification/domain/services/notification-provider.service.interface';
import type { INotificationChannelSender } from '@domains/notification/infrastructure/senders/channel-sender.service.interface';

/**
 * INotificationProviderService 구현체
 *
 * provider + channel 조합에 따라 구체 sender에게 위임한다.
 * Module useFactory에서 환경별로 적절한 INotificationChannelSender를 주입받아 생성된다.
 *
 * 새 sender 추가 시:
 *  1. INotificationChannelSender 구현체 생성
 *  2. NotificationInfrastructureModule의 sender 배열 등록에 추가
 */
export class NotificationProviderService implements INotificationProviderService {
  private readonly logger = new Logger(NotificationProviderService.name);
  private readonly senderMap: Map<string, INotificationChannelSender>;

  constructor(senders: INotificationChannelSender[]) {
    this.senderMap = new Map<string, INotificationChannelSender>();

    for (const sender of senders) {
      const key = this.buildKey(sender.provider, sender.channel);
      if (this.senderMap.has(key)) {
        throw new DuplicateSenderException(key);
      }
      this.senderMap.set(key, sender);
    }

    this.logger.log(`Registered channel senders: ${[...this.senderMap.keys()].join(', ')}`);
  }

  async send(params: SendNotificationParams): Promise<SendNotificationResult> {
    const key = this.buildKey(params.provider, params.channel);
    const sender = this.senderMap.get(key);

    if (!sender) {
      throw new UnsupportedProviderException(key);
    }

    return sender.send({
      recipientAddress: params.recipientAddress,
      subject: params.subject,
      body: params.body,
      templateCode: params.templateCode,
    });
  }

  async sendBatch(params: SendBatchNotificationParams): Promise<SendBatchNotificationResult> {
    const key = this.buildKey(params.provider, params.channel);
    const sender = this.senderMap.get(key);

    if (!sender) {
      throw new UnsupportedProviderException(key);
    }

    const batchResult = await sender.sendBatch({
      recipients: params.recipients,
      subject: params.subject,
      body: params.body,
      templateCode: params.templateCode,
    });

    return { results: batchResult.results };
  }

  private buildKey(provider: ProviderType, channel: ChannelType): string {
    return `${provider}:${channel}`;
  }
}
