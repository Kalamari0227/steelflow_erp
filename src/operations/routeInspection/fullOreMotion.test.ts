// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readOreLoaderArtifact, ORE_BASELINES, ORE_LOADER_SHA256 } from './oreLoaderSource';
import { sampleTransfer, transferDuration } from './chargeTransferMotion';
import { compileFullOreMotion, sampleFullOreMotion, validateFullOreMotion } from './fullOreMotion';

const loader = readFileSync('shared/miniature-ore-loader.json', 'utf8');
const topology = readFileSync('shared/miniature-route-topology.json', 'utf8');
const bypass = readFileSync('shared/miniature-charge-bypass.json', 'utf8');
const artifact = await readOreLoaderArtifact(async () => loader, async () => topology, async () => bypass);

describe('pinned full ORE 20mm motion composition', () => {
  it('compiles exactly seven continuous sections without changing the three source pins or admission', async () => {
    const plan = await compileFullOreMotion(artifact);
    expect(plan.sourcePins).toEqual({ loader: ORE_LOADER_SHA256, ...ORE_BASELINES });
    expect(plan.sections.map(section => section.id)).toEqual(['source', 'deck0', 'corner0', 'deck1', 'corner1', 'deck2', 'terminal']);
    expect(plan.motion.sample_size_m).toEqual([.02, .02, .02]);
    expect(plan.motion.id).toBe('ore-loader:sample:20mm');
    expect(plan.qualification).toEqual({ path_admitted: false, physical_admitted: false, world_publications: 0, material_admission: 'PENDING', structural_admission: 'PENDING', wll_kg: null, throughput_kg_s: null });
    expect(plan.topology.status).toBe('draft_unadmitted');
    expect(plan.design.baseline.status).toBe('REJECTED');
    expect(plan.packet.source.qualification).toBe('PROJECT_REGISTRATION_NOT_NATIVE_CUSTODY');
    expect(plan.packet.ratings.planned_mass_basis).toBe('tracked_metal_not_ore_gross_or_loader_rating');
    expect(() => validateFullOreMotion(plan)).not.toThrow();
    expect(transferDuration(plan.motion)).toBeCloseTo(461.9303145592174, 8);
    expect(plan.motion.closed_stop_s).toBeCloseTo(460.0109637554692, 8);
  });

  it('uses only the remaining first deck and both true elevated finite decks at source speed5', async () => {
    const plan = await compileFullOreMotion(artifact);
    const decks = plan.sections.filter(section => section.deck_id);
    const endpoints = [
      [[76.5, 12.01, -520], [-198.48, 12.01, -520]],
      [[-200, 14.01, -518.48], [-199.99999999999997, 14.01, -101.52]],
      [[-198.48, 12.01, -100], [53.98, 12.01, -100]],
    ];
    expect(decks).toHaveLength(3);
    for (const [index, section] of decks.entries()) {
      expect(section.motion.frames.map(frame => frame.sample_m)).toEqual(endpoints[index]);
      expect((section.end_s - section.start_s) * 5).toBeCloseTo([274.98, 416.96, 252.46][index] ?? NaN, 8);
      expect(section.edge_id).toContain('physical-deck:edge');
      for (let step = 0; step <= 100; step++) {
        const sample = sampleFullOreMotion(plan, section.start_s + (section.end_s - section.start_s) * step / 100);
        expect(sample.position_m[1]).toBe([12.01, 14.01, 12.01][index]);
        expect(sample.sample_id).toBe(plan.sample_id);
      }
    }
    for (let index = 1; index < plan.sections.length; index++) {
      const before = plan.sections[index - 1], after = plan.sections[index];
      if (!before || !after) throw new Error('section');
      expect(after.start_s).toBe(before.end_s);
      const left = before.motion.frames.at(-1)?.sample_m;
      const right = after.motion.frames[0]?.sample_m;
      expect(left?.every((value, axis) => Math.abs(value - (right?.[axis] ?? Infinity)) < 1e-12)).toBe(true);
    }
    expect(sampleFullOreMotion(plan, 0).position_m).toEqual([80.5, 3.99, -402]);
    expect(() => sampleFullOreMotion(plan, Infinity)).toThrow(RangeError);
  });

  it('retains every native phase, stationary-sample mechanism motion, cable dimensions and gravity', async () => {
    const plan = await compileFullOreMotion(artifact);
    const allIds = Object.keys(plan.motion.frames[0]?.parts ?? {}).sort();
    expect(allIds).toHaveLength(88);
    expect(plan.motion.frames).toHaveLength(28);
    for (const section of plan.sections.filter(row => !row.deck_id)) {
      const phases = section.id === 'source' ? plan.packet.phases : plan.design.mechanisms.find(row => row.id === section.id)?.phases;
      if (!phases) throw new Error('authored phases');
      expect(section.motion.frames).toHaveLength(phases.length + 1);
      for (const phase of phases) {
        const [a, b] = phase.frames;
        for (const fraction of [0, .17, .5, .83, 1]) {
          const sample = sampleFullOreMotion(plan, section.start_s + a.at_s + (b.at_s - a.at_s) * fraction);
          const sampleFraction = phase.interpolation === 'gravity' ? fraction * fraction : fraction;
          for (const axis of [0, 1, 2] as const) {
            expect(sample.position_m[axis]).toBeCloseTo(a.sample_position_m[axis] + (b.sample_position_m[axis] - a.sample_position_m[axis]) * sampleFraction, 9);
          }
          for (const start of a.parts) {
            const end = b.parts.find(row => row.id === start.id), observed = sample.parts[start.id];
            if (!end || !observed) throw new Error(start.id);
            for (const axis of [0, 1, 2] as const) {
              expect(observed.position_m[axis]).toBeCloseTo(start.position_m[axis] + (end.position_m[axis] - start.position_m[axis]) * fraction, 9);
              expect(observed.size_m?.[axis]).toBeCloseTo(start.size_m[axis] + (end.size_m[axis] - start.size_m[axis]) * fraction, 9);
            }
            expect(observed.yaw_rad).toBeCloseTo(start.yaw_rad + (end.yaw_rad - start.yaw_rad) * fraction, 9);
          }
        }
      }
    }
    for (const section of plan.sections) {
      for (let index = 0; index < section.motion.frames.length - 1; index++) {
        const a = section.motion.frames[index], b = section.motion.frames[index + 1];
        if (!a || !b) throw new Error('native frame');
        const globalFrame = plan.motion.frames.find(frame => Math.abs(frame.time_s - section.start_s - a.time_s) < 1e-10);
        expect(globalFrame?.interpolation).toBe(a.interpolation);
        for (const fraction of [0, .17, .5, .83, 1]) {
          const localTime = a.time_s + (b.time_s - a.time_s) * fraction;
          const native = sampleTransfer(section.motion, localTime);
          const composed = sampleFullOreMotion(plan, section.start_s + localTime);
          expect(composed.position_m.every((value, axis) => Math.abs(value - (native.position_m[axis] ?? Infinity)) < 1e-9)).toBe(true);
          expect(Object.keys(composed.parts).sort()).toEqual(allIds);
          for (const [id, pose] of Object.entries(native.parts)) {
            expect(composed.parts[id]?.position_m.every((value, axis) => Math.abs(value - (pose.position_m[axis] ?? Infinity)) < 1e-9)).toBe(true);
            expect(composed.parts[id]?.size_m?.every((value, axis) => Math.abs(value - (pose.size_m?.[axis] ?? Infinity)) < 1e-9)).toBe(true);
            expect(composed.parts[id]?.yaw_rad).toBeCloseTo(pose.yaw_rad, 10);
          }
        }
      }
    }
    const terminal = plan.sections.at(-1);
    const split = terminal?.motion.frames.find(frame => frame.interpolation === 'gravity');
    if (!terminal || !split || plan.motion.closed_stop_s === null) throw new Error('terminal release');
    const held = sampleFullOreMotion(plan, plan.motion.closed_stop_s);
    const released = sampleFullOreMotion(plan, terminal.start_s + split.time_s);
    expect(held.position_m).toEqual(released.position_m);
    expect(held.parts).not.toEqual(released.parts);
    const landing = sampleFullOreMotion(plan, transferDuration(plan.motion));
    expect(landing.position_m).toEqual([53.95, 1.5099999509563722, 10.11]);
    expect(landing.sample_id).toBe(held.sample_id);
  });

  it('parks every earlier assembly at its own final pose and future ones at initial poses throughout bridges', async () => {
    const plan = await compileFullOreMotion(artifact);
    for (const section of plan.sections.filter(row => row.deck_id)) {
      for (const fraction of [0, .25, .75, 1]) {
        const pose = sampleFullOreMotion(plan, section.start_s + (section.end_s - section.start_s) * fraction);
        for (const assembly of plan.sections.filter(row => !row.deck_id)) {
          const parked = assembly.motion.frames[assembly.start_s < section.start_s ? assembly.motion.frames.length - 1 : 0];
          if (!parked) throw new Error('parked pose');
          for (const [id, part] of Object.entries(parked.parts)) expect(pose.parts[id]).toEqual(part);
        }
      }
    }
  });

  it.each(['loader', 'bypass', 'topology'] as const)('rejects altered %s bytes and forged authentication', async source => {
    await expect(readOreLoaderArtifact(async () => loader + (source === 'loader' ? '\n' : ''), async () => topology + (source === 'topology' ? '\n' : ''), async () => bypass + (source === 'bypass' ? '\n' : ''))).rejects.toMatchObject({ code: 'stale' });
    await expect(compileFullOreMotion(Object.freeze({ ...artifact }))).rejects.toMatchObject({ code: 'stale' });
  });

  it.each(['deck', 'extent', 'lift', 'size', 'phase', 'pose', 'part-size', 'yaw', 'gravity', 'proof', 'role', 'clock', 'source'] as const)('rejects substantive composed %s corruption', async kind => {
    const bad = structuredClone(await compileFullOreMotion(artifact));
    const deck = bad.sections[3], corner = bad.sections[2], frame = bad.motion.frames[3];
    if (!deck || !corner || !frame) throw new Error('fixture');
    if (kind === 'deck') deck.motion.frames[1]!.sample_m[2] += 2;
    if (kind === 'extent') {
      const raw = bad.topology.raw_corridor;
      if (typeof raw !== 'object' || raw === null || !('runs' in raw) || !Array.isArray(raw.runs)) throw new Error('runs');
      raw.runs[1].deck_length_m -= 2;
    }
    if (kind === 'lift') corner.motion.frames[3]!.sample_m[1] -= 2;
    if (kind === 'size') bad.motion.sample_size_m[1] = .01;
    if (kind === 'phase') bad.motion.frames.splice(3, 1);
    if (kind === 'pose') { const id = Object.keys(frame.parts)[0]; if (!id) throw new Error('part'); frame.parts[id]!.position_m[0] += .1; }
    if (kind === 'part-size') { const id = Object.keys(frame.parts)[0]; if (!id) throw new Error('part'); frame.parts[id]!.size_m![1] += .1; }
    if (kind === 'yaw') { const id = Object.keys(frame.parts)[0]; if (!id) throw new Error('part'); frame.parts[id]!.yaw_rad += .1; }
    if (kind === 'gravity') {
      const gravity = bad.motion.frames.find(row => row.interpolation === 'gravity');
      if (!gravity) throw new Error('gravity');
      gravity.interpolation = 'linear';
    }
    if (kind === 'proof') Reflect.set(bad.packet.proof, 'support_failures', 1);
    if (kind === 'role') Reflect.set(bad.packet.source, 'qualification', 'NATIVE_CUSTODY');
    if (kind === 'clock') frame.time_s = 0;
    if (kind === 'source') bad.sourcePins.topology = '0'.repeat(64);
    expect(() => validateFullOreMotion(bad)).toThrow();
  });
});
