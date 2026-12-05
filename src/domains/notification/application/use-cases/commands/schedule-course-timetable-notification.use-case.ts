// 공개용 재구성: 변경 이력과 원본 이벤트 ID를 수신자별 예약에 담는다.
import { TransactionPropagation } from '@mikro-orm/core';
import { Transactional } from '@mikro-orm/decorators/legacy';
import { EntityManager } from '@mikro-orm/postgresql';
import { Inject, Injectable } from '@nestjs/common';

import type { ICourseContextAcl } from '@domains/notification/application/acl/course-context.acl.interface';
import type { ScheduleCourseTimetableNotificationInput } from '@domains/notification/application/dto/inputs/schedule-course-timetable-notification.input.dto';
import { NotificationContentResolverService } from '@domains/notification/application/services/notification-content-resolver.service';
import {
  COURSE_CONTEXT_ACL,
  COURSE_TIMETABLE_NOTIFICATION_SOURCE_TYPE,
  NOTIFICATION_FAN_OUT_SCHEDULER_SERVICE,
} from '@domains/notification/domain/constants';
import { ChannelType } from '@domains/notification/domain/enums/channel-type.enum';
import { NotificationCategory } from '@domains/notification/domain/enums/notification-category.enum';
import { NotificationEventType } from '@domains/notification/domain/enums/notification-event-type.enum';
import { RecipientRole } from '@domains/notification/domain/enums/recipient-role.enum';
import type { INotificationFanOutSchedulerService } from '@domains/notification/domain/services/notification-fan-out-scheduler.service.interface';
import { isNotificationEventId } from '@domains/notification/domain/value-objects/notification-dedupe-key';
import { ValidationException } from '@shared/application/exceptions/validation.exception';
import { CURRENT_TENANT_TIMEZONE_SERVICE } from '@shared/domain/constants';
import type { ICurrentTenantTimezoneService } from '@shared/domain/services/current-tenant-timezone.service.interface';

@Injectable()
export class ScheduleCourseTimetableNotificationUseCase {
  constructor(
    @Inject(COURSE_CONTEXT_ACL) private readonly courseContextAcl: ICourseContextAcl,
    @Inject(NOTIFICATION_FAN_OUT_SCHEDULER_SERVICE) private readonly scheduler: INotificationFanOutSchedulerService,
    @Inject(CURRENT_TENANT_TIMEZONE_SERVICE) private readonly timezoneService: ICurrentTenantTimezoneService,
    private readonly em: EntityManager,
    private readonly contentResolver: NotificationContentResolverService,
  ) {}

  @Transactional({ propagation: TransactionPropagation.REQUIRED })
  async execute(input: ScheduleCourseTimetableNotificationInput): Promise<void> {
    if (!isNotificationEventId(input.eventId)) {
      throw new ValidationException({ message: '시간표 변경 알림 예약에 원본 이벤트 ID가 필요합니다.' });
    }

    const [course, membershipIds, timezone] = await Promise.all([
      this.courseContextAcl.getCourseById(input.courseId),
      this.courseContextAcl.findEnrolledStudentMembershipIdsByCourseId(input.courseId),
      this.timezoneService.getCurrentTimezone(),
    ]);
    if (course === null || membershipIds.length === 0) return;
    const content = await this.contentResolver.getContent({
      templateKey: NotificationEventType.COURSE_TIMETABLE_CHANGED,
      channel: ChannelType.IN_APP,
      variables: { courseName: course.title },
    });
    await this.scheduler.scheduleBatch(
      [...new Set(membershipIds)].map((recipientId) => ({
        recipientId,
        recipientRole: RecipientRole.STUDENT,
        eventType: NotificationEventType.COURSE_TIMETABLE_CHANGED,
        sourceEntityType: COURSE_TIMETABLE_NOTIFICATION_SOURCE_TYPE,
        eventId: input.eventId,
        sourceEntityId: input.changeId,
        title: content.subject ?? '',
        body: content.body,
        link: input.courseId,
        category: NotificationCategory.CLASS_INFO,
        payload: { courseId: input.courseId, courseName: course.title, changeId: input.changeId },
        meta: null,
        anchorAt: null,
        timezone,
        recipientAddressRef: null,
        recipientAddress: null,
        allowedChannels: [ChannelType.IN_APP],
      })),
    );
  }
}
