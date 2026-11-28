export type TorpedoBofBinding = {
  readonly sample_uuid: string;
  readonly parent_uuid: string | null;
  readonly sample_id: string;
  readonly product_id: string;
  readonly route_id: string;
  readonly branch_id: string;
  readonly tapping_epoch: number;
  readonly source_bf_sha256: string;
  readonly source_bof_sha256: string;
};
export type TorpedoBofOwner = { readonly contextKey: string; readonly tappingEpoch: number };
export function torpedoBofBindingKey(binding: TorpedoBofBinding): string {
  return JSON.stringify(binding);
}
