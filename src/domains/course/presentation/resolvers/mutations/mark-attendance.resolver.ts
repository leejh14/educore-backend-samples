import { fromGlobalId } from '@sample/relay';
import { Args, Mutation, Resolver } from '@nestjs/graphql';

import { CurrentAuth } from '@auth/decorators/current-auth.decorator';
import { RequireFeature } from '@auth/decorators/require-feature.decorator';
import { RequirePermission } from '@auth/decorators/require-permission.decorator';
import { PERMISSIONS } from '@auth/permissions/permission.catalog';
import { AuthContext, requireTenantAuth } from '@auth/types/auth-context.type';
import { MarkAttendanceUseCase } from '@domains/course/application/use-cases/commands/mark-attendance.use-case';
import { MarkAttendanceInputGql } from '@domains/course/presentation/graphql/inputs/mark-attendance.input.gql';
import { MarkAttendancePayloadGql } from '@domains/course/presentation/graphql/outputs/mark-attendance.payload.gql';
import { MarkAttendanceGqlMapper } from '@domains/course/presentation/mappers/mark-attendance.gql.mapper';

@RequireFeature('course')
@Resolver()
export class MarkAttendanceResolver {
  constructor(private readonly useCase: MarkAttendanceUseCase) {}

  @RequirePermission(PERMISSIONS.LEARNING.ATTENDANCE_MANAGE)
  @Mutation(() => MarkAttendancePayloadGql, {
    name: 'markAttendance',
    description: '출석 기록 (출석/결석)',
  })
  async markAttendance(@CurrentAuth() auth: AuthContext, @Args('input') input: MarkAttendanceInputGql): Promise<MarkAttendancePayloadGql> {
    const tenantAuth = requireTenantAuth(auth);
    const { id: courseId } = fromGlobalId(input.courseId);
    const { id: membershipId } = fromGlobalId(input.membershipId);
    const { id: lessonId } = fromGlobalId(input.lessonId);
    const { id: classSessionId } = fromGlobalId(input.classSessionId);

    const result = await this.useCase.execute({
      courseId,
      membershipId,
      lessonId,
      classSessionId,
      status: input.status,
      markedByMembershipId: tenantAuth.tenant.membershipId,
    });

    return MarkAttendanceGqlMapper.toGql({ result, clientMutationId: input.clientMutationId });
  }
}
