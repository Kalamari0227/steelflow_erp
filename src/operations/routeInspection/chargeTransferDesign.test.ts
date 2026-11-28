// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Box3, Vector3 } from 'three';
import { parseRouteTopology } from './routeTopology';
import { parseChargeTransferDesign, transferMechanismMotion } from './chargeTransferDesign';
import { advanceTransfer, initialTransferState, sampleTransfer, setTransferGate, startTransfer, transferDuration } from './chargeTransferMotion';
import { createTransferScene } from './chargeTransferScene';
import { readTransferArtifact } from './chargeTransferSource';

const text = readFileSync(process.env.T7_TRANSFER_SOURCE ?? 'shared/miniature-charge-bypass.json', 'utf8');
const baselineText = readFileSync('shared/miniature-route-topology.json', 'utf8');
const artifact = await readTransferArtifact(async () => text, async () => baselineText);
const baseline = parseRouteTopology(JSON.parse(baselineText));
const design = parseChargeTransferDesign(artifact, baseline);

describe('actual submitted CHARGE transfer descriptor and Three geometry', () => {
  it('binds all13 original IDs and26 real twins without admitting baseline gaps or loads', () => {
    expect(design.source_connection_ids).toHaveLength(13);
    expect(design.occurrences).toHaveLength(26);
    expect(new Set(design.occurrences.map(row => row.id)).size).toBe(26);
    expect(design).toMatchObject({ path_admitted: false, physical_admitted: false, world_publications: 0, wll_kg: null, throughput_kg_s: null, baseline: { status: 'REJECTED' } });
    expect(design.source_equipment).toMatchObject({ position_m: [54, 0, 10], scale: [1, 1, 1] });
    expect(design.proof.geometry_status).toBe('VERIFIED_CONDITIONAL');
    expect(design.historical_sources).toHaveLength(5);
    expect(design.geometry).toHaveLength(322);
  });
  it.each(['corner0', 'corner1', 'terminal'])('renders actual %s member poses, sizes and sample at every phase endpoint', id => {
    const mechanism = design.mechanisms.find(row => row.id === id);
    if (!mechanism) throw new Error(id);
    const cables = design.geometry.filter(part => part.role === 'cable' && mechanism.part_ids.includes(part.id));
    expect(cables).toHaveLength(4);
    expect(new Set(cables.map(part => part.position_m[0])).size).toBe(2);
    expect(new Set(cables.map(part => part.position_m[2])).size).toBe(2);
    const motion = transferMechanismMotion(design, mechanism);
    const layer = createTransferScene({ design, mechanism, motion, sha256: artifact.sha256, qualified: true, focus: 'mechanism' }, baseline);
    for (const pose of mechanism.phases[0]?.frames[0].parts ?? []) {
      const mesh = layer.group.getObjectByName(pose.id);
      expect(mesh?.position.toArray()).toEqual(pose.position_m);
      expect(mesh?.scale.toArray()).toEqual(pose.size_m);
    }
    for (const frame of motion.frames) {
      const sample = sampleTransfer(motion, frame.time_s);
      const observed = layer.sample({ selectionKey: id, planId: id, state: { time_s: frame.time_s, gate: 'open', status: 'paused' }, sample });
      expect(observed?.position_m).toEqual(frame.sample_m);
      expect(observed?.size_m).toEqual(design.sample.size_m);
      expect(observed?.moving_parts).toHaveLength(Object.keys(frame.parts).length);
      for (const part of observed?.moving_parts ?? []) expect(part).toMatchObject({ id: part.id, ...frame.parts[part.id] });
    }
    expect(layer.group.getObjectByName('qualifiedProjectSamplePath')).toBeDefined();
    layer.dispose();
  });
  it('keeps closed interlock sample upstream and resumes its exact time/pose to the native open landing', () => {
    const mechanism = design.mechanisms.find(row => row.id === 'terminal');
    if (!mechanism) throw new Error('terminal');
    const motion = transferMechanismMotion(design, mechanism);
    const wait = advanceTransfer(motion, startTransfer(motion, initialTransferState()), 10000);
    expect(wait.status).toBe('gate_wait');
    expect(wait.time_s).toBe(mechanism.closed_wait_s);
    expect(sampleTransfer(motion, wait.time_s).position_m).toEqual(mechanism.closed_wait_m);
    const open = setTransferGate(motion, wait, 'open');
    expect(open.time_s).toBe(wait.time_s);
    const end = advanceTransfer(motion, open, 10000);
    expect(end.status).toBe('finished');
    expect(end.time_s).toBe(transferDuration(motion));
    expect(sampleTransfer(motion, end.time_s).position_m).toEqual(design.gate_scenarios.find(row => row.id === 'open')?.stop_m);
  });
  it('leaves the real authored wall opening empty and never shows an unqualified sample line', () => {
    const mechanism = design.mechanisms[0];
    if (!mechanism) throw new Error('mechanism');
    const motion = transferMechanismMotion(design, mechanism);
    const layer = createTransferScene({ design, mechanism, motion, sha256: artifact.sha256, qualified: false, focus: 'mechanism' }, baseline);
    expect(layer.group.getObjectByName('qualifiedProjectSamplePath')).toBeUndefined();
    expect(layer.sample({ selectionKey: 'unqualified', planId: motion.id, state: initialTransferState(), sample: sampleTransfer(motion, 0) })).toBeNull();
    layer.group.updateMatrixWorld(true);
    const aperture = design.apertures[0];
    if (!aperture) throw new Error('aperture');
    const opening = new Box3(new Vector3(...aperture.clear_bounds_m.min), new Vector3(...aperture.clear_bounds_m.max));
    const wall = layer.group.getObjectByName('conditionalSourceHallWallReconstruction');
    expect(wall?.children).toHaveLength(4);
    for (const mesh of wall?.children ?? []) {
      const overlap = new Box3().setFromObject(mesh).intersect(opening).getSize(new Vector3());
      expect(overlap.x * overlap.y * overlap.z).toBe(0);
    }
    layer.dispose();
  });
  it('rejects a direct caller forged receipt even with asserted authentic SHA and frozen fields', () => {
    const raw = JSON.parse(text); raw.geometry[0].position_m[0] += 10;
    expect(Object.isFrozen(artifact)).toBe(true);
    expect(() => parseChargeTransferDesign(Object.freeze({ ...artifact, text: JSON.stringify(raw) }), baseline)).toThrow('실제 파일 바이트 검증');
    expect(() => parseChargeTransferDesign({ ...artifact }, baseline)).toThrow('실제 파일 바이트 검증');
  });
  it('rejects an unrelated current world despite authentic design bytes', () => {
    expect(() => parseChargeTransferDesign(artifact, { ...baseline, world_sha256: '0'.repeat(64) })).toThrow('기준 공장·월드');
  });
});
