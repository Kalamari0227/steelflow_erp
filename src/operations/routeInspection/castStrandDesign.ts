import { CAST_MOLD_DESIGN } from './castMoldDesign';

export const CAST_STRAND_DESIGN = {
  revision: 'same-rigid-8ml-sheet-native-second-roll-local-withdrawal-v1',
  volume_m3: 8e-6,
  size_m: [.1, .0008, .1],
  initial_center_m: [538.4500000476837, 4.820400017285347, 10],
  lift_center_m: [538.4500000476837, 4.92, 10],
  contact_center_m: [538.4503889956409, 4.217212480377736, 10],
  contact_point_m: [538.4500000476837, 4.217119102186499, 10],
  contact_normal: [.972369892972, .233445478092, 9.78358682e-9],
  tip_z_rad: -1.335176760293826,
  native_roll_name: 'arc_roll_1_-1',
  native_surface_name: 'arc_roll_1_-1_surfacemesh',
  native_triangle: 76,
  native_roll_center_m: [538.2688624858856, 4.1602253913879395, 10],
  roll_angle_rad: -.04,
  post_finish_duration_s: 3,
  post_finish_speed_rad_s: -.01,
  post_finish_max_angle_rad: .030,
  nominal_roll_radius_m: .19,
  slot_x_m: .03,
  slot_z_m: .12,
  tray_stroke_m: .24,
  source_cast_sha256: CAST_MOLD_DESIGN.source_cast_sha256,
  contact_tolerance_m: 1e-7,
} as const;

export const CAST_STRAND_PHASES = [
  { id: 'solidify', duration_s: 4 }, { id: 'grip', duration_s: 2 },
  { id: 'lift', duration_s: 4 }, { id: 'tip', duration_s: 4 },
  { id: 'open-slot', duration_s: 2 }, { id: 'lower', duration_s: 8 },
  { id: 'contact', duration_s: 1 }, { id: 'withdraw', duration_s: 4 },
  { id: 'settle', duration_s: 2 },
] as const;

export class CastStrandGeometryError extends Error {
  constructor(detail: string) { super(`같은 고화 시편·첫 원본 롤 인계 확인 실패: ${detail}`); this.name = 'CastStrandGeometryError'; }
}
