import { RelayMutationPayload } from '@sample/relay';
import { Field, ObjectType } from '@nestjs/graphql';

import { CourseGql } from '@domains/course/presentation/graphql/outputs/course.output.gql';

@ObjectType('MarkAttendancePayload')
export class MarkAttendancePayloadGql extends RelayMutationPayload {
  courseId!: string;

  readonly localMembershipId: string;

  @Field(() => CourseGql, { nullable: true, description: '강좌' })
  course?: CourseGql;

  constructor(localMembershipId: string) {
    super();
    this.localMembershipId = localMembershipId;
  }
}
