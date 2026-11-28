// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Box3, Vector3 } from 'three';
import { readOreLoaderArtifact } from './oreLoaderSource';
import { parseOreLoaderPacket } from './oreLoaderPacket';
import { oreLoaderRecord } from './oreLoaderRecord';
import { oreLoaderMotion } from './oreLoaderMotion';
import { createOreLoaderScene } from './oreLoaderScene';
import { advanceTransfer, initialTransferState, pauseTransfer, resetTransfer, startTransfer } from './chargeTransferMotion';

const text = readFileSync(process.env.T7_ORE_LOADER_SOURCE ?? 'shared/miniature-ore-loader.json', 'utf8');
const baseline = readFileSync('shared/miniature-route-topology.json', 'utf8'), bypass = readFileSync('shared/miniature-charge-bypass.json', 'utf8');
const artifact = await readOreLoaderArtifact(async () => text, async () => baseline, async () => bypass);
const packet = parseOreLoaderPacket(artifact), record = oreLoaderRecord(artifact);
const distance = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((v, i) => v - (b[i] ?? Infinity)));

describe('real delivered source stockpile-to-first-belt preview', () => {
  it('keeps actual original meshes, typed planning roles and thirteen/twenty-six source bindings separate from new operation', () => {
    expect(record.occurrences).toHaveLength(26);
    expect(new Set(record.occurrences.map(row => row.source_connection_id)).size).toBe(13);
    expect(packet).toMatchObject({ path_admitted: false, physical_admitted: false, world_publications: 0, wll_kg: null, throughput_kg_s: null, sample: { mass_kg: null } });
    const scene = createOreLoaderScene({ model: record.model, mode: 'original', focus: 'stockpile' });
    const piles = scene.sourceMeshes().filter(row => packet.source.piles.some(pile => pile.id === row.id));
    expect(piles.map(row => row.id).sort()).toEqual(packet.source.piles.map(row => row.id).sort());
    for (const pile of piles) {
      expect(pile.triangle_count).toBe(24);
      const source = packet.source.piles.find(row => row.id === pile.id);
      if (!source) throw new Error(pile.id);
      expect(distance(pile.bounds_m.min, source.bounds_m.min)).toBeLessThan(.00005);
      expect(distance(pile.bounds_m.max, source.bounds_m.max)).toBeLessThan(.00005);
    }
    for (const part of packet.source.fixed_boxes) {
      const mesh = scene.group.getObjectByName(part.id);
      if (!mesh) throw new Error(part.id);
      expect(mesh.visible).toBe(true);
      expect(mesh.position.toArray()).toEqual(part.position_m);
      expect(distance(new Box3().setFromObject(mesh).getSize(new Vector3()).toArray(), part.size_m)).toBeLessThan(.000001);
    }
    for (const part of packet.geometry) expect(scene.group.getObjectByName(part.id)?.visible).toBe(false);
    for (const part of packet.source.prepared_meshes) expect(scene.group.getObjectByName(part.id)?.visible).toBe(false);
    expect(scene.group.getObjectByName('qualifiedOreLoaderSamplePath')?.visible).toBe(false);
    scene.dispose();
  });
  it('renders one unchanged20mm mesh and every actual moving member through source pickup, gravity and4m of belt support', () => {
    const scene = createOreLoaderScene({ model: record.model, mode: 'design', focus: 'sample' });
    expect(scene.group.getObjectByName(packet.source.selected_pile_id)?.visible).toBe(false);
    const active = scene.sourceMeshes().filter(row => row.visible && (row.role === 'stockpile' || row.role === 'prepared_stockpile')).map(row => row.id).sort();
    expect(active).toEqual([...packet.source.active_material_mesh_ids].sort());
    for (const part of packet.source.prepared_meshes) expect(scene.group.getObjectByName(part.id)?.visible).toBe(true);
    const identities = new Set<string>();
    for (const phase of packet.phases) for (const fraction of [0, .5, 1]) {
      const [a, b] = phase.frames, time = a.at_s + fraction * phase.duration_s;
      const t = phase.interpolation === 'gravity' ? fraction * fraction : fraction;
      const expected = a.sample_position_m.map((v, i) => v + ((b.sample_position_m[i] ?? 0) - v) * t);
      const sample = record.model.at(time);
      const actual = scene.sample({ selectionKey: 'real-source', planId: record.model.motion.id, state: { time_s: time, gate: 'closed', status: 'paused' }, sample: { position_m: sample.position_m, parts: {}, phase: phase.id } });
      if (!actual) throw new Error('actual ore mesh not visible');
      identities.add(actual.mesh_uuid);
      expect(distance(actual.position_m, expected)).toBeLessThan(.000001);
      if (Math.abs((expected[2] ?? Infinity) - packet.receiver.handoff_m[2]) < .000001) expect(scene.handoffBounds.containsPoint(new Vector3(...actual.position_m))).toBe(true);
      expect(actual.size_m).toEqual([.02, .02, .02]);
      expect(actual.quaternion_xyzw).toEqual([0, 0, 0, 1]);
      const sampleMesh = scene.group.getObjectByName('oreLoaderSame20mmSample');
      if (!sampleMesh) throw new Error('physical sample mesh');
      expect(distance(new Box3().setFromObject(sampleMesh).getSize(new Vector3()).toArray(), [.02, .02, .02])).toBeLessThan(.000001);
      if (phase.stage === 'acquire' || phase.stage === 'hoist' || phase.stage === 'travel' || phase.stage === 'lower') expect(scene.pickupBounds().containsPoint(new Vector3(...actual.position_m))).toBe(true);
      expect(actual.moving_parts).toHaveLength(a.parts.length);
      for (const mesh of actual.moving_parts) {
        const start = a.parts.find(row => row.id === mesh.id), end = b.parts.find(row => row.id === mesh.id);
        if (!start || !end) throw new Error(mesh.id);
        const position = start.position_m.map((v, i) => v + ((end.position_m[i] ?? 0) - v) * fraction);
        const size = start.size_m.map((v, i) => v + ((end.size_m[i] ?? 0) - v) * fraction);
        expect(distance(mesh.position_m, position)).toBeLessThan(.000001);
        expect(distance(mesh.size_m, size)).toBeLessThan(.000001);
        const object = scene.group.getObjectByName(mesh.id);
        if (!object) throw new Error(mesh.id);
        expect(distance(new Box3().setFromObject(object).getSize(new Vector3()).toArray(), size)).toBeLessThan(.000001);
      }
      if (phase.stage === 'belt_travel') expect(actual.belt_distance_m).toBeCloseTo(packet.receiver.downstream_distance_m * fraction, 8);
    }
    expect(identities.size).toBe(1);
    scene.dispose();
  });
  it('pauses real source motion without consuming time and restarts the same scene actor only on explicit reset', () => {
    const plan = record.model.motion;
    const moving = advanceTransfer(plan, startTransfer(plan, initialTransferState()), 2);
    const paused = pauseTransfer(moving);
    expect(advanceTransfer(plan, paused, 1000)).toBe(paused);
    expect(advanceTransfer(plan, startTransfer(plan, paused), .25).time_s).toBe(2.25);
    const reset = resetTransfer(paused);
    expect(reset.time_s).toBe(0);
    expect(reset.status).toBe('ready');
    expect(record.model.at(reset.time_s).position_m).toEqual(packet.phases[0]?.frames[0].sample_position_m);
  });
  it('refuses the independently observed preloaded-fork scope bug instead of accepting ownership-only acquisition', () => {
    const bad = structuredClone(packet), acquire = bad.phases.find(phase => phase.stage === 'acquire');
    if (!acquire) throw new Error('acquire');
    for (const part of bad.geometry.filter(part => part.role === 'fork_tine')) {
      const end = acquire.frames[1].parts.find(row => row.id === part.id), start = acquire.frames[0].parts.find(row => row.id === part.id);
      if (!end || !start) throw new Error(part.id);
      part.position_m = [...end.position_m]; start.position_m = [...end.position_m];
    }
    expect(() => oreLoaderMotion(bad)).toThrow('실제 포크 접근·지지 전환 없음');
  });
  it('requires real source hashing and refuses forged receipts and changed canonical inputs', async () => {
    expect(() => parseOreLoaderPacket(Object.freeze({ ...artifact }))).toThrow('원본 검증 불일치');
    await expect(readOreLoaderArtifact(undefined, async () => baseline, async () => bypass)).rejects.toMatchObject({ code: 'missing' });
    await expect(readOreLoaderArtifact(async () => text, async () => baseline + '\n', async () => bypass)).rejects.toMatchObject({ code: 'stale' });
    await expect(readOreLoaderArtifact(async () => text, async () => baseline, async () => bypass + '\n')).rejects.toMatchObject({ code: 'stale' });
  });
  it.each(['material', 'mesh', 'phase', 'proof'])('refuses altered real %s descriptor bytes through the normal loader', async kind => {
    const raw = JSON.parse(text);
    if (kind === 'material') raw.source.selected_pile_id = 'foreign';
    if (kind === 'mesh') raw.geometry[0].position_m[0] += 1;
    if (kind === 'phase') raw.phases[0].frames[0].sample_position_m[0] += 1;
    if (kind === 'proof') raw.proof.support_failures = 1;
    await expect(readOreLoaderArtifact(async () => JSON.stringify(raw), async () => baseline, async () => bypass)).rejects.toMatchObject({ code: 'stale' });
  });
});
