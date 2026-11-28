export const LF_REFINING_DESIGN = {
  revision: 'same-first-ladle-lf-refining-v1',
  volume_m3: 8e-6,
  native_clip: 'LF-A.electrode_lift',
  native_track: 'electrode_lift.position',
  native_duration_s: 3,
  native_stroke_m: 2.2,
  next_equipment_id: 'CAST-SLAB',
} as const;

export const LF_REFINING_PHASES = [
  { id: 'native-raise', duration_s: 1.5 },
  { id: 'local-refine', duration_s: 6 },
  { id: 'native-return', duration_s: 1.5 },
  { id: 'settle', duration_s: 2 },
] as const;

export class LfRefiningGeometryError extends Error {
  constructor(readonly detail: string) { super(`LF 현장 정련 확인 실패: ${detail}`); this.name = 'LfRefiningGeometryError'; }
}
