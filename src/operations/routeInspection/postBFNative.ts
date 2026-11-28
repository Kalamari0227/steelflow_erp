import { AnimationMixer, LoopOnce, Quaternion, Vector3 } from 'three';
import type { AnimationClip, Group, Object3D } from 'three';
import { TransferSourceError } from './chargeTransferSource';

export function observePostBFNode(node: Object3D) {
  node.updateWorldMatrix(true, false);
  return { node_id: node.name, uuid: node.uuid, position_m: node.getWorldPosition(new Vector3()).toArray(), quaternion_xyzw: node.getWorldQuaternion(new Quaternion()).toArray(), world_matrix: node.matrixWorld.toArray(), visible: node.visible };
}

export function createPostBFNativeTap(bf: Group, clips: readonly AnimationClip[], clipName: string) {
  const clip = clips.find(row => row.name === clipName), control = bf.getObjectByName('tap_control');
  const arm = bf.getObjectByName('tap_drill_arm'), runner = bf.getObjectByName('tap_race');
  if (!clip || !control || !arm || !runner) throw new TransferSourceError('invalid', 'BF 원본 출선 드릴·러너·클립');
  const mixer = new AnimationMixer(bf), action = mixer.clipAction(clip);
  action.setLoop(LoopOnce, 1); action.clampWhenFinished = true;
  return {
    sample: (timeS: number) => {
      action.reset().play(); mixer.setTime(Math.max(0, Math.min(clip.duration, timeS))); bf.updateMatrixWorld(true);
      return { clip_name: clip.name, clip_time_s: action.time, clip_duration_s: clip.duration, control: observePostBFNode(control), arm: observePostBFNode(arm), runner: observePostBFNode(runner), liquid_motion: false };
    },
    dispose: () => { mixer.stopAllAction(); mixer.uncacheRoot(bf); },
  };
}
