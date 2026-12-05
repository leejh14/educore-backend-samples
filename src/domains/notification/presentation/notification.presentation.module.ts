// 공개용 발췌: 핵심 흐름의 DI 등록만 남겼습니다. 전체 실행 모듈은 아닙니다.
import { Module } from '@nestjs/common';
import { NotificationApplicationModule } from '@domains/notification/application/notification.application.module';

import { MarkNotificationAsReadResolver } from '@domains/notification/presentation/resolvers/mutations/mark-notification-as-read.resolver';

@Module({
  imports: [NotificationApplicationModule],
  providers: [MarkNotificationAsReadResolver],
})
export class NotificationPresentationModule {}
