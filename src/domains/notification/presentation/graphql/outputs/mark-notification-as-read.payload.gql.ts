import { RelayMutationPayload } from '@sample/relay';
import { Field, ObjectType } from '@nestjs/graphql';

import { NotificationGql } from '@domains/notification/presentation/graphql/outputs/notification.output.gql';

export interface MarkNotificationAsReadPayloadGqlProps {
  readonly localMembershipId: string;
  readonly notification: NotificationGql | null;
  readonly clientMutationId: string | undefined;
}

@ObjectType('MarkNotificationAsReadPayload', { description: '알림 읽음 처리 결과' })
export class MarkNotificationAsReadPayloadGql extends RelayMutationPayload {
  readonly localMembershipId: string;

  @Field(() => NotificationGql, { nullable: true, description: '읽음 처리된 알림' })
  readonly notification: NotificationGql | null;

  constructor(props: MarkNotificationAsReadPayloadGqlProps) {
    super();
    this.localMembershipId = props.localMembershipId;
    this.notification = props.notification;
    this.clientMutationId = props.clientMutationId;
  }
}
