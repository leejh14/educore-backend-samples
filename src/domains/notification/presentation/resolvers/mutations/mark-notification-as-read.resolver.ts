import { assertGlobalIdType } from '@sample/relay';
import { Args, Mutation, Resolver } from '@nestjs/graphql';

import { CurrentAuth } from '@auth/decorators/current-auth.decorator';
import { RequirePermission } from '@auth/decorators/require-permission.decorator';
import { PERMISSIONS } from '@auth/permissions/permission.catalog';
import type { AuthContext } from '@auth/types/auth-context.type';
import { requireTenantAuth } from '@auth/types/auth-context.type';
import { MarkNotificationAsReadUseCase } from '@domains/notification/application/use-cases/commands/mark-notification-as-read.use-case';
import { MarkNotificationAsReadInputGql } from '@domains/notification/presentation/graphql/inputs/mark-notification-as-read.input.gql';
import { MarkNotificationAsReadPayloadGql } from '@domains/notification/presentation/graphql/outputs/mark-notification-as-read.payload.gql';
import { NotificationGqlMapper, NOTIFICATION_TYPE_NAME } from '@domains/notification/presentation/mappers/notification.gql.mapper';

@Resolver()
export class MarkNotificationAsReadResolver {
  constructor(private readonly markNotificationAsReadUseCase: MarkNotificationAsReadUseCase) {}

  @RequirePermission(PERMISSIONS.NOTIFICATION.BOX_READ)
  @Mutation(() => MarkNotificationAsReadPayloadGql, {
    name: 'markNotificationAsRead',
    description: '알림 읽음 처리',
  })
  async markNotificationAsRead(
    @CurrentAuth() auth: AuthContext,
    @Args('input', { type: () => MarkNotificationAsReadInputGql }) input: MarkNotificationAsReadInputGql,
  ): Promise<MarkNotificationAsReadPayloadGql> {
    const tenantAuth = requireTenantAuth(auth);
    const localId = assertGlobalIdType(input.notificationId, NOTIFICATION_TYPE_NAME);

    const result = await this.markNotificationAsReadUseCase.execute({
      notificationId: localId,
      recipientId: tenantAuth.tenant.membershipId,
    });

    return NotificationGqlMapper.toMarkAsReadPayload(result, input.clientMutationId);
  }
}
