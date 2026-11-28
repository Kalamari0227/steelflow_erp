// @vitest-environment node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Box3, BoxGeometry, Group, Mesh, MeshStandardMaterial, Raycaster, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { afterEach, expect, it } from 'vitest';
import { createBFTappingScene } from './bfTappingScene';
import { advanceBFTapping, initialBFTappingState, sampleBFTapping, setBFTappingTap, startBFTapping } from './bfTappingState';
import type { BFTappingState } from './bfTappingState';
import { disposeRouteGroup } from './routeScene';

const cleanup: (() => void)[] = [];
afterEach(() => { cleanup.splice(0).reverse().forEach(dispose => dispose()); });

async function fixture() {
  const bytes = readFileSync('public/assets/steelworks/steelmaking/BF-A-lod0.glb');
  expect(createHash('sha256').update(bytes).digest('hex')).toBe('ac75de1bc3e14a91620f3fb5cc7c9f0149dd5e27845d7c21b47e59d7569a29a9');
  const gltf = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
  const nativeBF = new Group(); nativeBF.position.set(115, 0, 10); nativeBF.add(gltf.scene);
  const world = new Group(), sample = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial());
  sample.name = 'oreJourneySame20mmSample'; sample.position.set(114.35, .6100000238418579, 10.11); sample.scale.setScalar(.02); world.add(nativeBF, sample); world.updateMatrixWorld(true);
  const originalShell = nativeBF.getObjectByName('furnace_shell');
  if (!(originalShell instanceof Mesh)) throw new Error('Native shell missing');
  const geometryBytes = Array.from(originalShell.geometry.getAttribute('position').array), sourceGeometry = originalShell.geometry;
  const layer = createBFTappingScene(sample, nativeBF); world.add(layer.group); layer.setActive(true); world.updateMatrixWorld(true);
  cleanup.push(() => { layer.dispose(); disposeRouteGroup(nativeBF); sample.geometry.dispose(); if (sample.material instanceof MeshStandardMaterial) sample.material.dispose(); });
  const apply = (state: BFTappingState) => layer.apply({ ...sampleBFTapping(state), valve: state.tapOpen ? 1 : 0, emissionIntervals: state.intervals });
  return { layer, sample, nativeBF, originalShell, sourceGeometry, geometryBytes, world, apply };
}
const openState = () => setBFTappingTap(advanceBFTapping(startBFTapping(initialBFTappingState(), true), 8), true);

it('cuts an actual passage through the native wall while retaining the unmodified original and outside surfaces', async () => {
  const f = await fixture(), ray = new Raycaster(new Vector3(114.4, .62, 10.11), new Vector3(1, 0, 0), 0, 3);
  const derived = f.nativeBF.getObjectByName('designedBFThroughCutShell');
  if (!(derived instanceof Mesh)) throw new Error('Derived shell missing');
  expect(ray.intersectObject(f.originalShell).length).toBe(2);
  expect(ray.intersectObject(derived)).toHaveLength(0);
  for (const y of [.615, .625, .635]) for (const z of [10.10, 10.11, 10.12]) {
    const finiteAperture = new Raycaster(new Vector3(114.4, y, z), new Vector3(1, 0, 0), 0, 3);
    expect(finiteAperture.intersectObject(derived)).toHaveLength(0);
  }
  for (const z of [9.85, 10.35]) {
    const outside = new Raycaster(new Vector3(114.4, .65, z), new Vector3(1, 0, 0), 0, 3);
    const native = outside.intersectObject(f.originalShell), design = outside.intersectObject(derived);
    expect(design.map(hit => hit.distance)).toEqual(expect.arrayContaining(native.map(hit => expect.closeTo(hit.distance, 5))));
  }
  expect(f.originalShell.geometry).toBe(f.sourceGeometry);
  expect(Array.from(f.originalShell.geometry.getAttribute('position').array)).toEqual(f.geometryBytes);
  expect(f.layer.observe().cut.cut_source_triangle_ids.length).toBeGreaterThan(0);
});

it('blocks the source with a finite closed slide and clears the same ray on opening', async () => {
  const f = await fixture(), ray = new Raycaster(new Vector3(114.34, .615, 10.11), new Vector3(1, 0, 0), 0, .12);
  const gate = f.layer.group.getObjectByName('tappingSlidePlate');
  if (!(gate instanceof Mesh)) throw new Error('Gate missing');
  f.apply(advanceBFTapping(startBFTapping(initialBFTappingState(), true), 8));
  expect(ray.intersectObject(gate)[0]?.point.x).toBeCloseTo(114.37, 8);
  f.apply(openState());
  expect(ray.intersectObject(gate)).toHaveLength(0);
});

it('caps the upper cut at the actual source solid while leaving the lower bore and source cavity open', async () => {
  const f = await fixture(), derived = f.nativeBF.getObjectByName('designedBFThroughCutShell');
  if (!(derived instanceof Mesh)) throw new Error('Derived shell missing');
  for (const z of [10.041, 10.11, 10.179]) {
    const hit = new Raycaster(new Vector3(116.2, .69, z), new Vector3(0, 1, 0), 0, 1).intersectObject(derived)[0];
    expect(hit?.point.y).toBeCloseTo(.70, 7);
    const sourceWall = new Raycaster(new Vector3(115, .70, z), new Vector3(1, 0, 0), 0, 2).intersectObject(f.originalShell);
    expect(hit?.point.x).toBeGreaterThan(sourceWall[0]?.point.x ?? Infinity);
    expect(hit?.point.x).toBeLessThan(sourceWall.at(-1)?.point.x ?? -Infinity);
  }
  const sourceCavity = new Raycaster(new Vector3(116, .69, 10.11), new Vector3(0, 1, 0), 0, .02);
  expect(sourceCavity.intersectObject(derived)).toHaveLength(0);
  expect(new Raycaster(new Vector3(114.4, .62, 10.11), new Vector3(1, 0, 0), 0, 3).intersectObject(derived)).toHaveLength(0);
});

it('keeps the overview shader unclipped and enables the visual cut only for section and material views', async () => {
  const f = await fixture(), derived = f.nativeBF.getObjectByName('designedBFThroughCutShell');
  if (!(derived instanceof Mesh) || Array.isArray(derived.material) || Array.isArray(f.originalShell.material)) throw new Error('Native scalar shell material required');
  const material = derived.material, originalPlanes = f.originalShell.material.clippingPlanes;
  expect(material.clippingPlanes).toBeNull(); expect(material.clipShadows).toBe(false);
  for (const view of ['section', 'overview', 'material', 'overview'] as const) {
    const version = material.version;
    f.layer.setView(view);
    expect(material.clippingPlanes?.length ?? 0).toBe(view === 'overview' ? 0 : 1);
    expect(material.clipShadows).toBe(view !== 'overview');
    expect(f.layer.observe().visualization_section_plane.enabled).toBe(view !== 'overview');
    expect(material.version).toBe(version + 1);
    expect(f.originalShell.material.clippingPlanes).toBe(originalPlanes);
  }
  expect(f.originalShell.geometry).toBe(f.sourceGeometry);
  expect(Array.from(f.originalShell.geometry.getAttribute('position').array)).toEqual(f.geometryBytes);
});

it('has a genuinely open receiver over the receiving footprint with finite lined sides and a bottom', async () => {
  const f = await fixture(), receiver = f.layer.group.getObjectByName('openLinedTorpedoReceiver');
  if (!receiver) throw new Error('Receiver missing');
  const floorY = f.layer.observe().foundation_top_m + .16;
  for (const x of [117.85, 118, 118.25, 118.5, 118.65]) for (const z of [9.99, 10.05, 10.11, 10.17, 10.23]) {
    const hits = new Raycaster(new Vector3(x, .7, z), new Vector3(0, -1, 0), 0, .5).intersectObject(receiver, true);
    expect(hits[0]?.object.name).toBe('receiverInteriorFloor');
    expect(hits[0]?.point.y).toBeCloseTo(floorY, 6);
  }
  for (const direction of [new Vector3(1, 0, 0), new Vector3(-1, 0, 0), new Vector3(0, 0, 1), new Vector3(0, 0, -1)]) {
    const hits = new Raycaster(new Vector3(118.25, .40, 10.11), direction, 0, 1).intersectObject(receiver, true);
    expect(hits[0]?.object.name).toBe('torpedoOpenShellAndLining');
  }
});

it('supports all four wheels on fixed rails and journals on the loaded chassis above the real foundation', async () => {
  const f = await fixture();
  const foundationY = f.layer.observe().foundation_top_m;
  for (const x of [117.92, 118.58]) for (const z of [9.97, 10.25]) {
    const wheel = f.layer.group.getObjectByName(`wheel:${x}:${z}`), rail = f.layer.group.getObjectByName(`fixedRail:${z}`), journal = f.layer.group.getObjectByName(`journal:${x}:${z}`), chassis = f.layer.group.getObjectByName('receiverChassis');
    if (!wheel || !rail || !journal || !chassis) throw new Error('Wheel support missing');
    const w = new Box3().setFromObject(wheel), r = new Box3().setFromObject(rail), j = new Box3().setFromObject(journal), c = new Box3().setFromObject(chassis);
    expect(w.min.y).toBeCloseTo(r.max.y, 8); expect(r.min.y).toBeCloseTo(foundationY, 8); expect(j.max.y).toBeCloseTo(c.min.y, 8);
    expect(w.min.x).toBeGreaterThan(r.min.x); expect(w.max.x).toBeLessThan(r.max.x);
  }
});

it.each([0, 2, 5, 8, 8.000001, 10, 14, 14.2, 17, 20, 26.2])('renders conservative physical volumes and supported source/receiver inventory at t=%s', async time => {
  const f = await fixture();
  const state = time < 8 ? advanceBFTapping(startBFTapping(initialBFTappingState(), true), time) : advanceBFTapping(openState(), time - 8);
  const result = f.apply(state), expected = sampleBFTapping(state).quantities;
  for (const key of ['solid', 'molten', 'runner', 'falling', 'received'] as const) expect(result.material_volumes_m3[key]).toBeCloseTo(expected[key] * .02 ** 3, 13);
  expect(Object.values(result.material_volumes_m3).reduce((sum, value) => sum + value, 0)).toBeCloseTo(.02 ** 3, 13);
  const sourceBottom = result.material.molten.position_m[1] ?? NaN, moltenHeight = result.material.molten.scale_m[1] ?? NaN;
  if (expected.molten > 0) expect(sourceBottom - moltenHeight / 2).toBeCloseTo(.6000000238418579, 9);
  if (expected.solid > 0) {
    const solidBox = new Box3().setFromObject(f.sample);
    expect(solidBox.min.y).toBeCloseTo(.6000000238418579 + moltenHeight, 9);
  }
  if (expected.received > 0) {
    const puddle = f.layer.group.getObjectByName('sameTracerReceivedInventory');
    if (!puddle) throw new Error('Received geometry missing');
    const box = new Box3().setFromObject(puddle);
    expect(box.min.y).toBeCloseTo(result.foundation_top_m + .16, 8); expect(box.max.y).toBeLessThan(.48);
    expect(box.min.x).toBeGreaterThan(117.85); expect(box.max.x).toBeLessThan(118.65);
    expect(box.min.z).toBeGreaterThan(9.99); expect(box.max.z).toBeLessThan(10.23);
  }
});

it('advances the wet front continuously rather than wetting an entire first cell on first emission', async () => {
  const f = await fixture(), result = f.apply(advanceBFTapping(openState(), .000001));
  const fluid = f.layer.group.getObjectByName('sameTracerInFlightInventory');
  if (!fluid) throw new Error('Fluid missing');
  const visible = fluid.children.filter(child => child.visible), bounds = visible.reduce((box, child) => box.union(new Box3().setFromObject(child)), new Box3());
  expect(result.material_volumes_m3.runner).toBeCloseTo(.02 ** 3 / 12 * .000001, 16);
  expect(bounds.min.x).toBeCloseTo(114.39, 6); expect(bounds.max.x - 114.39).toBeLessThan(.00001);
  expect(result.material_volumes_m3.falling).toBe(0); expect(result.material_volumes_m3.received).toBe(0);
});

it('keeps the runner fluid on actual sloped floor triangles without an uphill step or corner penetration', async () => {
  const f = await fixture(), result = f.apply(advanceBFTapping(openState(), 8));
  const flow = f.layer.group.getObjectByName('sameTracerInFlightInventory');
  if (!flow) throw new Error('Flow missing');
  const floors = f.layer.group.children.filter(child => child.name.startsWith('descendingRunnerFloor'));
  let previousY = Infinity;
  for (const mesh of flow.children.filter(child => child.visible && child.userData.inventory === 'runner')) {
    expect(mesh.position.y).toBeLessThanOrEqual(previousY + 1e-9); previousY = mesh.position.y;
    for (const x of [-.49, 0, .49]) {
      const bottom = mesh.localToWorld(new Vector3(x, -.5, 0));
      const hit = new Raycaster(bottom.clone().add(new Vector3(0, .001, 0)), new Vector3(0, -1, 0), 0, .01).intersectObjects(floors)[0];
      expect(hit?.distance).toBeCloseTo(.001, 6);
    }
  }
  expect(result.material_volumes_m3.falling).toBeGreaterThan(0);
});

it('keeps all downstream geometry beyond a reclosed gate, drains it and preserves a dry interval on reopening', async () => {
  const f = await fixture(), closed = setBFTappingTap(advanceBFTapping(openState(), 2), false);
  const state = advanceBFTapping(setBFTappingTap(advanceBFTapping(closed, 1), true), 1), result = f.apply(state);
  const flow = f.layer.group.getObjectByName('sameTracerInFlightInventory');
  if (!flow) throw new Error('Flow missing');
  const boxes = flow.children.filter(child => child.visible).map(child => new Box3().setFromObject(child)).sort((a, b) => a.min.x - b.min.x);
  expect(boxes.some((box, index) => { const previous = boxes[index - 1]; return previous && box.min.x - previous.max.x > .1; })).toBe(true);
  expect(result.material_volumes_m3.runner).toBeCloseTo(.02 ** 3 / 4, 13);
  const heldResult = f.apply(advanceBFTapping(closed, .5));
  const molten = f.layer.group.getObjectByName('sameTracerMoltenInventory');
  if (!molten) throw new Error('Molten missing');
  const heldBox = new Box3().setFromObject(molten);
  expect(heldBox.max.x).toBeLessThanOrEqual(114.37000001);
  expect(heldResult.material.flow.every(mesh => (mesh.position_m[0] ?? 0) > 114.39)).toBe(true);
  expect(heldResult.material_volumes_m3.runner).toBeGreaterThan(0);
});

it('restores the original specimen and shell on source view then reapplies the exact design frame', async () => {
  const f = await fixture(), before = f.apply(advanceBFTapping(openState(), 9));
  f.layer.setActive(false);
  expect(f.sample.scale.toArray()).toEqual([.02, .02, .02]); expect(f.sample.position.toArray()).toEqual([114.35, .6100000238418579, 10.11]);
  expect(f.sample.visible).toBe(true); expect(f.originalShell.visible).toBe(true); expect(f.originalShell.geometry).toBe(f.sourceGeometry);
  f.layer.setActive(true);
  const after = f.layer.observe();
  expect(after.sample_uuid).toBe(before.sample_uuid); expect(after.original_sample_parent_uuid).toBe(before.original_sample_parent_uuid);
  expect(after.material_volumes_m3).toEqual(before.material_volumes_m3); expect(after.material.flow).toEqual(before.material.flow);
});
