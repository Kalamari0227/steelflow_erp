import type { BofProcessReceipt } from './bofProcessBinding';
import type { BofProcessState } from './bofProcessState';
import { firstLadleLfAdmissionReady, firstLadleLfBindingKey } from './firstLadleLfBinding';
import type { FirstLadleLfReceipt } from './firstLadleLfBinding';
import type { FirstLadleLfState } from './firstLadleLfState';
import { FIRST_LADLE_LF_DURATION_S } from './firstLadleLfState';
import { LF_REFINING_DESIGN as d } from './lfRefiningDesign';

export type LfRefiningPart = { readonly mesh_uuid: string; readonly geometry_uuid: string; readonly parent_uuid: string; readonly world_matrix: readonly number[] };
export type LfRefiningReceipt = {
  readonly docking: FirstLadleLfReceipt; readonly lf_binding_key: string; readonly lf_epoch: number;
  readonly native_lf_uuid: string; readonly native_clip: string; readonly design_revision: string;
  readonly vessel_uuid: string; readonly parts: readonly LfRefiningPart[];
  readonly geometry_ready: boolean; readonly docking_verified: boolean;
};
export type LfRefiningOwner = { readonly lfBindingKey: string; readonly lfEpoch: number };
export type LfRefiningAdmission = {
  readonly ready: boolean; readonly bofState: BofProcessState; readonly bofReceipt: BofProcessReceipt | null;
  readonly lfState: FirstLadleLfState; readonly lfReceipt: FirstLadleLfReceipt | null; readonly receipt: LfRefiningReceipt | null;
};
export const lfRefiningBindingKey = (receipt: LfRefiningReceipt) => JSON.stringify(receipt);
export function lfRefiningAdmissionReady({ ready, bofState, bofReceipt, lfState, lfReceipt, receipt }: LfRefiningAdmission): boolean {
  if (!firstLadleLfAdmissionReady({ ready, bofState, bofReceipt, receipt: lfReceipt }) || !lfReceipt || !receipt || !Number.isSafeInteger(bofState.epoch) || bofState.epoch < 0 || !Number.isSafeInteger(lfState.epoch) || lfState.epoch < 0 || lfState.elapsed_s !== FIRST_LADLE_LF_DURATION_S || lfState.stage !== 'received' || lfState.status !== 'finished' || lfState.bindingKey !== firstLadleLfBindingKey(lfReceipt) || receipt.lf_binding_key !== lfState.bindingKey || receipt.lf_epoch !== lfState.epoch || firstLadleLfBindingKey(receipt.docking) !== lfState.bindingKey || receipt.native_lf_uuid !== lfReceipt.native_lf_uuid || receipt.native_clip !== d.native_clip || receipt.design_revision !== d.revision || !receipt.geometry_ready || !receipt.docking_verified || !receipt.vessel_uuid) return false;
  const pins = [...lfReceipt.bowl_meshes, lfReceipt.pool];
  return receipt.parts.length === 6 && new Set(receipt.parts.map(part => part.mesh_uuid)).size === 6 && receipt.parts.every(part => part.parent_uuid === receipt.vessel_uuid && part.world_matrix.length === 16 && part.world_matrix.every(Number.isFinite) && pins.some(pin => pin.mesh_uuid === part.mesh_uuid && pin.geometry_uuid === part.geometry_uuid));
}
