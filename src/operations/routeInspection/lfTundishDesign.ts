export const LF_TUNDISH_DESIGN = {
  revision: 'same-refined-ladle-original-tundish-v1', volume_m3: 8e-6,
  start: [230.5, .90000000447035, 9.6], extract_x: 228,
  corridor_z: 9.6, travel_y: 6.9, pour_center_x: 538.55, pour_z: 10,
  receiver_floor_y: 5.980000019, receiver_center: [538.65, 5.980000019, 10],
  receiver_width: .10, receiver_depth: .10, rim_y: 6.65,
  inner_half_width: .04, inner_height: .08, inner_depth: .08,
  pivot_above_bottom: 0, gravity: 9.81, lip_transit_s: .05,
  source_cast_sha256: '9d98c3c10bd473cdb29e7ba6297a64a066bd6ff7d6bdd049342d04e5f183f32f',
  first_spill_angle_rad: Math.atan(32),
} as const;
export const LF_TUNDISH_PHASES = [
  { id: 'engage', duration_s: 2 }, { id: 'extract', duration_s: 3 },
  { id: 'bypass', duration_s: 3 }, { id: 'raise', duration_s: 5 },
  { id: 'travel', duration_s: 24 }, { id: 'dock', duration_s: 4 },
  { id: 'tilt', duration_s: 3 }, { id: 'pour', duration_s: 8 },
  { id: 'drain', duration_s: 1 }, { id: 'return-upright', duration_s: 3 },
] as const;
export class LfTundishGeometryError extends Error {
  constructor(detail: string) { super(`LF → 턴디시 인계 확인 실패: ${detail}`); this.name = 'LfTundishGeometryError'; }
}
