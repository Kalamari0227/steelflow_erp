import { AnimationMixer, Group, LoopOnce, Mesh, Vector3 } from 'three';
import type { Object3D } from 'three';
import { CastStrandGeometryError } from './castStrandDesign';

export function createCastStrandComparison(original: Object3D) {
  const clip = original.animations.find(candidate => candidate.name === 'CAST-SLAB.mold_oscillation');
  if (!clip || clip.tracks.length !== 1 || clip.tracks[0]?.name !== 'mold_oscillation.position' || clip.duration !== 3) throw new CastStrandGeometryError('실제 원본 몰드 진동 clip 필요');
  const group = new Group(), model = original.clone(true); group.name = 'castStrandOriginalAnimationComparison';
  group.userData = { annotation: true, routeSceneKind: 'annotation', authority: 'original_animation_comparison' }; model.userData = { annotation: true, original_root_uuid: original.uuid };
  model.position.x += 14; model.traverse(object => { if (object instanceof Mesh) object.visible = !object.name.startsWith('axis_') && !object.name.endsWith('_contact'); });
  group.add(model); group.visible = false;
  const mold = model.getObjectByName('mold_oscillation'); if (!mold) throw new CastStrandGeometryError('원본 비교용 몰드 노드 필요');
  const mixer = new AnimationMixer(model), action = mixer.clipAction(clip); action.setLoop(LoopOnce, 1); action.clampWhenFinished = true;
  const sample = (time: number, visible: boolean) => {
    action.reset().play(); mixer.setTime(Math.max(0, Math.min(3, time))); model.updateWorldMatrix(true, true); group.visible = visible;
    return { authority: 'original_animation_comparison', clip: clip.name, source_duration_s: clip.duration, time_s: time, source_root_uuid: original.uuid, display_root_uuid: model.uuid,
      physical_state_unchanged: true, no_material_copy: true, mold_position_m: mold.getWorldPosition(new Vector3()).toArray(), mold_matrix: mold.matrixWorld.toArray(), original_plumbing_visible: true, original_rest_comparison_offset_x_m: 14 };
  };
  sample(0, false);
  return { group, model, sample, dispose: () => { mixer.stopAllAction(); mixer.uncacheRoot(model); group.removeFromParent(); } };
}
