import type { LfTundishReceipt } from './lfTundishBinding';
import { lfTundishBindingKey } from './lfTundishBinding';
import { LF_TUNDISH_DURATION_S } from './lfTundishState';
import type { LfTundishState } from './lfTundishState';
import { CAST_MOLD_DESIGN as d } from './castMoldDesign';

export type CastMoldOwner = { readonly tundishBindingKey: string; readonly tundishEpoch: number };
export type CastMoldReceipt = {
  readonly tundish: LfTundishReceipt; readonly tundish_binding_key: string; readonly tundish_epoch: number;
  readonly design_revision: string; readonly source_sample_uuid: string; readonly source_pool_uuid: string;
  readonly native_cast_uuid: string; readonly native_cast_sha256: string; readonly native_sen_uuid: string;
  readonly native_mold_uuid: string; readonly native_support_uuid: string; readonly mold_floor_y: number;
  readonly initial_volume_m3: number; readonly geometry_ready: boolean;
};
export type CastMoldAdmission = { readonly ready: boolean; readonly tundishState: LfTundishState; readonly tundishReceipt: LfTundishReceipt | null; readonly receipt: CastMoldReceipt | null };
export const castMoldBindingKey = (receipt: CastMoldReceipt) => JSON.stringify(receipt);
export function castMoldAdmissionReady({ ready, tundishState: state, tundishReceipt: upstream, receipt }: CastMoldAdmission) {
  return Boolean(ready && upstream && receipt && state.status === 'finished' && state.stage === 'received' && state.elapsed_s === LF_TUNDISH_DURATION_S && Number.isSafeInteger(state.epoch) && state.epoch >= 0 && state.bindingKey === lfTundishBindingKey(upstream)
    && receipt.tundish_binding_key === state.bindingKey && receipt.tundish_epoch === state.epoch && lfTundishBindingKey(receipt.tundish) === state.bindingKey
    && receipt.design_revision === d.revision && receipt.source_sample_uuid === upstream.refining.docking.upstream.binding.sample_uuid && receipt.source_pool_uuid && receipt.native_cast_uuid === upstream.native_cast_uuid
    && receipt.native_cast_sha256 === d.source_cast_sha256 && receipt.native_sen_uuid && receipt.native_mold_uuid && receipt.native_support_uuid && Math.abs(receipt.mold_floor_y - d.mold_floor_y) < 1e-7 && receipt.initial_volume_m3 === d.volume_m3 && receipt.geometry_ready);
}
