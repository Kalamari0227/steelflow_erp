import type { PostBFReplay } from './postBFRecordReplay';

export type PostBFAsset = {
  readonly owner_id: 'BF-A' | 'BOF-A'; readonly asset_id: string; readonly path: string; readonly sha256: string;
  readonly position_m: readonly [number, number, number]; readonly yaw_rad: number; readonly scale: readonly [1, 1, 1];
  readonly contacts: readonly { readonly id: string; readonly node_id: string; readonly forms: readonly string[]; readonly offset_m: readonly [number, number, number]; readonly rotation_xyzw: readonly [number, number, number, number] }[];
};
export type PostBFCustodyPhase = {
  readonly status: 'WAITING' | 'LOADING' | 'IN_TRANSIT' | 'UNLOADING' | 'ARRIVED';
  readonly location_id: string; readonly custodian_id: string; readonly duration_ms: number | null;
  readonly event_type: 'TRANSFER_LOADING' | 'TRANSFER_DEPARTED' | 'TRANSFER_UNLOADING' | 'TRANSFER_ARRIVED' | null;
};
export type PostBFRecord = {
  readonly product_id: string; readonly route_id: string; readonly branch_id: string;
  readonly conversion: { readonly equipment_id: 'BF-A'; readonly input_form: 'ORE'; readonly output_form: 'HOT_METAL'; readonly source_step_id: string; readonly erp_duration_ms: number; readonly erp_duration_s: number; readonly simulation_duration_ticks: null; readonly sample_mass_kg: null; readonly sample_geometry_conversion_proven: false };
  readonly discharge: { readonly clip_name: string; readonly node_id: 'tap_control'; readonly range_rad: readonly [0, 1.1]; readonly clock: 'server_sim'; readonly phase: 'work'; readonly source_owns_material: false };
  readonly bf: PostBFAsset; readonly bof: PostBFAsset;
  readonly replay: PostBFReplay;
  readonly handoff: {
    readonly transition_id: string; readonly source_ids: readonly string[];
    readonly from_equipment_id: 'BF-A'; readonly to_equipment_id: 'BOF-A'; readonly material_form: 'HOT_METAL';
    readonly mode: 'hot_metal'; readonly profile_id: 'torpedo'; readonly logical_admission: 'source_declared'; readonly physical_admission: 'PENDING'; readonly path_admitted: false;
    readonly source_path_id: string; readonly source_mode: 'hot_metal_car'; readonly source_network: 'rail';
    readonly vehicle_id: string; readonly pickup_crane_id: string; readonly drop_crane_id: string;
    readonly missing_port_gaps: readonly { readonly code: string; readonly reference: string; readonly detail: string }[];
    readonly pending_checks: readonly string[];
    readonly physical_travel_m: 0;
  };
  readonly custody: {
    readonly authority: 'source_demonstration'; readonly live_execution: false;
    readonly material_version_id: null; readonly transfer_id: null;
    readonly phases: readonly PostBFCustodyPhase[];
    readonly capacity_kg: number; readonly travel_duration_ms: number;
    readonly schematic_path_length: number; readonly physical_path_admitted: false;
  };
  readonly sources: readonly { readonly path: string; readonly sha256: string }[];
};

