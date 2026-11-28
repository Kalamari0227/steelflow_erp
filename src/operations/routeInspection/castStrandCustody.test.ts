import { BoxGeometry, Group, Mesh, MeshBasicMaterial } from 'three';
import { expect, it } from 'vitest';
import { castStrandFixture } from './castStrandTestFixture';
import { createCastStrandScene } from './castStrandScene';
import { castStrandBindingKey } from './castStrandBinding';
import { advanceCastStrand, initialCastStrandState, startCastStrand } from './castStrandState';
import { advanceCastMold, confirmCastMold, initialCastMoldState, startCastMold } from './castMoldState';
import { createLfTundishCollisionCheck } from './lfTundishGeometry';

it('refuses numerical completion without actual current received state and geometry', async () => {
  const f = await castStrandFixture();
  try {
    f.mold.apply({ ...f.receivedMold, stage: 'settle', status: 'verifying' }, true, 'receiver');
    expect(f.mold.observe().receipt_verified).toBe(true);
    expect(() => createCastStrandScene(f.mold, f.receivedMold, f.world)).toThrow(/실제 몰드/);
    f.mold.apply(f.receivedMold, true, 'receiver'); f.mold.receiver.scale.x *= .99;
    expect(() => createCastStrandScene(f.mold, f.receivedMold, f.world)).toThrow(/실제 몰드/);
  } finally { f.cleanup(); }
}, 120000);

it('rejects a real hidden 80um obstacle on the descent path even with material-looking metadata', async () => {
  const f = await castStrandFixture(), obstacle = new Mesh(new BoxGeometry(.08, .00008, .08), new MeshBasicMaterial());
  obstacle.name = 'hidden-strand-crossing'; obstacle.position.set(538.4502, 4.55, 10); obstacle.visible = false;
  obstacle.userData = { origin: 'NEW_DESIGN_LIQUID', source_sample_uuid: f.mold.receipt.source_sample_uuid }; f.world.add(obstacle); f.world.updateMatrixWorld(true);
  try { expect(() => createCastStrandScene(f.mold, f.receivedMold, f.world)).toThrow(/간섭.*hidden-strand-crossing/); }
  finally { obstacle.removeFromParent(); obstacle.geometry.dispose(); obstacle.material.dispose(); f.cleanup(); }
}, 120000);

it('keeps unexpected native transform changes outside the selected roll expected-matrix allowance', async () => {
  const f = await castStrandFixture(), layer = createCastStrandScene(f.mold, f.receivedMold, f.world); f.world.add(layer.group, layer.comparison);
  const running = startCastStrand(initialCastStrandState(castStrandBindingKey(layer.receipt), 10), true), roll = f.caster.getObjectByName('arc_roll_1_-1');
  if (!roll) throw new Error('Actual selected original roll required');
  const guard = createLfTundishCollisionCheck(roll, new Group(), [], f.mold.receiver), rest = roll.quaternion.clone();
  try {
    layer.apply(advanceCastStrand(running, 27), true, 'contact'); const expected = roll.position.clone(); roll.position.x += .0001;
    try {
      expect(() => layer.apply(advanceCastStrand(running, 28), true, 'contact')).toThrow(/原本|원본|예상/);
      expect(() => f.transfer.apply(f.receivedTundish, true)).toThrow(/기존 고정 형상 변경|원본 CAST 변경/);
    }
    finally { roll.position.copy(expected); f.world.updateMatrixWorld(true); }
    layer.apply(advanceCastStrand(running, 31), true, 'contact'); expect(() => guard.assertPreserved()).not.toThrow();
    expect(() => f.transfer.apply(f.receivedTundish, true)).not.toThrow();
    const staleCached = roll.quaternion.clone(); layer.reset(); roll.quaternion.copy(staleCached); f.world.updateMatrixWorld(true);
    try { expect(() => guard.assertPreserved()).toThrow(/기존 고정 형상 변경/); }
    finally { roll.quaternion.copy(rest); f.world.updateMatrixWorld(true); }
    expect(() => guard.assertPreserved()).not.toThrow(); expect(() => f.transfer.apply(f.receivedTundish, true)).not.toThrow();
  } finally { layer.dispose(); f.cleanup(); }
}, 120000);

it('preserves a fresh same-receiver replay when revoked child cleanup arrives after the new native roll claim', async () => {
  const f = await castStrandFixture(), old = createCastStrandScene(f.mold, f.receivedMold, f.world); f.world.add(old.group, old.comparison);
  try {
    const running = startCastStrand(initialCastStrandState(castStrandBindingKey(old.receipt), 10), true); old.apply(advanceCastStrand(running, 27), true, 'contact');
    const uuid = f.mold.receiver.uuid; f.mold.reset(); expect(f.mold.receiver.visible).toBe(false); expect(old.group.parent).toBeNull();
    expect(() => old.apply(advanceCastStrand(running, 28), true, 'contact')).toThrow(/소유권|binding/);
    const moldRun = startCastMold(initialCastMoldState(f.receivedMold.bindingKey, f.receivedMold.epoch + 1), true), pending = advanceCastMold(moldRun, 1000);
    const actual = f.mold.apply(pending, true, 'receiver'), received = confirmCastMold(pending, { bindingKey: pending.bindingKey, epoch: pending.epoch, received: actual.receipt_verified }); f.mold.apply(received, true, 'receiver');
    const fresh = createCastStrandScene(f.mold, received, f.world); f.world.add(fresh.group, fresh.comparison);
    try {
      const run = startCastStrand(initialCastStrandState(castStrandBindingKey(fresh.receipt), 11), true); fresh.apply(advanceCastStrand(run, 27), true, 'contact');
      const before = fresh.observe(); old.dispose(); const after = fresh.apply(advanceCastStrand(run, 28), true, 'contact');
      expect(after.material.mesh_uuid).toBe(uuid); expect(after.source_sample_uuid).toBe(before.source_sample_uuid); expect(after.support.native_contact.valid).toBe(true);
      expect(after.total_mesh_volume_m3).toBeCloseTo(8e-6, 12); expect(after.originals_preserved).toBe(true); expect(after.current_owner).toBe('native_supported_strand_sample');
    } finally { fresh.dispose(); }
  } finally { old.dispose(); f.cleanup(); }
}, 120000);
