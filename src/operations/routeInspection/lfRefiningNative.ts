import { AnimationMixer, LoopOnce, Matrix4, Mesh, Vector3 } from 'three';
import type { AnimationClip, Group, Object3D } from 'three';
import { FIRST_LADLE_LF_DESIGN } from './firstLadleLfDesign';
import { LF_REFINING_DESIGN as d, LfRefiningGeometryError } from './lfRefiningDesign';

const matrixEqual = (a: Matrix4, b: Matrix4) => a.elements.every((value, i) => Math.abs(value - (b.elements[i] ?? NaN)) <= 1e-9);
export function createLfRefiningNative(native: Group, animations: readonly AnimationClip[]) {
  const candidates = animations.filter(clip => clip.name === d.native_clip), clip = candidates[0], electrode = native.getObjectByName('electrode_lift');
  if (native.userData.sourceSha256 !== FIRST_LADLE_LF_DESIGN.source_lf_sha256 || candidates.length !== 1 || !clip || clip.duration !== d.native_duration_s || clip.tracks.length !== 1 || clip.tracks[0]?.name !== d.native_track || !electrode) throw new LfRefiningGeometryError('SHA 인증 원본 전극 track 필요');
  native.updateWorldMatrix(true, true);
  const descendants = new Set<Object3D>(); electrode.traverse(object => descendants.add(object));
  const pins: { readonly object: Object3D; readonly parent: Object3D | null; readonly local: Matrix4; readonly world: Matrix4; readonly geometry: Mesh['geometry'] | null; readonly material: Mesh['material'] | null }[] = [];
  native.traverse(object => pins.push({ object, parent: object.parent, local: object.matrix.clone(), world: object.matrixWorld.clone(), geometry: object instanceof Mesh ? object.geometry : null, material: object instanceof Mesh ? object.material : null }));
  const rest = electrode.position.clone(), restWorld = electrode.getWorldPosition(new Vector3()), restQuaternion = electrode.quaternion.clone(), restScale = electrode.scale.clone();
  let expectedLocal = electrode.matrix.clone(), displacement = new Vector3(), clipTime = 0;
  const mixer = new AnimationMixer(native), action = mixer.clipAction(clip); action.setLoop(LoopOnce, 1); action.clampWhenFinished = true;
  const preserved = () => {
    native.updateWorldMatrix(true, true);
    if (electrode.quaternion.angleTo(restQuaternion) > 1e-10 || electrode.scale.distanceTo(restScale) > 1e-10) return false;
    return pins.every(pin => pin.object.parent === pin.parent && (!(pin.object instanceof Mesh) || pin.object.geometry === pin.geometry && pin.object.material === pin.material) && matrixEqual(pin.object.matrix, pin.object === electrode ? expectedLocal : pin.local) && matrixEqual(pin.object.matrixWorld, descendants.has(pin.object) ? new Matrix4().makeTranslation(displacement.x, displacement.y, displacement.z).multiply(pin.world) : pin.world));
  };
  const apply = (time: number) => {
    if (!Number.isFinite(time) || time < 0 || time > clip.duration || !preserved()) throw new LfRefiningGeometryError('원본 전극·고정 기하/행렬 변경');
    action.reset().play(); mixer.setTime(time); native.updateWorldMatrix(true, true);
    const delta = electrode.position.clone().sub(rest);
    if (Math.abs(delta.x) > 1e-7 || Math.abs(delta.z) > 2e-7 || delta.y < -1e-6 || delta.y > d.native_stroke_m + 1e-6) throw new LfRefiningGeometryError('원본 +Y2.2m 허용축/범위 이탈');
    expectedLocal = electrode.matrix.clone(); displacement = electrode.getWorldPosition(new Vector3()).sub(restWorld); clipTime = time;
    if (!preserved()) throw new LfRefiningGeometryError('원본 전극 subtree 외 변경');
  };
  const reset = () => { mixer.stopAllAction(); electrode.position.copy(rest); expectedLocal = electrode.matrix.compose(rest, restQuaternion, restScale).clone(); displacement.set(0, 0, 0); clipTime = 0; native.updateWorldMatrix(true, true); };
  const observe = () => {
    native.updateWorldMatrix(true, true);
    return { uuid: native.uuid, sha256: FIRST_LADLE_LF_DESIGN.source_lf_sha256, clip: clip.name, track: d.native_track, clip_time_s: clipTime, stroke_m: d.native_stroke_m, preserved: preserved(), sample_contact_claimed: false,
      world_matrix: native.matrixWorld.toArray(), electrode: { uuid: electrode.uuid, name: electrode.name, local_matrix: electrode.matrix.toArray(), world_matrix: electrode.matrixWorld.toArray(), position_m: electrode.getWorldPosition(new Vector3()).toArray() },
      moving_meshes: pins.filter(pin => descendants.has(pin.object) && pin.object instanceof Mesh).map(pin => ({ name: pin.object.name, mesh_uuid: pin.object.uuid, local_matrix: pin.object.matrix.toArray(), world_matrix: pin.object.matrixWorld.toArray() })),
      static_objects: pins.filter(pin => !descendants.has(pin.object)).length,
    };
  };
  return { native, preserved, apply, reset, observe, dispose: () => { reset(); mixer.uncacheRoot(native); } };
}
export type LfRefiningNative = ReturnType<typeof createLfRefiningNative>;
