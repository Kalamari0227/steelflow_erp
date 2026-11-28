import { Matrix4, Mesh, Quaternion, Vector3 } from 'three';
import type { Object3D } from 'three';
import { CastStrandGeometryError } from './castStrandDesign';

// Only the selected source roll's exact expected pose is permitted. Other
// originals and all geometry/material/attribute checks retain their own pins.
const motion = new WeakMap<Mesh, { readonly rest: Matrix4; readonly expected: Matrix4 }>();
export function castStrandMatrixPreserved(mesh: Mesh, rest: Matrix4) {
  const lease = motion.get(mesh);
  return mesh.matrixWorld.equals(rest) || Boolean(lease && lease.rest.equals(rest) && mesh.matrixWorld.equals(lease.expected));
}
export function castStrandMotionExpected(mesh: Mesh, matrix: Matrix4) {
  const lease = motion.get(mesh);
  return Boolean(lease && matrix.equals(lease.expected));
}
export function createCastStrandNative(roll: Object3D) {
  roll.updateWorldMatrix(true, true);
  const initial = { position: roll.position.clone(), quaternion: roll.quaternion.clone(), scale: roll.scale.clone(), parent: roll.parent };
  const meshes: Mesh[] = []; roll.traverse(object => { if (object instanceof Mesh) meshes.push(object); });
  const pins = meshes.map(mesh => ({ mesh, rest: mesh.matrixWorld.clone(), expected: mesh.matrixWorld.clone(), parent: mesh.parent, geometry: mesh.geometry, material: mesh.material }));
  let expectedQuaternion = roll.quaternion.clone(), active = false;
  const assert = () => {
    roll.updateWorldMatrix(true, true);
    if (roll.parent !== initial.parent || !roll.position.equals(initial.position) || !roll.scale.equals(initial.scale) || !roll.quaternion.equals(expectedQuaternion)
      || pins.some(pin => pin.mesh.parent !== pin.parent || pin.mesh.geometry !== pin.geometry || pin.mesh.material !== pin.material || !pin.mesh.matrixWorld.equals(pin.expected))) throw new CastStrandGeometryError('선택 원본 롤의 예상 축·자세·기하가 변경되었습니다.');
  };
  const apply = (angle: number) => {
    assert();
    roll.quaternion.copy(initial.quaternion).multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), angle)); expectedQuaternion = roll.quaternion.clone();
    roll.updateWorldMatrix(true, true); active = true;
    for (const pin of pins) { pin.expected.copy(pin.mesh.matrixWorld); motion.set(pin.mesh, pin); }
  };
  const restore = () => {
    if (active) { assert(); roll.quaternion.copy(initial.quaternion); expectedQuaternion = initial.quaternion.clone(); roll.updateWorldMatrix(true, true); }
    for (const pin of pins) { if (motion.get(pin.mesh) === pin) motion.delete(pin.mesh); pin.expected.copy(pin.mesh.matrixWorld); }
    active = false;
  };
  return { apply, assert, restore, meshes, initial_quaternion: initial.quaternion.toArray() };
}
