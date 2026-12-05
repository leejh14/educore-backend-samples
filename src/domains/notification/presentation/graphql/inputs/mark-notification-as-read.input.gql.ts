import { RelayMutationInput } from '@sample/relay';
import { Field, ID, InputType } from '@nestjs/graphql';
import { IsNotEmpty } from 'class-validator';

@InputType('MarkNotificationAsReadInput', { description: '알림 읽음 처리 입력' })
export class MarkNotificationAsReadInputGql extends RelayMutationInput {
  @Field(() => ID, { nullable: false, description: '알림 Global ID' })
  @IsNotEmpty()
  notificationId!: string;
}
