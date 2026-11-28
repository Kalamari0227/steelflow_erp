// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  BF_TRANSFER_CLOSED_STOP_S, BF_TRANSFER_DURATION_S, BF_TRANSFER_END_M,
  BF_TRANSFER_PHASES, BF_TRANSFER_START_M, sampleBFTransfer,
} from './bfTransferMotion';
import { BF_TRANSFER_DESIGN, buildBFTransferMeshes } from './bfTransferDesign';

describe('conditional same-sample BF transfer', () => {
  it('starts at the measured CHARGE landing and finishes on the annular inner floor', () => {
    expect(BF_TRANSFER_START_M).toEqual([53.95, 1.5099999509563722, 10.11]);
    expect(sampleBFTransfer(0).position_m).toEqual(BF_TRANSFER_START_M);
    expect(sampleBFTransfer(BF_TRANSFER_DURATION_S).position_m).toEqual(BF_TRANSFER_END_M);
    expect(BF_TRANSFER_END_M[0]).toBeCloseTo(114.35, 10);
    expect(BF_TRANSFER_END_M[1]).toBeCloseTo(.6100000238418579, 10);
    expect(BF_TRANSFER_DESIGN.wll_kg).toBeNull();
    expect(BF_TRANSFER_DESIGN.physical_admitted).toBe(false);
  });

  it('has no sample or hardware discontinuity, including rotation, release, and return', () => {
    for (const phase of BF_TRANSFER_PHASES) {
      const before = sampleBFTransfer(Math.max(0, phase.end_s - 1e-7));
      const after = sampleBFTransfer(phase.end_s);
      expect(Math.hypot(...after.position_m.map((v, i) => v - before.position_m[i]!))).toBeLessThan(1e-5);
      for (const part of after.parts) {
        const old = before.parts.find(other => other.id === part.id)!;
        expect(old).toBeDefined();
        expect(Math.hypot(...part.position_m.map((v, i) => v - old.position_m[i]!))).toBeLessThan(1e-5);
        if (part.role !== 'reeled_taut_hoist_line') expect(part.size_m).toEqual(old.size_m);
      }
    }
  });

  it('stops at the same safe pose with a closed native gate, before insertion or release', () => {
    const held = sampleBFTransfer(BF_TRANSFER_DURATION_S, 'closed');
    expect(held.time_s).toBe(BF_TRANSFER_CLOSED_STOP_S);
    expect(held.status).toBe('gate_wait');
    expect(held.gate_clip_time_s).toBe(0);
    expect(held.position_m[0]).toBeGreaterThan(115.6);
    expect(held.position_m[1]).toBeGreaterThan(9.9);
    expect(held.support).toBe('force_closed_grip');
    expect(sampleBFTransfer(held.time_s, 'cycle').position_m).toEqual(held.position_m);
    expect(sampleBFTransfer(held.time_s + .5, 'cycle').gate_clip_time_s).toBeGreaterThan(0);
  });

  it('opens the original seal before lowering and returns above it before closing', () => {
    const insertion = BF_TRANSFER_PHASES.find(phase => phase.id === 'side_insert')!;
    const release = BF_TRANSFER_PHASES.find(phase => phase.id === 'release')!;
    for (const time of [insertion.start_s, insertion.end_s, release.start_s, release.end_s]) {
      expect(sampleBFTransfer(time).gate_clip_time_s).toBe(1.5);
    }
    expect(sampleBFTransfer(BF_TRANSFER_DURATION_S).gate_clip_time_s).toBe(3);
    const first = buildBFTransferMeshes(sampleBFTransfer(0));
    const last = buildBFTransferMeshes(sampleBFTransfer(BF_TRANSFER_DURATION_S));
    expect(last).toEqual(first);
    expect(new Set([...first.static, ...first.dynamic].map(part => part.id)).size)
      .toBe(first.static.length + first.dynamic.length);
  });

  it('rejects nonfinite clock values and clamps finite scrubbing to the cycle', () => {
    for (const value of [NaN, Infinity, -Infinity]) expect(() => sampleBFTransfer(value)).toThrow(RangeError);
    expect(sampleBFTransfer(-1).time_s).toBe(0);
    expect(sampleBFTransfer(BF_TRANSFER_DURATION_S + 1).status).toBe('finished');
  });

  it('keeps opposed jaw faces on the same rotating cube and holds every rigid part size', () => {
    const initial = new Map(sampleBFTransfer(0).parts.map(part => [part.id, part.size_m]));
    for (const phase of BF_TRANSFER_PHASES) {
      for (const fraction of [0, .25, .5, .75]) {
        const state = sampleBFTransfer(phase.start_s + fraction * phase.duration_s);
        for (const part of state.parts) if (part.role !== 'reeled_taut_hoist_line') expect(part.size_m).toEqual(initial.get(part.id));
        if (state.support !== 'force_closed_grip') continue;
        const yaw = state.rotation_xyz_rad[1];
        expect(state.quaternion_xyzw).toEqual([0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)]);
        for (const sign of [-1, 1]) {
          const jaw = state.parts.find(part => part.id === `bf-transfer:jaw:${sign}`)!;
          const dx = jaw.position_m[0] - state.position_m[0], dz = jaw.position_m[2] - state.position_m[2];
          expect(dx * Math.cos(yaw) - dz * Math.sin(yaw)).toBeCloseTo(0, 10);
          const jawCenterZ = dx * Math.sin(yaw) + dz * Math.cos(yaw);
          expect(sign * jawCenterZ - jaw.size_m[2] / 2).toBeCloseTo(.01, 10);
          expect(jaw.rotation_xyz_rad[1]).toBe(yaw);
          expect(jaw.position_m[1]).toBe(state.position_m[1]);
        }
      }
    }
  });
});
