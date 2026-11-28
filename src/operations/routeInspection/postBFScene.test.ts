// @vitest-environment node
import { readFileSync } from 'node:fs';
import { Group, OrthographicCamera, Raycaster, Vector2, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { afterEach, expect, it, vi } from 'vitest';
import { parseRouteTopology } from './routeTopology';
import { loadOreHandoffRecord } from './oreHandoffRecord';
import { loadOreHandoffScene } from './oreHandoffScene';
import { loadPostBFRecord } from './postBFRecord';
import { loadPostBFScene } from './postBFScene';
import { POST_BF_PHASES } from './postBFPlayback';
import { disposeRouteGroup } from './routeScene';

afterEach(() => vi.unstubAllGlobals());

it('inspects the same authentic BF, its native drill and actual next BOF without admitting material travel', async () => {
  const topology = parseRouteTopology(JSON.parse(readFileSync('shared/miniature-route-topology.json', 'utf8')));
  const record = await loadPostBFRecord(topology, 'slab'), handoff = await loadOreHandoffRecord(topology, 'slab');
  if (!record) throw new Error('Source BF record required');
  const bytes = readFileSync(handoff.charge.path), native = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
  const charge = new Group(); charge.add(native.scene); charge.position.fromArray(handoff.charge.position_m); charge.rotation.y = handoff.charge.yaw_rad;
  charge.userData.assetId = handoff.charge.asset_id; charge.userData.sourceSha256 = handoff.charge.sha256;
  vi.stubGlobal('window', { location: { origin: 'http://localhost' } });
  vi.stubGlobal('fetch', async (request: Request) => new Response(readFileSync(request.url.includes('BOF-A') ? record.bof.path : record.bf.path)));
  const source = await loadOreHandoffScene(handoff, charge, new AbortController().signal);
  try {
    const layer = await loadPostBFScene(record, source, new AbortController().signal);
    try {
      const before = layer.sample('drill', 0), peak = layer.sample('drill', 1.5), reset = layer.sample('landed', 0);
      expect(peak.bf_uuid).toBe(source.bf.uuid);
      expect(peak.native_tap.arm.uuid).toBe(before.native_tap.arm.uuid);
      expect(peak.native_tap.arm.world_matrix).not.toEqual(before.native_tap.arm.world_matrix);
      expect(peak.native_tap.runner).toEqual(before.native_tap.runner);
      expect(reset.native_tap.arm.world_matrix).toEqual(before.native_tap.arm.world_matrix);
      expect(peak.bf_exit_world_m[0]).toBeCloseTo(119, 8);
      expect(peak.bof_entry_world_m[0]).toBeCloseTo(178, 8);
      expect(peak.bof_entry_world_m[1]).toBeCloseTo(1.2099999475479126, 6);
      expect(peak).toMatchObject({ physical_travel_m: 0, physical_receipt: false, native_tap: { liquid_motion: false } });
      const camera = new OrthographicCamera();
      for (const phase of POST_BF_PHASES) {
        const target = layer.focus(camera, phase.id, 1440, 900); camera.updateMatrixWorld(true);
        const projected = target.clone().project(camera);
        expect(Math.abs(projected.x)).toBeLessThan(.001);
        expect(Math.abs(projected.y)).toBeLessThan(.001);
        expect(Math.abs(projected.z)).toBeLessThan(1);
      }
      for (const phase of ['bof-boundary', 'UNLOADING', 'ARRIVED'] as const) {
        const target = layer.focus(camera, phase, 1440, 900); camera.updateMatrixWorld(true); layer.group.updateMatrixWorld(true);
        expect(target.toArray()).toEqual(peak.bof_entry_world_m);
        const ray = new Raycaster(); ray.setFromCamera(new Vector2(0, 0), camera);
        ray.near = camera.near; ray.far = camera.far;
        const hit = ray.intersectObject(layer.group, true)[0];
        expect(hit?.object.name).toBe('entry_contact');
        expect(hit?.point.y).toBeCloseTo(target.y, 6);
        expect(camera.top - camera.bottom).toBe(1.5);
      }
      expect(source.bf.getWorldPosition(new Vector3()).toArray()).toEqual([115, 0, 10]);
    } finally { layer.dispose(); }
    vi.stubGlobal('fetch', async () => new Response(new Uint8Array([0, 1, 2])));
    await expect(loadPostBFScene(record, source, new AbortController().signal)).rejects.toThrow(/SHA-256/);
  } finally { source.dispose(); disposeRouteGroup(charge); }
});
