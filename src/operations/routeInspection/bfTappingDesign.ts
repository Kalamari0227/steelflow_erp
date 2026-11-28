import { Vector3 } from 'three';
import { BF_TRANSFER_END_M } from './bfTransferMotion';

export type BFTappingPoint = readonly [number, number, number];
export const BF_TAPPING_TRACER_VOLUME_M3 = .02 ** 3;
export const BF_TAPPING_RUNNER_TRAVEL_S = 6;
export const BF_TAPPING_FALL_TRAVEL_S = .2;
export const BF_TAPPING_DESIGN = {
  origin: BF_TRANSFER_END_M,
  floor: BF_TRANSFER_END_M[1] - .01,
  cutter: { min: [114.31, .535, 10.04], max: [116.45, .70, 10.18] },
  path: [[114.39, BF_TRANSFER_END_M[1] - .01, 10.11], [116.42, .57, 10.11], [118, .52, 10.11]],
  channel: { width: .08, wall: .03, floorThickness: .02, wallHeight: .08 },
  valve: { x: 114.38, floor: BF_TRANSFER_END_M[1] - .01, stroke: .12, thickness: .02, height: .09 },
  receiver: { centerX: 118.25, centerZ: 10.11, innerFloor: .34, rim: .48, outerBottom: .32 },
  rail: { bottom: .18, top: .20, z: [9.97, 10.25], xMin: 117.5, xMax: 119 },
  wheel: { radius: .035, centerY: .235, xs: [117.92, 118.58] },
  source: { path: 'public/assets/steelworks/steelmaking/BF-A-lod0.glb', sha256: 'ac75de1bc3e14a91620f3fb5cc7c9f0149dd5e27845d7c21b47e59d7569a29a9' },
  labels: {
    original: 'BF-A 원본 기초 · 원본 외형 유지 / 하부 유로 신규 절삭',
    design: '신규 설계 · 20 mm 시료 출선 / 개방형 토페도 수신 대차',
    material: '동일 시료 확대 관찰 · 물리 축척 1:1 · 추적 부피 8 mL',
    capacity: '시료 수신 설계 · 질량·하중 정격 미확정',
    section: '노체 관찰단면 · 출선구는 실제 절삭',
  },
} as const;

export type BFTappingQuantities = {
  readonly solid: number;
  readonly molten: number;
  readonly runner: number;
  readonly falling: number;
  readonly received: number;
};
export type BFTappingPose = {
  readonly conversion: number;
  readonly released: number;
  readonly received: number;
  readonly valve: number;
  readonly quantities: BFTappingQuantities;
  readonly time_s: number;
  readonly outflowAt: (secondsAgo: number) => number;
  readonly cumulativeAt: (secondsAgo: number) => number;
  readonly emissionIntervals: readonly { readonly start_s: number; readonly end_s: number | null }[];
};
export type BFTappingView = 'overview' | 'section' | 'material';

export function bfTappingPathPoint(fraction: number): Vector3 {
  const points = BF_TAPPING_DESIGN.path.map(point => new Vector3(...point));
  const lengths = points.slice(1).map((point, index) => point.distanceTo(points[index] ?? point));
  const distance = Math.max(0, Math.min(1, fraction)) * lengths.reduce((sum, length) => sum + length, 0);
  let consumed = 0;
  for (let index = 0; index < lengths.length; index++) {
    const length = lengths[index], start = points[index], end = points[index + 1];
    if (length === undefined || !start || !end) continue;
    if (distance <= consumed + length) return start.clone().lerp(end, (distance - consumed) / length);
    consumed += length;
  }
  return new Vector3(118, .52, 10.11);
}

export class BFTappingGeometryError extends Error {
  constructor(readonly detail: string) { super(`BF tapping geometry: ${detail}`); this.name = 'BFTappingGeometryError'; }
}
