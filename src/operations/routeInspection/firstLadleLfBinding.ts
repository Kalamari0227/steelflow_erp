import type { BofProcessReceipt } from './bofProcessBinding';
import { bofProcessBindingKey } from './bofProcessBinding';
import type { BofProcessState } from './bofProcessState';
import { sampleBofProcess, sampleBofProcessGate } from './bofProcessState';
import { FIRST_LADLE_LF_DESIGN as d } from './firstLadleLfDesign';

export type FirstLadleLfMeshPin = {
  readonly name: string; readonly mesh_uuid: string; readonly geometry_uuid: string; readonly parent_uuid: string;
  readonly start_world_matrix: readonly number[];
};
export type FirstLadleLfContact = {
  readonly name: string; readonly source_mesh_uuid: string; readonly source_geometry_uuid: string; readonly residual_m: number;
  readonly samples: readonly { readonly point_m: readonly number[]; readonly normal: readonly number[]; readonly triangle: number }[];
};
export type FirstLadleLfReceipt = {
  readonly upstream: BofProcessReceipt; readonly bof_epoch: number; readonly process_binding_key: string;
  readonly bowl_meshes: readonly FirstLadleLfMeshPin[]; readonly pool: FirstLadleLfMeshPin;
  readonly native_lf_uuid: string; readonly native_lf_sha256: string; readonly design_revision: string;
  readonly dock_contacts: readonly FirstLadleLfContact[]; readonly geometry_ready: boolean;
};
export type FirstLadleLfOwner = { readonly processBindingKey: string; readonly bofEpoch: number };
export type FirstLadleLfAdmission = { readonly ready: boolean; readonly bofState: BofProcessState; readonly bofReceipt: BofProcessReceipt | null; readonly receipt: FirstLadleLfReceipt | null };
export const firstLadleLfBindingKey = (receipt: FirstLadleLfReceipt) => JSON.stringify(receipt);
const finitePoint = (point: readonly number[]) => Array.isArray(point) && point.length === 3 && point.every(Number.isFinite);
export function firstLadleLfAdmissionReady({ ready, bofState, bofReceipt, receipt }: FirstLadleLfAdmission): boolean {
  if (!ready || !bofReceipt || !receipt || !receipt.geometry_ready || receipt.bof_epoch !== bofState.epoch || receipt.process_binding_key !== bofState.bindingKey || receipt.process_binding_key !== bofProcessBindingKey(bofReceipt) || bofProcessBindingKey(receipt.upstream) !== bofProcessBindingKey(bofReceipt) || receipt.native_lf_sha256 !== d.source_lf_sha256 || receipt.design_revision !== d.revision || receipt.bowl_meshes.length !== 5 || !receipt.native_lf_uuid) return false;
  const q = sampleBofProcess(bofState), gate = sampleBofProcessGate(bofState), pins = [...receipt.bowl_meshes, receipt.pool];
  return bofState.stage === 'received' && bofState.status === 'finished' && q.form === 'LIQUID_STEEL' && q.quantities.bof === 0 && q.quantities.transit === 0 && q.quantities.ladle === 1 && !gate.requested_open && !gate.actual_open && !gate.closing_clearance &&
    new Set(pins.map(pin => pin.mesh_uuid)).size === 6 && pins.every(pin => [pin.mesh_uuid, pin.geometry_uuid, pin.parent_uuid].every(Boolean) && pin.start_world_matrix.length === 16 && pin.start_world_matrix.every(Number.isFinite)) &&
    receipt.dock_contacts.length === 4 && receipt.dock_contacts.every(contact => contact.source_mesh_uuid && contact.source_geometry_uuid && contact.samples.length === 9 && Number.isFinite(contact.residual_m) && contact.residual_m >= 0 && contact.residual_m <= d.contact_tolerance_m && contact.samples.every(sample => Number.isInteger(sample.triangle) && sample.triangle >= 0 && finitePoint(sample.point_m) && finitePoint(sample.normal) && (sample.normal[1] ?? 0) >= .999 && Math.abs(Math.hypot(...sample.normal) - 1) <= 1e-6));
}
