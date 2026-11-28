import * as THREE from 'three';
import { z } from 'zod';

const v3 = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const artifact = z.object({ path: z.string(), sha256: z.string().regex(/^[a-f0-9]{64}$/) });
export const legacyOwners = ['STS-HR-02', 'STS-HR-03', 'STS-PLATE-02', 'STS-PLATE-03'] as const;
export const legacyManifestSchema = z.object({ assets: z.array(z.object({
  id: z.string(), variant: z.string(), placement_ids: z.array(z.string()), source: z.object({ artifact }),
  lods: z.array(z.object({ level: z.number().int(), artifact })),
  moving_parts: z.array(z.object({ id: z.string(), node_id: z.string(), function: z.string(), role: z.string(),
    motion: z.enum(['rotation', 'translation']), axis: v3, pivot_m: v3,
    range: z.object({ min: z.number().finite(), max: z.number().finite(), rest: z.number().finite(), unit: z.enum(['m', 'rad']) }),
    binding: z.object({ type: z.literal('clip'), clip_id: z.string(), phase: z.string(), pause: z.string(), fault: z.string() }).passthrough(),
  })).max(3),
  fixed_parts: z.array(z.object({ id: z.string(), node_id: z.string(), function: z.string(), fixed_to_part_id: z.string(), binding: z.object({ type: z.string() }).passthrough() })),
})) });
export type LegacyContract = z.infer<typeof legacyManifestSchema>['assets'][number];
export const posePhases = ['source_start', 'source_mid_keyframe', 'source_end', 'held_end', 'reset_start'] as const;
type PosePhase = typeof posePhases[number];
type PoseFrame = { readonly clip: string; readonly phase: PosePhase; readonly column: number; readonly timeS: number; readonly envelope: THREE.Box3 };
export type PoseVisual = { readonly views: readonly { readonly direction: string; readonly imageSha256: string; readonly changedFromSourceStartPixels: number; readonly visiblePixels: number; readonly cameraMatrixWorld: readonly number[]; readonly projectionMatrix: readonly number[] }[] };
const tolerance = 2e-5;
function ensure(ok: unknown, message: string): asserts ok { if (!ok) throw new Error(message); }
function allMatrices(root: THREE.Object3D) {
  root.updateMatrixWorld(true);
  const rows: { id: string; local: number[]; world: number[] }[] = [];
  root.traverse(n => rows.push({ id: n.uuid, local: n.matrix.toArray(), world: n.matrixWorld.toArray() }));
  return rows;
}
function drift(a: ReturnType<typeof allMatrices>, b: ReturnType<typeof allMatrices>) {
  ensure(a.length === b.length && a.every((n, i) => n.id === b[i]?.id), 'scene changed during authored sample');
  return Math.max(0, ...a.flatMap((n, i) => [...n.local.map((v, j) => Math.abs(v - (b[i]?.local[j] ?? Infinity))), ...n.world.map((v, j) => Math.abs(v - (b[i]?.world[j] ?? Infinity)))]));
}
function hardware(root: THREE.Object3D, contract: LegacyContract) {
  root.updateMatrixWorld(true);
  return [...contract.moving_parts, ...contract.fixed_parts].map(part => {
    const node = root.getObjectByName(part.node_id); ensure(node, `missing original hardware: ${part.node_id}`);
    return { node_id: part.node_id, parent: node.parent?.name ?? null, position: node.position.toArray(), quaternion: node.quaternion.toArray(), localMatrix: node.matrix.toArray(), worldMatrix: node.matrixWorld.toArray(),
      bounds: { min: new THREE.Box3().setFromObject(node).min.toArray(), max: new THREE.Box3().setFromObject(node).max.toArray() } };
  });
}
type PoseSnapshot = { readonly phase: PosePhase; readonly timeS: number; readonly actualActionTimeS: number; readonly actionPaused: boolean; readonly sourceKeyframe: boolean; readonly nodes: ReturnType<typeof hardware>; readonly holdDrift: number | null; readonly visual: PoseVisual | null; readonly loadedHardwareState: string; readonly materialContact: null; readonly operationalAcceptance: false };

/** Original clips only. No actor, material, source travel, state activation, or sequencing is generated. */
export async function inspectAuthoredClips(root: THREE.Object3D, clips: readonly THREE.AnimationClip[], contract: LegacyContract, onPose?: (frame: PoseFrame) => Promise<PoseVisual>) {
  ensure(clips.length === contract.moving_parts.length && clips.every(c => contract.moving_parts.some(p => p.binding.clip_id === c.name)), 'exact original clip set required');
  const decodedRest = allMatrices(root), baselineHardware = hardware(root, contract), records = [];
  for (const clip of clips) {
    const part = contract.moving_parts.find(p => p.binding.clip_id === clip.name); ensure(part, 'unmapped original clip');
    const target = root.getObjectByName(part.node_id); ensure(target, 'missing clip target');
    ensure(clip.tracks.length > 0 && clip.tracks.every(t => t.name.startsWith(target.name + '.') && t.name.endsWith(part.motion === 'translation' ? '.position' : '.quaternion')), 'unexpected authored clip channel');
    ensure(Math.abs(new THREE.Vector3(...part.axis).length() - 1) < tolerance, 'source axis must be normalized');
    const keyTimes = [...new Set(clip.tracks.flatMap(t => Array.from(t.times)))].sort((a, b) => a - b);
    const start = keyTimes[0], middle = keyTimes[Math.floor(keyTimes.length / 2)], end = keyTimes.at(-1);
    ensure(start === 0 && middle !== undefined && end !== undefined && end === clip.duration && keyTimes.length >= 3 && keyTimes.length <= 256, 'bounded original keyframe timeline required');
    const sampleTimes = [...new Set([...keyTimes, ...keyTimes.slice(1).map((t, i) => (t + (keyTimes[i] ?? 0)) / 2)])].sort((a, b) => a - b);
    const mixer = new THREE.AnimationMixer(root), action = mixer.clipAction(clip);
    action.setLoop(THREE.LoopOnce, 1); action.clampWhenFinished = true;
    const restPosition = target.position.clone(), restRotation = target.quaternion.clone().normalize(), axis = new THREE.Vector3(...part.axis);
    const seek = (time: number) => { action.reset().play(); mixer.setTime(time); root.updateMatrixWorld(true); };
    const envelope = new THREE.Box3(), rangeSamples = [];
    try {
      for (const timeS of sampleTimes) {
        seek(timeS); envelope.union(new THREE.Box3().setFromObject(root));
        const displacement = target.position.clone().sub(restPosition), relative = target.quaternion.clone().normalize().multiply(restRotation.clone().invert()).normalize();
        if (relative.w < 0) relative.set(-relative.x, -relative.y, -relative.z, -relative.w);
        const qVector = new THREE.Vector3(relative.x, relative.y, relative.z);
        const scalar = part.range.rest + (part.motion === 'translation' ? displacement.dot(axis) : 2 * Math.atan2(qVector.dot(axis), relative.w));
        const offAxis = part.motion === 'translation' ? displacement.clone().cross(axis).length() : qVector.clone().cross(axis).length();
        const stationaryChannelError = part.motion === 'translation' ? target.quaternion.clone().normalize().angleTo(restRotation) : displacement.length();
        rangeSamples.push({ timeS, sourceKeyframe: keyTimes.includes(timeS), scalarAlongDeclaredSignedAxis: scalar, displacementM: displacement.toArray(), relativeQuaternion: relative.toArray(), offAxis, stationaryChannelError });
      }
      const min = Math.min(...rangeSamples.map(s => s.scalarAlongDeclaredSignedAxis)), max = Math.max(...rangeSamples.map(s => s.scalarAlongDeclaredSignedAxis));
      const rangeMatches = Math.abs(min - part.range.min) < tolerance && Math.abs(max - part.range.max) < tolerance && rangeSamples.every(s => s.offAxis < tolerance && s.stationaryChannelError < tolerance);
      const snapshots: PoseSnapshot[] = [];
      for (const [column, phase] of posePhases.entries()) {
        const timeS = phase === 'source_start' || phase === 'reset_start' ? start : phase === 'source_mid_keyframe' ? middle : end;
        seek(timeS);
        let holdDrift: number | null = null;
        if (phase === 'held_end') {
          const before = allMatrices(root); action.paused = true;
          mixer.update(clip.duration / 2); mixer.update(clip.duration);
          holdDrift = drift(before, allMatrices(root));
        }
        const visual = onPose ? await onPose({ clip: clip.name, phase, column, timeS, envelope }) : null;
        snapshots.push({ phase, timeS, actualActionTimeS: action.time, actionPaused: action.paused, sourceKeyframe: keyTimes.includes(timeS), nodes: hardware(root, contract), holdDrift, visual,
          loadedHardwareState: 'unobserved', materialContact: null, operationalAcceptance: false });
      }
      const resetDrift = drift(decodedRest, allMatrices(root));
      action.stop(); mixer.stopAllAction(); root.updateMatrixWorld(true);
      const stopRestoreDrift = drift(decodedRest, allMatrices(root));
      const values = rangeSamples.map(s => s.scalarAlongDeclaredSignedAxis);
      const rises = values.some((v, i) => i > 0 && v - (values[i - 1] ?? v) > tolerance), falls = values.some((v, i) => i > 0 && v - (values[i - 1] ?? v) < -tolerance);
      const fixedParts = contract.fixed_parts.map(fixed => {
        const base = baselineHardware.find(h => h.node_id === fixed.node_id); ensure(base, 'fixed source node missing');
        const samples = snapshots.flatMap(s => s.nodes.filter(n => n.node_id === fixed.node_id));
        return { ...fixed, independentClip: clips.some(c => c.tracks.some(t => t.name.startsWith(fixed.node_id + '.'))),
          maxLocalDrift: Math.max(0, ...samples.flatMap(n => n.localMatrix.map((v, i) => Math.abs(v - (base.localMatrix[i] ?? Infinity))))),
          maxInheritedWorldDrift: Math.max(0, ...samples.flatMap(n => n.worldMatrix.map((v, i) => Math.abs(v - (base.worldMatrix[i] ?? Infinity))))), stateActivationObserved: false };
      });
      const unrelatedLocalDrift = Math.max(0, ...snapshots.flatMap(s => s.nodes.filter(n => n.node_id !== part.node_id).flatMap(n => {
        const base = baselineHardware.find(b => b.node_id === n.node_id); ensure(base, 'unrelated source node missing');
        return n.localMatrix.map((v, i) => Math.abs(v - (base.localMatrix[i] ?? Infinity)));
      })));
      records.push({ name: clip.name, part, durationS: clip.duration, keyTimes, tracks: clip.tracks.map(t => ({ name: t.name, times: Array.from(t.times), values: Array.from(t.values), interpolation: t.getInterpolation() })),
        rangeSamples, measuredRange: { min, max, unit: part.range.unit, axis: part.axis }, rangeMatches, nonMonotonic: rises && falls, snapshots, fixedParts, unrelatedLocalDrift, resetDrift, stopRestoreDrift,
        authoredMotionObserved: rangeMatches && unrelatedLocalDrift < tolerance && snapshots.every(s => s.holdDrift === null || s.holdDrift < tolerance) && resetDrift < tolerance && stopRestoreDrift < tolerance,
        scope: 'independent_exported_clip_source_keyframes', sourceSequenceObserved: false, fullCycleObserved: false, operationalAcceptance: false });
    } finally { mixer.stopAllAction(); mixer.uncacheRoot(root); }
  }
  return { clips: records, authoredMotionObserved: records.length > 0 && records.every(r => r.authoredMotionObserved), decodedRestRestoreDrift: drift(decodedRest, allMatrices(root)), hardwareActivationObserved: false, fullCycleObserved: false, operationalAcceptance: false };
}
