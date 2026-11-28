import { Box3, BoxGeometry, Mesh, MeshBasicMaterial } from 'three';
import { expect, it } from 'vitest';
import { castMoldFixture } from './castMoldTestFixture';
import { createCastMoldScene } from './castMoldScene';
import { castMoldBindingKey } from './castMoldBinding';
import { advanceCastMold, initialCastMoldState, startCastMold } from './castMoldState';

it('admits the real completed receiver after rendering all finite predecessor flow history', async () => {
  const f = await castMoldFixture();
  try {
    const oldFlow = f.transfer.group.getObjectByName('lfTundishFiniteLiquid:0'); if (!(oldFlow instanceof Mesh)) throw new Error('Real finite upstream mesh required');
    expect(oldFlow.visible).toBe(false); expect(new Box3().setFromObject(oldFlow, true).min.y).toBeLessThan(5.982);
    expect(f.transfer.observe().measured_volumes_m3).toEqual({ ladle: 0, air: 0, tundish: expect.closeTo(8e-6, 12) });
    const layer = createCastMoldScene(f.transfer, f.receivedTundish, f.world); f.world.add(layer.group, layer.comparison);
    try {
      const running = startCastMold(initialCastMoldState(castMoldBindingKey(layer.receipt), 9), true);
      for (const time of [0, 7.1, 11, 15, 18]) expect(layer.apply(advanceCastMold(running, time), true, 'section').total_mesh_volume_m3).toBeCloseTo(8e-6, 11);
    } finally { layer.dispose(); }
  } finally { f.cleanup(); }
}, 30000);

it('still rejects a hidden genuine solid with the same name and material-looking metadata', async () => {
  const f = await castMoldFixture(), obstacle = new Mesh(new BoxGeometry(.001, .001, .001), new MeshBasicMaterial({ depthTest: false, depthWrite: false }));
  obstacle.name = 'lfTundishFiniteLiquid:0'; obstacle.userData = { origin: 'NEW_DESIGN_LIQUID', source_sample_uuid: f.transfer.observe().source_sample_uuid }; obstacle.position.set(538.60, 5.981, 10); obstacle.visible = false; f.world.add(obstacle); f.world.updateMatrixWorld(true);
  try { expect(() => createCastMoldScene(f.transfer, f.receivedTundish, f.world)).toThrow(/고정 간섭.*lfTundishFiniteLiquid:0/); }
  finally { obstacle.removeFromParent(); obstacle.geometry.dispose(); obstacle.material.dispose(); f.cleanup(); }
}, 30000);

it('rejects active predecessor material at admission and if it reappears after admission', async () => {
  const f = await castMoldFixture(), oldFlow = f.transfer.group.getObjectByName('lfTundishFiniteLiquid:0'); if (!(oldFlow instanceof Mesh)) throw new Error('Real finite upstream mesh required');
  try {
    oldFlow.visible = true; expect(() => createCastMoldScene(f.transfer, f.receivedTundish, f.world)).toThrow(/실제 같은 8mL|선행.*유체/); oldFlow.visible = false;
    const layer = createCastMoldScene(f.transfer, f.receivedTundish, f.world); f.world.add(layer.group, layer.comparison);
    try {
      oldFlow.visible = true;
      expect(() => layer.apply(startCastMold(initialCastMoldState(castMoldBindingKey(layer.receipt), 9), true), true, 'follow')).toThrow(/선행.*유체/);
    } finally { oldFlow.visible = false; layer.dispose(); }
  } finally { oldFlow.visible = false; f.cleanup(); }
}, 30000);

it('rejects a stale completed receipt after the real upstream has reset', async () => {
  const f = await castMoldFixture();
  try { f.transfer.reset(); expect(() => createCastMoldScene(f.transfer, f.receivedTundish, f.world)).toThrow(/실제 같은 8mL/); }
  finally { f.cleanup(); }
}, 30000);

it('requires the actual upstream controller to be finished even when all 8mL has physically arrived', async () => {
  const f = await castMoldFixture();
  try {
    f.transfer.apply({ ...f.receivedTundish, status: 'verifying', stage: 'return-upright' }, true);
    expect(f.transfer.observe().receipt_verified).toBe(true); expect(f.transfer.observe().measured_volumes_m3.tundish).toBeCloseTo(8e-6, 12);
    expect(() => createCastMoldScene(f.transfer, f.receivedTundish, f.world)).toThrow(/실제 같은 8mL/);
  } finally { f.cleanup(); }
}, 30000);
