export const BOF_PROCESS_DESIGN = {
  revision: 'upright-bottom-discharge-v2-tail-clearance', volume_m3: 8e-6,
  source_bof_sha256: '6204f021e89b8d7c7d45f33a439d49f5d2dbbeb5a907d31feea1ac5e4b57ad08',
  source_topology_sha256: '3528d27d9c75ff50b9968b37f141d7d88ffc5963a7b7fdedeb5c03efdc0c65f6',
  x: 178.3, z: 9.6, floor_y: 1.149999976158142, outer_y: .8999999761581421,
  bore_width: .008, gate_length: .104, gate_width: .014, gate_thickness: .003, gate_stroke: .030,
  slot: { x_min: -.053, x_max: .129, z_half: .008, depth: .004 }, actuator_center_x: .106,
  receiver_floor_y: .5, receiver_rim_y: .58, receiver_inner_width: .08,
} as const;
export class BofProcessGeometryError extends Error {
  constructor(readonly detail: string) { super(`BOF 후속 기하 확인 실패: ${detail}`); this.name = 'BofProcessGeometryError'; }
}
