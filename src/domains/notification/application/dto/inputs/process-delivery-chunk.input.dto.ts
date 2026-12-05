import type { DeliveryChunkItemInputDto } from '@domains/notification/application/dto/inputs/delivery-chunk-item.input.dto';

export interface ProcessDeliveryChunkInputDto {
  items: DeliveryChunkItemInputDto[];
}
