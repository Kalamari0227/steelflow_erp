import { AnimationMixer, LoopOnce, Mesh, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { refiningFixture } from './lfRefiningTestFixture';
import { lfRefiningAdmissionReady, lfRefiningBindingKey } from './lfRefiningBinding';
import { advanceLfRefining, initialLfRefiningState, startLfRefining } from './lfRefiningState';

it('uses the original electrode track while all six owned sample matrices and static LF objects stay in place', async () => {
  const f = await refiningFixture(), parts = [...f.process.hardware.bowlMeshes, f.process.receiverPool];
  const pins = parts.map(mesh => ({ mesh, geometry: mesh.geometry, material: mesh.material, parent: mesh.parent, matrix: mesh.matrixWorld.clone() }));
  const clone = f.lf.clone(), clip = f.lfAnimations[0]; if (!clip) throw new Error('Original source clip required');
  const mixer = new AnimationMixer(clone), action = mixer.clipAction(clip); action.setLoop(LoopOnce, 1); action.clampWhenFinished = true;
  const running = startLfRefining(initialLfRefiningState(lfRefiningBindingKey(f.layer.receipt)), true);
  try {
    for (const elapsed of [0, .4, .75, 1.5, 3, 6.5, 7.5, 8.25, 9, 11]) {
      const state = advanceLfRefining(running, elapsed), o = f.layer.apply(state, true);
      action.reset().play(); mixer.setTime(o.native.clip_time_s); clone.updateWorldMatrix(true, true);
      const expected = clone.getObjectByName('electrode_lift')?.getWorldPosition(new Vector3());
      expect(o.native.electrode.position_m).toEqual(expected?.toArray());
      expect(o.native.preserved).toBe(true); expect(o.in_place_preserved).toBe(true);
      expect(o.material.volume_m3).toBeCloseTo(8e-6, 12); expect(o.material.form).toBe('LIQUID_STEEL');
      expect(o.current_owner).toBe('first_ladle_lf'); expect(o.quantities).toEqual({ lf: 1, transit: 0, cast: 0 });
      expect(o.native.sample_contact_claimed).toBe(false);
      for (const pin of pins) { expect(pin.mesh.matrixWorld.equals(pin.matrix)).toBe(true); expect(pin.mesh.parent).toBe(pin.parent); expect(pin.mesh.geometry).toBe(pin.geometry); expect(pin.mesh.material).toBe(pin.material); }
      expect(f.dock.apply(f.lfState, true).docking_verified).toBe(true);
    }
    expect(f.layer.observe().completion_verified).toBe(true);
    const initialParent = f.process.receiverPool.parent, atDock = f.process.receiverPool.matrixWorld.clone();
    f.layer.reset(); expect(f.process.receiverPool.parent).toBe(initialParent); expect(f.process.receiverPool.matrixWorld.equals(atDock)).toBe(true);
    expect(f.motion.observe().clip_time_s).toBe(0);
  } finally { mixer.stopAllAction(); mixer.uncacheRoot(clone); f.cleanup(); }
});

it('rejects stale docking, damaged contacts, altered geometry and off-axis native or sample movement', async () => {
  const f = await refiningFixture();
  const admission = { ready: true, bofState: f.received, bofReceipt: f.process.receipt, lfState: f.lfState, lfReceipt: f.dock.receipt, receipt: f.layer.receipt };
  try {
    expect(lfRefiningAdmissionReady(admission)).toBe(true);
    expect(lfRefiningAdmissionReady({ ...admission, lfState: { ...f.lfState, epoch: f.lfState.epoch + 1 } })).toBe(false);
    expect(lfRefiningAdmissionReady({ ...admission, lfState: { ...f.lfState, status: 'paused' } })).toBe(false);
    expect(lfRefiningAdmissionReady({ ...admission, lfState: { ...f.lfState, elapsed_s: 0 } })).toBe(false);
    for (const epoch of [-1, NaN, Infinity, 1.5]) expect(lfRefiningAdmissionReady({ ...admission, lfState: { ...f.lfState, epoch }, receipt: { ...f.layer.receipt, lf_epoch: epoch } })).toBe(false);
    expect(lfRefiningAdmissionReady({ ...admission, receipt: { ...f.layer.receipt, docking_verified: false } })).toBe(false);
    expect(lfRefiningAdmissionReady({ ...admission, receipt: { ...f.layer.receipt, parts: f.layer.receipt.parts.slice(1) } })).toBe(false);
    const running = startLfRefining(initialLfRefiningState(lfRefiningBindingKey(f.layer.receipt)), true);
    f.layer.apply(running, true);
    const electrode = f.lf.getObjectByName('electrode_lift'); if (!electrode) throw new Error('Actual electrode required');
    electrode.position.x += .01;
    expect(() => f.layer.apply(running, true)).toThrow(); electrode.position.x -= .01;
    const roof = f.lf.getObjectByName('refining_roof'); if (!(roof instanceof Mesh)) throw new Error('Original fixed roof required');
    roof.position.y += .01; expect(() => f.layer.apply(running, true)).toThrow(); roof.position.y -= .01;
    f.process.receiverPool.position.x += .001; expect(() => f.layer.apply(running, true)).toThrow();
  } finally { f.cleanup(); }
});
