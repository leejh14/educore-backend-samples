export interface DeliveryContextInputDto {
  recipientRole: string;
  anchorAt: Date | null;
  timezone: string;
  payload: Record<string, unknown> | null;
  meta: Record<string, unknown> | null;
  recipientAddressRef: string | null;
  recipientAddress: string | null;
}
