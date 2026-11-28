import type { TransferMotion } from './chargeTransferMotion';

export type OrePoint = readonly [number, number, number];
export type OreQuaternion = readonly [number, number, number, number];
export type OreLoaderPart = {
  readonly id: string; readonly shape: 'box' | 'indexed_mesh'; readonly position_m: OrePoint; readonly size_m: OrePoint;
  readonly quaternion_xyzw: OreQuaternion; readonly color: string; readonly origin: 'registered_original' | 'project_design' | 'project_prepared_source_material';
  readonly visibility: 'always' | 'original' | 'design';
  readonly role: string; readonly vertices_m?: readonly OrePoint[]; readonly triangles?: readonly (readonly [number, number, number])[];
};
export type OreLoaderPose = { readonly position_m: OrePoint; readonly size_m: OrePoint; readonly quaternion_xyzw: OreQuaternion };
export type OreLoaderVisual = {
  readonly sha256: string; readonly parts: readonly OreLoaderPart[]; readonly motion: TransferMotion;
  readonly pickup_m: OrePoint; readonly handoff_m: OrePoint; readonly belt_end_m: OrePoint; readonly handoff_time_s: number;
  readonly at: (timeS: number) => { readonly position_m: OrePoint; readonly quaternion_xyzw: OreQuaternion; readonly parts: Readonly<Record<string, OreLoaderPose>> };
};
export type OreLoaderView = 'mechanism' | 'stockpile' | 'pickup' | 'handoff' | 'sample';
export type OreLoaderSceneInput = { readonly model: OreLoaderVisual; readonly mode: 'original' | 'design'; readonly focus: OreLoaderView };
export type OreLoaderRecord = {
  readonly model: OreLoaderVisual; readonly sourceContact: string; readonly sourceRegistration: string;
  readonly occurrences: readonly { readonly id: string; readonly product_id: string; readonly branch_id: string; readonly source_connection_id: string }[];
  readonly sources: readonly { readonly path: string; readonly sha256: string }[];
  readonly externalSources: readonly { readonly source_path: string; readonly resolved_path: string; readonly sha256: string }[];
  readonly ratings: readonly { readonly owner: string; readonly role: string; readonly value: string; readonly reference: string }[];
  readonly pending: readonly string[];
};
