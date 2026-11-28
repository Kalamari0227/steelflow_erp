// @vitest-environment node
import { Box3, Mesh, Triangle, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { torpedoBofTestFixture } from './torpedoBofTestFixture';
import { advanceTorpedoBof, departTorpedoBof, setTorpedoBofGate } from './torpedoBofState';
import { createBofProcessScene } from './bofProcessScene';
import { initialBofProcessState } from './bofProcessState';
import { bofProcessBindingKey } from './bofProcessBinding';

it('keeps the whole gate stroke, drive, receiver and finite foundation supports outside every visible original triangle', async () => {
  const f = await torpedoBofTestFixture(), docked = advanceTorpedoBof(departTorpedoBof(f.ready, f.admission), 100), returned = advanceTorpedoBof(setTorpedoBofGate(docked, true, true), 100);
  f.apply(returned); const process = createBofProcessScene(f.transport, returned); f.world.add(process.group);
  try {
    process.apply(initialBofProcessState(bofProcessBindingKey(process.receipt)), true); f.world.updateMatrixWorld(true);
    const native: { readonly name: string; readonly triangle: Triangle }[] = [];
    f.bof.traverseVisible(object => {
      if (!(object instanceof Mesh)) return;
      const position = object.geometry.getAttribute('position'), index = object.geometry.index;
      for (let offset = 0; offset < (index?.count ?? position.count); offset += 3) {
        const [a, b, c] = [0, 1, 2].map(delta => new Vector3().fromBufferAttribute(position, index ? index.getX(offset + delta) : offset + delta).applyMatrix4(object.matrixWorld));
        if (a && b && c) native.push({ name: object.name, triangle: new Triangle(a, b, c) });
      }
    });
    const solids: Mesh[] = []; process.group.traverse(object => { if (object instanceof Mesh && object.userData.origin === 'NEW_DESIGN') solids.push(object); });
    const intersections: string[] = [];
    for (let step = 0; step <= 32; step++) {
      process.hardware.applyGate(step / 32); f.world.updateMatrixWorld(true);
      for (const mesh of solids) {
        const interior = new Box3().setFromObject(mesh).expandByScalar(-1e-7);
        for (const source of native) if (interior.intersectsTriangle(source.triangle)) intersections.push(`${step}:${mesh.name}/${source.name}`);
      }
    }
    expect(intersections).toEqual([]);
  } finally { process.dispose(); }
});

it('keeps actual gate triangles out of the actuator throughout all thirty-three stroke poses', async () => {
  const f = await torpedoBofTestFixture(), docked = advanceTorpedoBof(departTorpedoBof(f.ready, f.admission), 100), returned = advanceTorpedoBof(setTorpedoBofGate(docked, true, true), 100);
  f.apply(returned); const process = createBofProcessScene(f.transport, returned); f.world.add(process.group);
  try {
    process.apply(initialBofProcessState(bofProcessBindingKey(process.receipt)), true);
    const gate = process.hardware.gate, position = gate.geometry.getAttribute('position'), index = gate.geometry.index;
    const actuator = process.group.children.filter(mesh => mesh instanceof Mesh && /bofProcessActuator/.test(mesh.name)), intersections: string[] = [];
    const stand = process.group.getObjectByName('bofProcessActuatorStand');
    if (!(stand instanceof Mesh)) throw new Error('Actual actuator support required');
    for (let step = 0; step <= 32; step++) {
      process.hardware.applyGate(step / 32); f.world.updateMatrixWorld(true);
      const shaft = new Box3().setFromObject(process.hardware.shaft), plate = new Box3().setFromObject(gate), housing = new Box3().setFromObject(stand);
      expect(shaft.min.x).toBeCloseTo(plate.max.x, 9); expect(shaft.max.x).toBeLessThan(housing.max.x);
      expect(shaft.max.x).toBeGreaterThan(housing.min.x); expect(process.hardware.slot.containsBox(shaft)).toBe(true);
      for (const part of actuator) for (let offset = 0; offset < (index?.count ?? position.count); offset += 3) {
        const [a, b, c] = [0, 1, 2].map(delta => new Vector3().fromBufferAttribute(position, index ? index.getX(offset + delta) : offset + delta).applyMatrix4(gate.matrixWorld));
        if (a && b && c && new Box3().setFromObject(part).expandByScalar(-1e-8).intersectsTriangle(new Triangle(a, b, c))) intersections.push(`${step}/32:${part.name}:${offset / 3}`);
      }
    }
    expect(intersections).toEqual([]);
  } finally { process.dispose(); }
});
