import { RelayMutationInput } from '@sample/relay';
import { Field, ID, InputType } from '@nestjs/graphql';
import { IsEnum, IsNotEmpty, IsString } from 'class-validator';

import { AttendanceStatus } from '@domains/course/domain/enums/attendance-status.enum';

import '@domains/course/presentation/graphql/enums/attendance-status.enum.gql';

@InputType('MarkAttendanceInput')
export class MarkAttendanceInputGql extends RelayMutationInput {
  @IsString()
  @IsNotEmpty()
  @Field(() => ID, { nullable: false, description: '강좌 ID (Global ID)' })
  courseId!: string;

  @IsString()
  @IsNotEmpty()
  @Field(() => ID, { nullable: false, description: '수강생 멤버십 ID (Global ID)' })
  membershipId!: string;

  @IsString()
  @IsNotEmpty()
  @Field(() => ID, { nullable: false, description: '차시 ID (Global ID)' })
  lessonId!: string;

  @IsString()
  @IsNotEmpty()
  @Field(() => ID, { nullable: false, description: '수업 일정 ID (Global ID)' })
  classSessionId!: string;

  @IsEnum(AttendanceStatus)
  @Field(() => AttendanceStatus, { nullable: false, description: '출석 상태' })
  status!: AttendanceStatus;
}
