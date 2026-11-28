// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Group, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { afterEach, expect, it, vi } from 'vitest';
import { parseRouteTopology } from './routeTopology';
import { ORE_HANDOFF_PINS, readOreHandoffRecord } from './oreHandoffRecord';
import type { OreHandoffAnchor } from './oreHandoffRecord';
import { loadOreHandoffScene, oreHandoffSocket } from './oreHandoffScene';
import { disposeRouteGroup } from './routeScene';

const topology = parseRouteTopology(JSON.parse(readFileSync('shared/miniature-route-topology.json', 'utf8')));
const texts = { upstream: readFileSync('assets/source/steelmaking/upstream.py', 'utf8'), mechanics: readFileSync('assets/source/steelmaking/mechanics.json', 'utf8'), manifest: readFileSync('public/assets/steelworks/steelmaking/manifest.json', 'utf8') };
const record = await readOreHandoffRecord(topology, 'slab', texts);
async function native(anchor: OreHandoffAnchor) {
  const bytes = readFileSync(anchor.path);
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(anchor.sha256);
  const gltf = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
  const root = new Group(); root.add(gltf.scene); root.position.fromArray(anchor.position_m); root.rotation.y = anchor.yaw_rad;
  root.userData.assetId = anchor.asset_id; root.userData.sourceSha256 = anchor.sha256;
  return root;
}
afterEach(() => vi.unstubAllGlobals());

it('binds all 13 selected ORE successors to their own identifiers and keeps draft graph markers separate', async () => {
  const products = topology.routes.filter(route => route.stages.some(stage => stage.equipment_id === 'BF-A'));
  expect(products).toHaveLength(13);
  for (const route of products) {
    const selected = await readOreHandoffRecord(topology, route.product_id, texts);
    expect(selected).toMatchObject({ product_id: route.product_id, route_id: route.id, transition_id: `${route.product_id}:process:transition:001`, branch_id: `${route.product_id}:process`, material_admission: 'PENDING', draft_length_m: 61 });
    expect(selected.graph_markers.map(row => row.position_m)).toEqual([[54, 2, 10], [115, 2, 10], [54, 2, -20], [115, 2, -20]]);
    expect(selected.charge.world_m).toEqual([56.7, 1.53, 10]);
    expect(selected.bf.world_m).toEqual([114.7, 9.51, 10]);
  }
});

it.each(['upstream', 'mechanics', 'manifest'] as const)('refuses changed %s source bytes before offering a successor', async key => {
  await expect(readOreHandoffRecord(topology, 'slab', { ...texts, [key]: texts[key] + '\n' })).rejects.toMatchObject({ code: 'invalid' });
});

it.each(['port', 'form', 'admission', 'branch-length', 'branch', 'source', 'graph-position'] as const)('fails closed when relevant route %s no longer matches the original', async kind => {
  const changed = structuredClone(topology), leg = changed.routes[0]?.transitions.find(row => row.id === record.transition_id);
  if (!leg || !leg.legs[0]) throw new Error('fixture successor');
  if (kind === 'port') leg.to_port_id = 'v2:p:BF-A:transfer';
  if (kind === 'form') leg.material_form = 'HOT_METAL';
  if (kind === 'admission') leg.status = 'connected';
  if (kind === 'branch-length') leg.legs[0].length_m = 62;
  if (kind === 'branch') leg.branch_id = 'foreign:process';
  if (kind === 'source') leg.source_ids = [];
  if (kind === 'graph-position') {
    const node = changed.nodes.find(row => row.id === 'v2:n:BF-A:transfer');
    if (!node) throw new Error('fixture node');
    node.position_m[1] += 10;
  }
  await expect(readOreHandoffRecord(changed, 'slab', texts)).rejects.toMatchObject({ code: 'invalid' });
});

it('derives both world sockets from actual native GLBs including contact offsets and rejects mismatched pose and socket', async () => {
  for (const anchor of [record.charge, record.bf]) {
    const root = await native(anchor);
    try {
      const actual = oreHandoffSocket(root, anchor);
      expect(actual.distanceTo(new Vector3(...anchor.world_m))).toBeLessThan(1e-6);
      expect(actual.y).toBeCloseTo(anchor.owner_id === 'CHARGE-A' ? 1.53 : 9.509999542236328, 9);
      root.position.x += 1;
      expect(() => oreHandoffSocket(root, anchor)).toThrow(/자산·배치·소켓/);
      root.position.x -= 1;
      expect(() => oreHandoffSocket(root, { ...anchor, offset_m: [0, 0, 0] })).toThrow(/월드 접촉 변환/);
      expect(() => oreHandoffSocket(root, { ...anchor, node_id: 'work_contact' })).toThrow(/월드 접촉 변환/);
    } finally { disposeRouteGroup(root); }
  }
});

it('loads only authentic BF geometry after the handoff request and rejects corrupted bytes without replacement geometry', async () => {
  const charge = await native(record.charge), signal = new AbortController().signal;
  const bytes = readFileSync(record.bf.path);
  const fetch = vi.fn(async () => new Response(bytes));
  vi.stubGlobal('window', { location: { origin: 'http://localhost' } }); vi.stubGlobal('fetch', fetch);
  try {
    expect(fetch).not.toHaveBeenCalled();
    const loaded = await loadOreHandoffScene(record, charge, signal);
    try {
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(loaded.bf.userData.sourceSha256).toBe(ORE_HANDOFF_PINS.bf);
      expect(loaded.bf.position.toArray()).toEqual([115, 0, 10]);
      expect(loaded.bf.scale.toArray()).toEqual([1, 1, 1]);
      expect(loaded.group.getObjectByName('oreJourneySame20mmSample')).toBeUndefined();
      expect(loaded.bfPoint.toArray()).toEqual([114.69999998807907, 9.509999542236327, 10]);
      const closed = loaded.gate.sample(0), open = loaded.gate.sample(1.5), closedAgain = loaded.gate.sample(3), rewind = loaded.gate.sample(.75);
      expect(open.name).toBe('BF-A.charge_gate');
      expect(open.time_s).toBe(1.5);
      expect(open.position_m[1] - (closed.position_m[1] ?? 0)).toBeCloseTo(.45, 6);
      expect(open.mesh_uuid).toBe(closed.mesh_uuid);
      expect(closedAgain.position_m).toEqual(closed.position_m);
      expect(rewind.position_m[1] - (closed.position_m[1] ?? 0)).toBeCloseTo(.225, 6);
      expect(loaded.bf.getObjectByName('charge_gate')?.matrixWorld.toArray()).toEqual(rewind.world_matrix);
    } finally { loaded.dispose(); }
    fetch.mockImplementation(async () => new Response(new Uint8Array([1, 2, 3])));
    await expect(loadOreHandoffScene(record, charge, signal)).rejects.toThrow(/SHA-256/);
  } finally { disposeRouteGroup(charge); }
});
