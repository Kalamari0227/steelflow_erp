export const FIRST_LADLE_LF_DESIGN = {
  revision: 'same-first-ladle-lf-v1', volume_m3: 8e-6,
  source_lf_sha256: '15bd4f0754cc0c92282919a9ccfae07729147be5880afa4a0e31a6937abf4423',
  source_manifest_sha256: '0d7b7354c59ec8c32aad8d19ec1b03ba4d40a75badc0f39a53237f0ff59320d0',
  source_topology_sha256: '3528d27d9c75ff50b9968b37f141d7d88ffc5963a7b7fdedeb5c03efdc0c65f6',
  source_path: 'public/assets/steelworks/steelmaking/LF-A-lod0.glb',
  start_x: 178.3, raise_x: 228, end_x: 230.5, z: 9.6, underside_y: .48, travel_underside_y: .50,
  cradle_top_y: .80000000447035, dock_height: .10, approach_clearance: .02,
  rail_start_x: 178.43, rail_end_x: 231.05, rail_bottom_y: .20, rail_top_y: .26,
  wheel_radius: .03, contact_tolerance_m: 1e-6,
} as const;
export const FIRST_LADLE_LF_PHASES = [
  { id: 'engage', duration_s: 1.5 }, { id: 'lift', duration_s: 2 }, { id: 'travel', duration_s: 24 },
  { id: 'raise_for_dock', duration_s: 3 }, { id: 'approach', duration_s: 5 }, { id: 'seat', duration_s: 2 }, { id: 'release', duration_s: 2 },
] as const;
export class FirstLadleLfGeometryError extends Error {
  constructor(readonly detail: string) { super(`첫 래들 LF 인계 확인 실패: ${detail}`); this.name = 'FirstLadleLfGeometryError'; }
}
