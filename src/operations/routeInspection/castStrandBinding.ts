import type { CastMoldReceipt } from './castMoldBinding';
import { castMoldBindingKey } from './castMoldBinding';
import type { CastMoldState } from './castMoldState';
import { CAST_MOLD_DURATION_S } from './castMoldState';
import { CAST_STRAND_DESIGN as d } from './castStrandDesign';

export type CastStrandOwner = { readonly moldBindingKey: string; readonly moldEpoch: number };
export type CastStrandReceipt = {
  readonly mold: CastMoldReceipt; readonly mold_binding_key: string; readonly mold_epoch: number;
  readonly design_revision: string; readonly source_sample_uuid: string; readonly source_receiver_uuid: string;
  readonly source_geometry_uuid: string; readonly native_roll_uuid: string; readonly native_surface_uuid: string;
  readonly initial_volume_m3: number; readonly actual_received: boolean; readonly geometry_ready: boolean;
};
export type CastStrandAdmission = { readonly ready: boolean; readonly moldState: CastMoldState; readonly moldReceipt: CastMoldReceipt | null; readonly receipt: CastStrandReceipt | null };
export const castStrandBindingKey = (receipt: CastStrandReceipt) => JSON.stringify(receipt);
export function castStrandAdmissionReady({ ready, moldState: state, moldReceipt: upstream, receipt }: CastStrandAdmission) {
  return Boolean(ready && upstream && receipt && state.status === 'finished' && state.stage === 'received' && state.elapsed_s === CAST_MOLD_DURATION_S
    && Number.isSafeInteger(state.epoch) && state.epoch >= 0 && state.bindingKey === castMoldBindingKey(upstream)
    && receipt.mold_binding_key === state.bindingKey && receipt.mold_epoch === state.epoch && castMoldBindingKey(receipt.mold) === state.bindingKey
    && receipt.design_revision === d.revision && receipt.source_sample_uuid === upstream.source_sample_uuid
    && receipt.source_receiver_uuid && receipt.source_geometry_uuid && receipt.native_roll_uuid && receipt.native_surface_uuid
    && receipt.initial_volume_m3 === d.volume_m3 && receipt.actual_received && receipt.geometry_ready);
}
