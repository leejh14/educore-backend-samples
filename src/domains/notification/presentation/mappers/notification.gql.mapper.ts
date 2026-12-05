import type { ConnectionDto } from '@sample/relay';
import { PageInfo, toGlobalId } from '@sample/relay';
import { isNonNullish, isNullish } from 'remeda';

import type { NotificationCountsOutputDto } from '@domains/notification/application/dto/outputs/notification-counts.output.dto';
import type { NotificationDetailOutputDto } from '@domains/notification/application/dto/outputs/notification-detail.output.dto';
import { MarkNotificationAsReadPayloadGql } from '@domains/notification/presentation/graphql/outputs/mark-notification-as-read.payload.gql';
import {
  NotificationConnectionGql,
  NotificationEdgeGql,
} from '@domains/notification/presentation/graphql/outputs/notification-connection.output.gql';
import { NotificationCountsGql } from '@domains/notification/presentation/graphql/outputs/notification-counts.output.gql';
import { NotificationGql } from '@domains/notification/presentation/graphql/outputs/notification.output.gql';

export const NOTIFICATION_TYPE_NAME = 'Notification';

function ensureDateNullable(value: Date | string | null): Date | null {
  if (isNullish(value)) return null;
  return value instanceof Date ? value : new Date(value);
}

export class NotificationGqlMapper {
  static toGql(dto: NotificationDetailOutputDto): NotificationGql {
    const gql = new NotificationGql();
    gql.id = toGlobalId(NOTIFICATION_TYPE_NAME, dto.id);
    gql.type = dto.type;
    gql.category = dto.category;
    gql.title = dto.title;
    gql.body = dto.body;
    gql.referenceGlobalId = isNonNullish(dto.link) && isNonNullish(dto.linkNodeType) ? toGlobalId(dto.linkNodeType, dto.link) : null;
    gql.status = dto.status;
    gql.readAt = ensureDateNullable(dto.readAt);
    gql.sentAt = ensureDateNullable(dto.doneAt);
    gql.createdAt = dto.createdAt;
    return gql;
  }

  static toConnectionGql(connection: ConnectionDto<NotificationDetailOutputDto>): NotificationConnectionGql {
    const connectionGql = new NotificationConnectionGql();

    connectionGql.edges = connection.edges.map((edge) => {
      const edgeGql = new NotificationEdgeGql();
      edgeGql.node = NotificationGqlMapper.toGql(edge.node);
      edgeGql.cursor = edge.cursor;
      return edgeGql;
    });

    const pageInfoGql = new PageInfo();
    pageInfoGql.hasNextPage = connection.pageInfo.hasNextPage;
    pageInfoGql.hasPreviousPage = connection.pageInfo.hasPreviousPage;
    pageInfoGql.startCursor = connection.pageInfo.startCursor;
    pageInfoGql.endCursor = connection.pageInfo.endCursor;
    connectionGql.pageInfo = pageInfoGql;

    return connectionGql;
  }

  static toNotificationCountsGql(dto: NotificationCountsOutputDto): NotificationCountsGql {
    const gql = new NotificationCountsGql();
    gql.unreadCount = dto.unreadCount;
    gql.readCount = dto.readCount;
    return gql;
  }

  static toMarkAsReadPayload(dto: NotificationDetailOutputDto, clientMutationId?: string): MarkNotificationAsReadPayloadGql {
    return new MarkNotificationAsReadPayloadGql({
      localMembershipId: dto.recipientId,
      notification: NotificationGqlMapper.toGql(dto),
      clientMutationId,
    });
  }
}
