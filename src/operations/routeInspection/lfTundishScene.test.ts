import { describe, expect, it } from 'vitest';
import { lfTundishTestFixture } from './lfTundishTestFixture';
import { lfTundishBindingKey } from './lfTundishBinding';
import { advanceLfTundish, confirmLfTundish, initialLfTundishState, sampleLfTundish, startLfTundish } from './lfTundishState';
import { BoxGeometry, Mesh, MeshBasicMaterial } from 'three';
import { createLfTundishScene } from './lfTundishScene';

describe('actual LF ladle to original receiver', () => {
  it('carries the same bowl and conserves measured mesh volume through every pouring boundary', async () => {
    const f = await lfTundishTestFixture();
    try {
      const bowl = f.dock.vessel.children.filter(mesh => mesh.uuid !== f.transfer.receipt.pool_uuid).map(mesh => ({ mesh, uuid: mesh.uuid }));
      const state = startLfTundish(initialLfTundishState(lfTundishBindingKey(f.transfer.receipt), 5), true);
      for (const time of [0, 1, 2, 4, 5, 6, 8, 10, 13, 25, 37, 41, 43.999, 44, 44.1, 46, 48, 51.99, 52, 52.2, 52.6, 53, 56]) {
        const current = { ...state, elapsed_s: time }, frame = sampleLfTundish(current), actual = f.transfer.apply(current, true);
        expect(actual.total_mesh_volume_m3).toBeCloseTo(8e-6, 10);
        expect(actual.volumes.tundish).toBeCloseTo(frame.volumes.tundish, 13);
        expect(actual.support.valid, `support at ${time}`).toBe(true);
        expect(actual.receiver.contact_valid).toBe(true);
        expect(actual.originals_preserved).toBe(true);
        expect(actual.collision_proof.valid).toBe(true);
        expect(bowl.every(pin => pin.mesh.uuid === pin.uuid && pin.mesh.parent === f.dock.vessel)).toBe(true);
      }
      const pending = advanceLfTundish(state, 1000), actual = f.transfer.apply(pending, true);
      expect(actual.receipt_verified).toBe(true);
      const final = confirmLfTundish(pending, { bindingKey: pending.bindingKey, epoch: pending.epoch, received: actual.receipt_verified });
      const done = f.transfer.apply(final, true);
      expect(done.volumes).toEqual({ lf: 0, ladle: 0, air: 0, tundish: 8e-6 });
      expect(done.receiver.pool.bounds_m.min.y).toBeCloseTo(5.980000019073486, 8);
      expect(done.receiver.pool.bounds_m.max.y - done.receiver.pool.bounds_m.min.y).toBeCloseTo(.0008, 8);
      expect(f.dock.observe().quantities.lf).toBe(0);
      f.transfer.reset();
      expect(f.dock.observe().docking_verified).toBe(true);
      expect(f.transfer.observe().total_mesh_volume_m3).toBeCloseTo(8e-6, 10);
      expect(() => f.transfer.apply(final, true)).toThrow(/오래된 epoch/);
    } finally { f.cleanup(); }
  });
  it('rejects an 80-micron obstacle anywhere between travel samples before allowing custody', async () => {
    const f = await lfTundishTestFixture(); f.transfer.dispose();
    const obstacle = new Mesh(new BoxGeometry(.00008, .10, .10), new MeshBasicMaterial()); obstacle.name = 'thin-route-obstruction'; obstacle.position.set(350.1234, 6.95, 9.6); f.world.add(obstacle); f.world.updateMatrixWorld(true);
    try {
      expect(() => createLfTundishScene(f.dock, f.layer, f.refined, f.world)).toThrow(/연속 고정 sweep.*thin-route-obstruction/);
      expect(f.dock.observe().docking_verified).toBe(true);
      expect(f.dock.tundishOwned()).toBe(false);
    } finally { obstacle.removeFromParent(); obstacle.geometry.dispose(); obstacle.material.dispose(); f.cleanup(); }
  });
  it('restores fluid geometry without overwriting the upstream renderer after it reclaims the same bowl', async () => {
    const f = await lfTundishTestFixture();
    try {
      const running = startLfTundish(initialLfTundishState(lfTundishBindingKey(f.transfer.receipt), 7), true);
      f.transfer.apply(advanceLfTundish(running, 48), true);
      f.process.apply({ ...f.received, epoch: f.received.epoch + 1 }, true);
      const position = f.process.receiverPool.position.clone(), scale = f.process.receiverPool.scale.clone();
      f.transfer.reset();
      expect(f.process.receiverPool.parent).toBe(f.process.group);
      expect(f.process.receiverPool.position.equals(position)).toBe(true);
      expect(f.process.receiverPool.scale.equals(scale)).toBe(true);
      expect(f.process.receiverPool.geometry.uuid).toBe(f.dock.receipt.pool.geometry_uuid);
      expect(f.transfer.observe().measured_volumes_m3.air).toBe(0);
    } finally { f.cleanup(); }
  });
  it('checks the real instanced factory walls and transport primitives as solids', async () => {
    const f = await lfTundishTestFixture(true);
    try {
      const state = startLfTundish(initialLfTundishState(lfTundishBindingKey(f.transfer.receipt), 7), true);
      for (const time of [0, 6.8, 7.4, 8, 13, 37, 38, 40, 41, 44, 48, 52.2, 56]) {
        const o = f.transfer.apply(advanceLfTundish(state, time), true);
        expect(o.collision_proof.valid).toBe(true);
        expect(o.collision_proof.continuous.intervals).toBe(15);
      }
    } finally { f.cleanup(); }
  });
});
