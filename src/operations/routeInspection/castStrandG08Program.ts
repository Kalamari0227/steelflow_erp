export type CastStrandG08Triple = readonly [number, number, number];
export type CastStrandG08Identity = {
  readonly binding_key: string; readonly epoch: number;
  readonly source_sample_uuid: string; readonly source_receiver_uuid: string; readonly source_geometry_uuid: string;
};
export type CastStrandG08Program = { readonly revision: string; readonly duration_s: number; readonly stops_s: readonly number[]; readonly digest_sha256?: string; readonly physical_sha256?: string };
export type CastStrandG08Fit = { readonly points_m: readonly CastStrandG08Triple[]; readonly eye_offset_m: CastStrandG08Triple; readonly up: CastStrandG08Triple };
export type CastStrandG08Receipt = CastStrandG08Identity & { readonly program_revision: string; readonly elapsed_s: number; readonly total_elapsed_s: number;
  readonly program_sha256?: string; readonly physical_sha256?: string; readonly material_world_matrix?: readonly number[]; readonly material_uuids?: readonly string[]; readonly contact_mesh_uuids?: readonly string[] };

export type CastStrandG08StateInput = {
  readonly status: 'idle' | 'running' | 'paused' | 'verifying' | 'finished' | 'held'; readonly elapsed_s: number; readonly total_elapsed_s: number;
  readonly duration_s: number | null; readonly program: CastStrandG08Program | null; readonly receipt_verified: boolean;
};
export const CAST_STRAND_G08_PROGRAM: CastStrandG08Program = Object.freeze({
  revision: 'g08-native-grounded-reinforced-v5', duration_s: 62,
  digest_sha256: '2813738ef5f8b5580c37ea077cf12584fc9bd9292d3c72e96836ed647d726234',
  // Physical digest is intentionally absent until FINAL-v5 binds actual native and reinforced bodies.
  stops_s: Object.freeze([7, 9, 16, 18, 24, 27, 29, 32, 38, 40, 42, 44, 46, 48, 50, 52, 53, 56, 60, 62]),
});
export const CAST_STRAND_G08_FRAME = Object.freeze({
  center_m: Object.freeze([538.71300099013, 3.442143249358071, 10]) as CastStrandG08Triple,
  tangent: Object.freeze([.16486345119522827, -.9863164007862785, 0]) as CastStrandG08Triple,
  normal: Object.freeze([.9863164007862785, .16486345119522827, 0]) as CastStrandG08Triple,
  size_m: Object.freeze([.1, .0008, .1]) as CastStrandG08Triple,
});
export const CAST_STRAND_G08_PHASES = Object.freeze([
  { end_s: 7, id: 'native-y-out', label: '기존 guide로 다른 원본 롤 상승 접근' },
  { end_s: 9, id: 'native-y-hold', label: '원본 롤 실제 접촉 유지' },
  { end_s: 16, id: 'native-y-return', label: '같은 시편·guide G08 복귀' },
  { end_s: 18, id: 'g08-hold-1', label: '원래 G08 지지 확인' },
  { end_s: 24, id: 'native-xy-up', label: '기존 guide로 두 번째 경로 상승' },
  { end_s: 27, id: 'native-xy-left', label: '실제 기존 X stage로 상향 법선 원본면 접근' },
  { end_s: 29, id: 'native-xy-hold', label: '상향 법선 원본 접촉·미측정 하중 확인' },
  { end_s: 32, id: 'native-xy-right', label: '기존 X stage로 같은 경로 우측 복귀' },
  { end_s: 38, id: 'native-xy-return', label: '기존 guide로 G08 하강 복귀' },
  { end_s: 40, id: 'g08-hold-2', label: '원래 G08 지지·정체성 확인' },
  { end_s: 42, id: 'receiver-prepare-up', label: '새 받침 clearance 상승' },
  { end_s: 44, id: 'receiver-prepare-left', label: '새 받침 수평 준비' },
  { end_s: 46, id: 'receiver-prepare-down', label: '새 받침 수신 위치 하강' },
  { end_s: 48, id: 'split-seat', label: '양측 포켓 축방향 삽입' },
  { end_s: 50, id: 'axial-close', label: '양끝 실제 축 스토퍼 닫기' },
  { end_s: 52, id: 'load-share-family', label: '실제 접촉 평형 분담 가능해 확인' },
  { end_s: 53, id: 'receiver-ready-dwell', label: '새 전량 지지 가능해 1초 유지' },
  { end_s: 56, id: 'sender-backoff', label: '기존 guide 접선 방향 분리' },
  { end_s: 60, id: 'independent-travel', label: '새 받침·같은 시편 10mm 이송' },
  { end_s: 62, id: 'terminal-hold', label: '현재 단독 지지·분리 최종 확인' },
]);
function drive(time: number, start: number, end: number) {
  const u = Math.min(1, Math.max(0, (time - start) / (end - start))), inside = time > start && time < end;
  return { value: u * u * (3 - 2 * u), velocity: inside ? 6 * u * (1 - u) / (end - start) : 0, acceleration: inside ? (6 - 12 * u) / (end - start) ** 2 : 0 };
}
export function sampleCastStrandG08(time: number) {
  if (!Number.isFinite(time) || time < 0 || time > CAST_STRAND_G08_PROGRAM.duration_s) throw new RangeError('G08 program time outside domain schedule');
  const phase = CAST_STRAND_G08_PHASES.find(p => time < p.end_s) ?? CAST_STRAND_G08_PHASES[CAST_STRAND_G08_PHASES.length - 1]!;
  const out = drive(time, 0, 7), back = drive(time, 9, 16), up = drive(time, 18, 24), left = drive(time, 24, 27), right = drive(time, 29, 32), down = drive(time, 32, 38), shift = drive(time, 56, 60);
  const remoteDistance = .6640555814484238, xyX = -.2459780519426431, xyY = .6569406304149448;
  return {
    elapsed_s: time, total_elapsed_s: 59 + time, phase: phase.id, phase_label: phase.label,
    // Actual geometry is affine in one common monotone drive parameter per phase; full CCD covers every intermediate time.
    remote_x_m: xyX * (left.value - right.value), remote_y_m: remoteDistance * (out.value - back.value) + xyY * (up.value - down.value),
    park_x_m: .080 * (1 - drive(time, 42, 44).value), park_y_m: .030 * (drive(time, 40, 42).value - drive(time, 44, 46).value),
    insertion_m: .032 * (1 - drive(time, 46, 48).value), axial_gap_m: .003 * (1 - drive(time, 48, 50).value),
    new_load_fraction: Math.min(1, Math.max(0, (time - 50) / 2)), sender_backoff_m: .020 * drive(time, 53, 56).value, travel_m: .010 * shift.value,
    sample_velocity_m_s: [xyX * (left.velocity - right.velocity) + CAST_STRAND_G08_FRAME.normal[0] * .010 * shift.velocity, remoteDistance * (out.velocity - back.velocity) + xyY * (up.velocity - down.velocity) + CAST_STRAND_G08_FRAME.normal[1] * .010 * shift.velocity, 0] as CastStrandG08Triple,
    sample_acceleration_m_s2: [xyX * (left.acceleration - right.acceleration) + CAST_STRAND_G08_FRAME.normal[0] * .010 * shift.acceleration, remoteDistance * (out.acceleration - back.acceleration) + xyY * (up.acceleration - down.acceleration) + CAST_STRAND_G08_FRAME.normal[1] * .010 * shift.acceleration, 0] as CastStrandG08Triple,
  };
}

export function sameCastStrandG08Program(program: CastStrandG08Program | null): boolean {
  const p = CAST_STRAND_G08_PROGRAM;
  return Boolean(program && program.revision === p.revision && program.digest_sha256 === p.digest_sha256 && program.physical_sha256 === p.physical_sha256 && program.duration_s === p.duration_s && program.stops_s.length === p.stops_s.length && program.stops_s.every((t, i) => t === p.stops_s[i]));
}
