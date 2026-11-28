import type { BFTappingState } from './bfTappingState';
import { sampleBFTapping } from './bfTappingState';
import type { TorpedoBofBinding } from './torpedoBofBinding';
import { torpedoBofBindingKey } from './torpedoBofBinding';
import type { TorpedoBofState } from './torpedoBofState';
import { sampleTorpedoBof } from './torpedoBofState';

export type BofProcessReceipt = {
  readonly binding: TorpedoBofBinding;
  readonly torpedo_epoch: number;
  readonly torpedo_binding_key: string;
  readonly pool_uuid: string;
  readonly pool_geometry_uuid: string;
  readonly pool_parent_uuid: string;
};
export type BofProcessOwner = { readonly contextKey: string; readonly tappingEpoch: number; readonly torpedoEpoch: number };
export type BofProcessAdmission = {
  readonly tapping: BFTappingState;
  readonly torpedo: TorpedoBofState;
  readonly binding: TorpedoBofBinding | null;
  readonly receipt: BofProcessReceipt | null;
  readonly ready: boolean;
};
export const bofProcessBindingKey = (receipt: BofProcessReceipt) => JSON.stringify(receipt);
export function bofProcessAdmissionReady(admission: BofProcessAdmission): boolean {
  const { tapping, torpedo, binding, receipt, ready } = admission;
  if (!ready || !binding || !receipt || [binding.sample_uuid, binding.sample_id, binding.product_id, binding.route_id, binding.branch_id, binding.source_bf_sha256, binding.source_bof_sha256, receipt.pool_uuid, receipt.pool_geometry_uuid, receipt.pool_parent_uuid].some(value => value.length === 0)) return false;
  if (torpedoBofBindingKey(binding) !== torpedoBofBindingKey(receipt.binding) || receipt.torpedo_binding_key !== torpedo.bindingKey || torpedo.bindingKey !== torpedoBofBindingKey(binding) || receipt.torpedo_epoch !== torpedo.epoch || binding.tapping_epoch !== tapping.epoch) return false;
  const upstream = sampleBFTapping(tapping).quantities, transport = sampleTorpedoBof(torpedo, upstream.received);
  return tapping.status === 'finished' && !tapping.tapOpen && upstream.solid === 0 && upstream.molten === 0 && upstream.runner === 0 && upstream.falling === 0 && upstream.received === 1 &&
    torpedo.stage === 'returned' && torpedo.status === 'finished' && !torpedo.gateOpen && transport.quantities.car === 0 && transport.quantities.transfer === 0 && transport.quantities.bof === 1 && transport.arrived === 1;
}
