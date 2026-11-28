import { AnimationMixer, LoopOnce, Quaternion, Vector3 } from 'three';
import type { AnimationClip, Group } from 'three';

export function createBFNativeGate(root: Group, clips: readonly AnimationClip[]) {
  const clip = clips.find(value => value.name === 'BF-A.charge_gate');
  const gate = root.getObjectByName('charge_gate');
  if (!clip || !gate) throw new Error('BF 원본 charge_gate 클립·노드가 없습니다.');
  const mixer = new AnimationMixer(root), action = mixer.clipAction(clip);
  action.setLoop(LoopOnce, 1); action.clampWhenFinished = true; action.play();
  return {
    sample: (timeS: number) => {
      action.reset(); action.play(); mixer.setTime(Math.max(0, Math.min(clip.duration, timeS))); root.updateMatrixWorld(true);
      return { time_s: action.time, mixer_time_s: mixer.time, name: clip.name, duration_s: clip.duration, mesh_uuid: gate.uuid, position_m: gate.getWorldPosition(new Vector3()).toArray(), quaternion_xyzw: gate.getWorldQuaternion(new Quaternion()).toArray(), world_matrix: gate.matrixWorld.toArray() };
    },
    dispose: () => { mixer.stopAllAction(); mixer.uncacheRoot(root); },
  };
}
