import { LF_TUNDISH_DESIGN } from './lfTundishDesign';

export const CAST_MOLD_DESIGN = {
  revision: 'same-liquid-positive-floor-feed-hollow-sen-mold-v1',
  volume_m3: 8e-6, source_cast_sha256: LF_TUNDISH_DESIGN.source_cast_sha256,
  floor_y: LF_TUNDISH_DESIGN.receiver_floor_y, source_center_x: 538.65, z: 10,
  nozzle_x: 538.4500000476837, nozzle_outer_r: .05, nozzle_bore_r: .03, nozzle_bottom_y: 5.049999952316284,
  feed_edge_x: 538.4700000476837, feed_depth: .04, source_length: .1,
  feed_entry_y: LF_TUNDISH_DESIGN.receiver_floor_y + .001,
  comparison_offset_m: 1.15,
  support_y: 4.810000017285347, mold_floor_y: 4.820000017285347, mold_center_x: 538.4500000476837, mold_width: .1, mold_depth: .1,
  feed_start_s: 7, feed_duration_s: 8, entry_down_speed: .2, gravity: 9.81,
} as const;
export const CAST_MOLD_PHASES = [
  { id: 'engage', duration_s: 2 }, { id: 'sweep', duration_s: 5 },
  { id: 'feed', duration_s: 8 }, { id: 'drain', duration_s: 1 }, { id: 'settle', duration_s: 2 },
] as const;
export class CastMoldGeometryError extends Error {
  constructor(detail: string) { super(`턴디시 → 원본 몰드 인계 확인 실패: ${detail}`); this.name = 'CastMoldGeometryError'; }
}
