import { TransactionPropagation } from '@mikro-orm/core';
import { Transactional } from '@mikro-orm/decorators/legacy';
import { EntityManager } from '@mikro-orm/postgresql';
import { Inject, Injectable } from '@nestjs/common';
import { isNullish } from 'remeda';

import type { MarkNotificationAsReadInputDto } from '@domains/notification/application/dto/inputs/mark-notification-as-read.input.dto';
import type { NotificationDetailOutputDto } from '@domains/notification/application/dto/outputs/notification-detail.output.dto';
import { NotificationDetailMapper } from '@domains/notification/application/mappers/notification-detail.mapper';
import { NOTIFICATION_REPOSITORY } from '@domains/notification/domain/constants';
import { NotificationNotFoundException } from '@domains/notification/domain/exceptions/notification-not-found.exception';
import type { INotificationRepository } from '@domains/notification/domain/repositories/notification.repository.interface';
import { ForbiddenException } from '@shared/exceptions/forbidden.exception';

@Injectable()
export class MarkNotificationAsReadUseCase {
  constructor(
    private readonly em: EntityManager,
    @Inject(NOTIFICATION_REPOSITORY)
    private readonly notificationRepo: INotificationRepository,
  ) {}

  @Transactional({ propagation: TransactionPropagation.REQUIRED })
  async execute(input: MarkNotificationAsReadInputDto): Promise<NotificationDetailOutputDto> {
    const notification = await this.notificationRepo.findById(input.notificationId);

    if (isNullish(notification)) {
      throw new NotificationNotFoundException(input.notificationId);
    }

    if (notification.recipientId !== input.recipientId) {
      throw new ForbiddenException({
        message: '본인의 알림만 읽음 처리할 수 있습니다.',
      });
    }

    notification.markAsRead();
    await this.notificationRepo.save(notification);

    return NotificationDetailMapper.toDto(notification);
  }
}
