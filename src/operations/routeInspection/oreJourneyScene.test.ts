// @vitest-environment node
import { readFileSync } from 'node:fs';
import { Box3, Mesh, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { readOreLoaderArtifact } from './oreLoaderSource';
import { oreLoaderRecord } from './oreLoaderRecord';
import { compileFullOreMotion, sampleFullOreMotion } from './fullOreMotion';
import { createOreJourneyScene } from './oreJourneyScene';
import { createBFTransferScene } from './bfTransferScene';
import { BF_TRANSFER_DURATION_S, BF_TRANSFER_PHASES, sampleBFTransfer } from './bfTransferMotion';

const source = await readOreLoaderArtifact(async () => readFileSync('shared/miniature-ore-loader.json', 'utf8'), async () => readFileSync('shared/miniature-route-topology.json', 'utf8'), async () => readFileSync('shared/miniature-charge-bypass.json', 'utf8'));
const plan = await compileFullOreMotion(source), record = oreLoaderRecord(source);

it('renders a single unchanged actual20mm mesh throughout every original phase and all three belts', () => {
  const scene = createOreJourneyScene(plan, record), identities = new Set<string>(), partIdentities = new Map<string, string>();
  const times = [...plan.motion.frames.map(frame => frame.time_s), ...plan.sections.map(section => (section.start_s + section.end_s) / 2)];
  try {
    for (const time of times) {
      const expected = sampleFullOreMotion(plan, time), actual = scene.apply(time);
      identities.add(actual.mesh_uuid);
      expect(actual.position_m).toEqual(expected.position_m);
      expect(actual.size_m).toEqual([.02, .02, .02]);
      expect(actual.quaternion_xyzw).toEqual([0, 0, 0, 1]);
      expect(new Box3().setFromObject(scene.sample).getSize(new Vector3()).toArray().map(v => Math.round(v * 1e6))).toEqual([20000, 20000, 20000]);
      expect(actual.moving_parts).toHaveLength(Object.keys(expected.parts).length);
      for (const part of actual.moving_parts) {
        expect(part.position_m).toEqual(expected.parts[part.id]?.position_m);
        expect(part.size_m).toEqual(expected.parts[part.id]?.size_m);
        expect(partIdentities.get(part.id) ?? part.mesh_uuid).toBe(part.mesh_uuid);
        partIdentities.set(part.id, part.mesh_uuid);
      }
      const samples: Mesh[] = [];
      scene.group.traverse(object => { if (object instanceof Mesh && /Sample$/.test(object.name)) samples.push(object); });
      expect(samples).toEqual([scene.sample]);
      expect(scene.group.getObjectByName('qualifiedProjectSamplePath')).toBeUndefined();
      expect(scene.group.getObjectByName('qualifiedOreLoaderSamplePath')).toBeUndefined();
    }
    expect(identities.size).toBe(1);
    expect(partIdentities.size).toBe(88);
  } finally { scene.dispose(); }
});

it('parks all previous and future hardware without rebuilding at gate wait and opening', () => {
  const scene = createOreJourneyScene(plan, record), stop = plan.motion.closed_stop_s;
  if (stop === null) throw new Error('closed stop');
  try {
    const wait = scene.apply(stop), release = scene.apply(stop + .05), arrival = scene.apply(plan.motion.frames.at(-1)?.time_s ?? 0);
    expect(wait.mesh_uuid).toBe(release.mesh_uuid);
    expect(arrival.mesh_uuid).toBe(wait.mesh_uuid);
    const sourceIds = new Set(plan.packet.geometry.map(part => part.id));
    for (const part of wait.moving_parts.filter(part => sourceIds.has(part.id))) {
      expect(release.moving_parts.find(other => other.id === part.id)).toEqual(part);
      expect(arrival.moving_parts.find(other => other.id === part.id)).toEqual(part);
    }
    expect(arrival.position_m).toEqual(plan.design.gate_scenarios.find(row => row.id === 'open')?.stop_m);
  } finally { scene.dispose(); }
});

it('preserves the same axis-aligned journey mesh through loaded straight travel, release, landing and empty return', () => {
  const journey = createOreJourneyScene(plan, record), layer = createBFTransferScene(journey.sample);
  journey.group.add(layer.group);
  try {
    const end = plan.motion.frames.at(-1)?.time_s ?? 0, upstream = journey.apply(end);
    expect(sampleBFTransfer(0).position_m).toEqual(upstream.position_m);
    const times = [0, ...BF_TRANSFER_PHASES.flatMap(phase => [phase.start_s, (phase.start_s + phase.end_s) / 2, phase.end_s]), BF_TRANSFER_DURATION_S];
    for (const time of times) {
      const pose = sampleBFTransfer(time), parts = layer.apply(pose), actual = journey.observe();
      expect(actual.mesh_uuid).toBe(upstream.mesh_uuid);
      expect(actual.position_m).toEqual(pose.position_m);
      expect(actual.size_m).toEqual([.02, .02, .02]);
      expect(actual.quaternion_xyzw).toEqual(pose.quaternion_xyzw);
      expect(actual.quaternion_xyzw).toEqual(upstream.quaternion_xyzw);
      expect(parts).toHaveLength(pose.parts.length);
      for (const parked of upstream.moving_parts) {
        const mesh = journey.group.getObjectByName(parked.id);
        expect(mesh?.getWorldPosition(new Vector3()).toArray()).toEqual(parked.position_m);
      }
    }
  } finally { journey.group.remove(layer.group); layer.dispose(); journey.dispose(); }
});
