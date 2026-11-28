import type { LfRefiningReceipt } from './lfRefiningBinding';
import { lfRefiningBindingKey } from './lfRefiningBinding';
import { LF_REFINING_DURATION_S } from './lfRefiningState';
import type { LfRefiningState } from './lfRefiningState';
import { LF_TUNDISH_DESIGN as d } from './lfTundishDesign';

export type LfTundishOwner = { readonly refiningBindingKey: string; readonly refiningEpoch: number };
export type LfTundishReceipt = {
  readonly refining: LfRefiningReceipt; readonly refining_binding_key: string; readonly refining_epoch: number;
  readonly design_revision: string; readonly vessel_uuid: string; readonly bowl_uuids: readonly string[]; readonly pool_uuid: string;
  readonly native_cast_uuid: string; readonly native_cast_sha256: string; readonly receiver_mesh_uuid: string;
  readonly receiver_floor_y: number; readonly initial_volume_m3: number; readonly docking_verified: boolean; readonly refining_verified: boolean; readonly geometry_ready: boolean;
};
export type LfTundishAdmission = { readonly ready: boolean; readonly refiningState: LfRefiningState; readonly refiningReceipt: LfRefiningReceipt | null; readonly receipt: LfTundishReceipt | null };
export const lfTundishBindingKey = (receipt: LfTundishReceipt) => JSON.stringify(receipt);
export function lfTundishAdmissionReady({ ready, refiningState: state, refiningReceipt: upstream, receipt }: LfTundishAdmission) {
  return Boolean(ready && upstream && receipt && state.status === 'finished' && state.stage === 'refined' && state.elapsed_s === LF_REFINING_DURATION_S && Number.isSafeInteger(state.epoch) && state.epoch >= 0 && state.bindingKey === lfRefiningBindingKey(upstream)
    && receipt.refining_binding_key === state.bindingKey && receipt.refining_epoch === state.epoch && lfRefiningBindingKey(receipt.refining) === state.bindingKey
    && receipt.design_revision === d.revision && receipt.vessel_uuid === upstream.vessel_uuid && receipt.bowl_uuids.length === 5 && new Set(receipt.bowl_uuids).size === 5 && receipt.bowl_uuids.every(uuid => upstream.docking.bowl_meshes.some(pin => pin.mesh_uuid === uuid)) && receipt.pool_uuid === upstream.docking.pool.mesh_uuid
    && receipt.native_cast_uuid && receipt.receiver_mesh_uuid && receipt.native_cast_sha256 === d.source_cast_sha256 && Math.abs(receipt.receiver_floor_y - d.receiver_floor_y) < 1e-7 && receipt.initial_volume_m3 === d.volume_m3 && receipt.docking_verified && receipt.refining_verified && receipt.geometry_ready);
}
