import { useEffect, useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { getRootState, useFrame, useThree } from '@react-three/fiber';
import { Matrix4, Mesh, MeshStandardMaterial, Quaternion, Vector3 } from 'three';
import type { Object3D } from 'three';
import type { AssetEntity } from '../../../src/operations/scene/assets/registry';
import { nearestSurface, connectedComponents, rigidMaterialClearance } from '../hot-rolling/surface';
import type { carbonSample } from './carbon-samples';
import type { InspectorTime } from './carbon-clock';
import { requireCarbonStyleLease, surfaceEvidence } from './carbon-surfaces';
import type { CarbonPresentation, CarbonStyleLease, CarbonStyleStamp } from './carbon-surfaces';

export type CarbonFailure = { code: string; reference: string; observed: unknown };
export type CarbonLog = { latest: CarbonObservation | null; stream: CarbonObservation[]; events: unknown[]; dropped: number; failure: CarbonFailure | null };
export type CarbonObservation = ReturnType<typeof measure>;
export function createCarbonLog(): CarbonLog { return { latest: null, stream: [], events: [], dropped: 0, failure: null }; }
function visible(node: Object3D) { for (let n: Object3D | null = node; n; n = n.parent) if (!n.visible) return false; return true; }
function digest(values: ArrayLike<number>) {
  let hash = 2166136261;
  const bits = new DataView(new ArrayBuffer(8));
  for (let i = 0; i < values.length; i++) { bits.setFloat64(0, values[i] ?? NaN); hash = Math.imul(hash ^ bits.getUint32(0), 16777619); hash = Math.imul(hash ^ bits.getUint32(4), 16777619); }
  return (hash >>> 0).toString(16).padStart(8, '0');
}
function surface(root: Object3D, point: Vector3, orientation: 'any' | 'up' | 'down' = 'any'): ReturnType<typeof nearestSurface> {
  let result: ReturnType<typeof nearestSurface> = null;
  root.traverse(node => {
    if (!(node instanceof Mesh) || !visible(node) || node.name.startsWith('axis_')) return;
    if (!node.geometry.boundingBox) node.geometry.computeBoundingBox();
    if ((node.geometry.boundingBox?.clone().applyMatrix4(node.matrixWorld).distanceToPoint(point) ?? Infinity) > .03) return;
    const hit = nearestSurface(node, point, orientation);
    if (hit && (!result || hit.distance < result.distance)) result = hit;
  });
  return result;
}
function measure(entity: AssetEntity, material: Mesh, carriers: readonly Object3D[], sample: ReturnType<typeof carbonSample>, time: InspectorTime, angle: string, stamp: CarbonStyleStamp) {
  const measurementStartedWallMs = performance.now();
  const { pose, envelope } = sample.value, point = new Vector3(...pose.contact_m);
  const machineHits = [surface(entity.root, point), ...carriers.map(carrier => surface(carrier, point))].filter(hit => hit !== null).sort((a, b) => a.distance - b.distance);
  const machine = machineHits[0] ?? null, materialHit = nearestSurface(material, point);
  const contacts = [{ primitive: machine?.meshName ?? 'missing machine/carrier supporting triangle', machineDistanceM: machine?.distance ?? null, materialDistanceM: materialHit?.distance ?? null }];
  if (entity.asset.kind === 'ladle_furnace') {
    const supporting = entity.sockets().find(socket => socket.id === 'support');
    const hit = supporting && carriers[0] ? surface(carriers[0], new Vector3(...supporting.position)) : null;
    contacts.push({ primitive: hit?.meshName ?? 'missing LF carrier-to-machine supporting triangle', machineDistanceM: hit?.distance ?? null, materialDistanceM: hit?.distance ?? null });
  }
  if (sample.type === 'hot' && sample.value.internalProjection) for (const witness of sample.value.internalProjection.witnesses) {
    const roller = entity.asset.internal_feeds?.[0]?.rollers.find(row => row.part_id === witness.part_id), node = roller && entity.nodes.get(roller.surface_node_id);
    const p = new Vector3(...witness.position_m), machine = node instanceof Mesh && visible(node) ? nearestSurface(node, p, 'up') : null, body = nearestSurface(material, p, 'down');
    contacts.push({ primitive: roller?.surface_node_id ?? `missing feed barrel ${witness.part_id}`, machineDistanceM: machine?.distance ?? null, materialDistanceM: body?.distance ?? null });
  }
  const positions = material.geometry.getAttribute('position'), inverse = entity.root.matrixWorld.clone().invert();
  const materialShape = { vertices: positions.count, positionHash: digest(positions.array), indexHash: digest(material.geometry.index?.array ?? []),
    components: ['coiler', 'laying_head'].includes(entity.asset.kind) ? connectedComponents(material) : null,
    points: [...new Set([0, Math.floor(positions.count / 2), positions.count - 1])].map(i => {
      const local = new Vector3().fromBufferAttribute(positions, i), world = local.clone().applyMatrix4(material.matrixWorld);
      return { local: local.toArray(), world: world.toArray(), relativeToMachine: world.clone().applyMatrix4(inverse).toArray() };
    }) };
  const parts = entity.asset.moving_parts.map(part => {
    const node = entity.nodes.get(part.node_id), rest = entity.asset.nodes.find(n => n.id === part.node_id), binding = part.binding;
    const driver = binding.type === 'mechanical_follower' ? entity.asset.moving_parts.find(p => p.id === binding.driver_part_id) : part;
    const channel = pose.channels.find(c => c.function_id === driver?.function);
    if (!node || !rest || !driver || !channel) throw new Error(`carbon:pivot: ${part.id}`);
    const delta = (channel.value - driver.range.rest) * (binding.type === 'mechanical_follower' ? binding.ratio : 1);
    const position = new Vector3(...rest.transform.position_m), rotation = new Quaternion(...rest.transform.rotation_xyzw);
    if (part.motion === 'rotation') {
      const turn = new Quaternion().setFromAxisAngle(new Vector3(...part.axis), delta), pivot = new Vector3(...part.pivot_m);
      position.sub(pivot).applyQuaternion(turn).add(pivot); rotation.premultiply(turn);
    } else position.addScaledVector(new Vector3(...part.axis), delta);
    const expected = new Matrix4().compose(position, rotation, new Vector3(1, 1, 1));
    if (node.parent) expected.premultiply(node.parent.matrixWorld);
    return { id: part.id, matrix: node.matrixWorld.toArray(), expected: expected.toArray() };
  });
  let triangles = 0;
  const surfaces = new Map<string, ReturnType<typeof surfaceEvidence>>();
  entity.root.traverse(node => {
    if (!(node instanceof Mesh)) return;
    triangles += (node.geometry.index?.count ?? node.geometry.getAttribute('position').count) / 3;
    for (const value of Array.isArray(node.material) ? node.material : [node.material]) {
      if (!(value instanceof MeshStandardMaterial)) throw new Error(`carbon:material_role: ${node.name}`);
      if (value.userData.carbonStyleGeneration !== stamp.generation || value.userData.carbonStyleScene !== stamp.sceneUuid) throw new Error(`carbon:style_generation: ${node.name}`);
      const id = String(value.userData.semantic_id);
      surfaces.set(id,surfaceEvidence(value));
    }
  });
  const clearance = sample.type === 'hot' && sample.value.internalProjection && Math.round(sample.value.frame.progress * 64) % 8 === 0 ? rigidMaterialClearance(entity.root, material) : null;
  const measurementFinishedWallMs = performance.now();
  return { measurement: { startedWallMs: measurementStartedWallMs, finishedWallMs: measurementFinishedWallMs, elapsedMs: measurementFinishedWallMs - measurementStartedWallMs }, lease: stamp, assetId: entity.asset.id, variant: entity.asset.variant, identity: entity.key, lod: entity.level, triangles, angle, mode: time.mode,
    sampledWallMs: performance.now(), clockElapsedMs: time.elapsedMs, durationMs: time.durationMs, index: Math.round(sample.value.frame.progress * 64), cycle: time.cycle,
    confirmedFamilySimMs: envelope.confirmed_sim_ms, familyFrozenProgress: envelope.frozen_progress,
    channels: pose.channels.map(c => ({ function: c.function_id, value: c.value })),
    exactHeld: envelope.channels.every(c => c.start_value === c.end_value && pose.channels.find(p => p.function_id === c.function_id)?.value === c.start_value),
    parts, fixed: entity.asset.fixed_parts.map(p => ({ id: p.id, matrix: entity.nodes.get(p.node_id)?.matrixWorld.toArray(), state: entity.nodes.get(p.node_id)?.userData.operationalState ?? null })),
    sockets: entity.sockets(), contacts, surfaces: [...surfaces.values()], selected: entity.root.userData.selected === true,
    material: { id: String(material.userData.materialId), attachment: String(material.userData.attachmentId), version: String(material.userData.versionId),
      form: String(material.userData.form ?? pose.material.form), matrix: material.matrixWorld.toArray(), relativeToMachine: inverse.clone().multiply(material.matrixWorld).toArray(), shape: materialShape },
    clearance: clearance ? { testedTriangles: clearance.testedTriangles, hits: clearance.hits.slice(0, 4), hitCount: clearance.hits.length } : null,
    continuousSupport: sample.type === 'hot' ? sample.value.continuousSupport : null,
    scope: 'family_authorized_synthetic_inspector', qualification: 'illustrative_family_candidate' };
}
export function CarbonObservationProbe({ entity, sample, time, angle, log, onFailure, presentation, displayGroup, styleLease, onPresented }: {
  entity: AssetEntity; sample: ReturnType<typeof carbonSample>; time: InspectorTime; angle: string; log: CarbonLog; onFailure: (failure: CarbonFailure) => void;
  presentation: RefObject<CarbonPresentation>; displayGroup: RefObject<Object3D | null>; styleLease: CarbonStyleLease; onPresented: (generation: number) => void;
}) {
  const { camera, gl, scene, invalidate } = useThree();
  const readiness = useRef<{ lease: CarbonStyleLease; expiresAt: number } | null>(null);
  const publishFailure = (failure: CarbonFailure) => {
    if (presentation.current.generation !== styleLease.stamp.generation) return;
    log.failure = failure;
    if (/carbon:(material_role|stale_tokens|lease_identity|style_generation)/.test(JSON.stringify(failure))) {
      entity.root.visible = false; if (displayGroup.current) displayGroup.current.visible = false; presentation.current.phase = 'error'; log.latest = null; delete gl.domElement.dataset.carbonState;
    }
    queueMicrotask(() => {
      if (presentation.current.generation === styleLease.stamp.generation) onFailure(failure);
    });
  };
  const attachment = () => {
    const group = displayGroup.current;
    const state = group ? getRootState(group) : undefined;
    return !!group && state?.scene === scene && getRootState(entity.root) === state &&
      scene.getObjectByProperty('uuid', group.uuid) === group && group.getObjectByProperty('uuid', entity.root.uuid) === entity.root;
  };
  const ownerEvidence = () => ({
    entityKey: entity.key, expected: styleLease.stamp, phase: presentation.current.phase,
    displayGroup: displayGroup.current?.uuid ?? null, displayParent: displayGroup.current?.parent?.uuid ?? null,
    entityParent: entity.root.parent?.uuid ?? null, viewportScene: scene.uuid, attached: attachment(),
    deadlineMs: readiness.current?.expiresAt ?? null, observedWallMs: performance.now(),
  });
  useLayoutEffect(() => {
    if (presentation.current.generation !== styleLease.stamp.generation || ['error', 'disposed'].includes(presentation.current.phase)) return;
    // Child layout effects run before the parent host ref is assigned on first mount.
    // Only a frame after that commit can admit actual R3F/Three attachment.
    const ownedReadiness = { lease: styleLease, expiresAt: performance.now() + 2000 };
    readiness.current = ownedReadiness;
    const deadline = setTimeout(() => {
      if (readiness.current !== ownedReadiness || presentation.current.lease !== styleLease || presentation.current.generation !== styleLease.stamp.generation || presentation.current.phase !== 'styled') return;
      publishFailure({ code: 'carbon:lease_identity', reference: entity.asset.variant,
        observed: { message: 'display attachment/readiness deadline exceeded (2000 ms)', owner: ownerEvidence() } });
    }, 2000);
    invalidate();
    return () => {
      clearTimeout(deadline);
      if (readiness.current === ownedReadiness) readiness.current = null;
      if (presentation.current.lease === styleLease && presentation.current.generation === styleLease.stamp.generation && ['styled', 'ready'].includes(presentation.current.phase)) {
        entity.root.visible = false; if (displayGroup.current) displayGroup.current.visible = false; presentation.current.phase = 'loading'; log.latest = null; delete gl.domElement.dataset.carbonState;
      }
    };
  }, [entity, styleLease, presentation, displayGroup, onPresented, invalidate]);
  useEffect(() => {
    const body = entity.asset.collision_proxies.find(p => p.purpose === 'body'), target = new Vector3(...(body?.transform.position_m ?? [0, 2, 0]));
    const size = Math.max(...(body?.size_m ?? [10, 8, 6]));
    if (angle === 'close') { const id = entity.asset.moving_parts.find(p => p.binding.type !== 'mechanical_follower')?.node_id; if (id) entity.nodes.get(id)?.getWorldPosition(target); }
    const direction = angle === 'side' ? new Vector3(0, .55, 1.4) : angle === 'rear' ? new Vector3(-1, .65, -1.1) : new Vector3(1, .65, 1.1);
    camera.position.copy(target).addScaledVector(direction, size * (angle === 'close' ? .55 : 1.35)); camera.lookAt(target); camera.updateProjectionMatrix(); invalidate();
  }, [entity, angle, camera, invalidate]);
  useEffect(() => { invalidate(); }, [sample, time, invalidate]);
  useFrame(() => {
    if (presentation.current.generation !== styleLease.stamp.generation) return;
    if (!['styled', 'ready'].includes(presentation.current.phase)) { delete gl.domElement.dataset.carbonState; return; }
    if (log.failure) return;
    try {
      requireCarbonStyleLease(entity, styleLease, presentation.current);
      if (presentation.current.phase === 'styled' && (readiness.current?.lease !== styleLease || performance.now() >= readiness.current.expiresAt))
        throw new Error('carbon:lease_identity: display attachment/readiness deadline exceeded (2000 ms)');
      const group = displayGroup.current;
      if (!attachment() || !group) {
        if (presentation.current.phase === 'ready') throw new Error('carbon:lease_identity: displayed owner detached');
        entity.root.visible = false; if (group) group.visible = false;
        delete gl.domElement.dataset.carbonState; invalidate(); return;
      }
      let material: Mesh | undefined;
      const carriers: Object3D[] = [];
      group.traverse(node => {
        if (node instanceof Mesh && node.userData.poseMaterial === true) {
          if (material) throw new Error('carbon:lease_identity: multiple displayed materials');
          material = node;
        }
        if (node.userData.fixtureCarrier === true) carriers.push(node);
      });
      if (!material) {
        if (presentation.current.phase === 'ready') throw new Error('carbon:lease_identity: displayed material missing');
        entity.root.visible = false; group.visible = false; delete gl.domElement.dataset.carbonState; invalidate(); return;
      }
      const pose = sample.value.pose;
      if (material.userData.materialId !== pose.material.material_id || material.userData.versionId !== pose.material.material_version_id || material.userData.attachmentId !== pose.attachment_id)
        throw new Error('carbon:lease_identity: displayed material custody differs');
      if (presentation.current.phase === 'styled') {
        group.visible = true; entity.root.visible = true;
      }
      if (!visible(entity.root) || !visible(styleLease.scene) || !visible(material))
        throw new Error('carbon:lease_identity: ready tree is not displayed');
      entity.applyPose(pose); scene.updateMatrixWorld(true); camera.updateMatrixWorld(true);
      if (presentation.current.phase === 'styled') {
        presentation.current.phase = 'ready'; onPresented(styleLease.stamp.generation); invalidate();
      }
      const observed = measure(entity, material, carriers, sample, time, angle, styleLease.stamp), previous = log.latest;
      log.latest = observed;
      const changed = !previous || previous.cycle !== observed.cycle || previous.index !== observed.index || previous.mode !== observed.mode || previous.lod !== observed.lod || previous.angle !== observed.angle;
      const last = log.stream.at(-1), heldCount = log.stream.filter(row => row.cycle === observed.cycle && row.mode === observed.mode && row.index === observed.index && row.lod === observed.lod).length;
      if (changed || last && observed.sampledWallMs - last.sampledWallMs >= 100 && (observed.mode === 'running' || heldCount < 8)) {
        if (log.stream.length < 180) log.stream.push(observed); else log.dropped++;
      }
      if (!previous || previous.material.attachment !== observed.material.attachment || previous.material.version !== observed.material.version || previous.material.shape.positionHash !== observed.material.shape.positionHash || previous.material.matrix.some((v, i) => v !== observed.material.matrix[i])) {
        if (log.events.length < 100) log.events.push({ kind: 'observed_material_geometry_or_custody', sampledWallMs: observed.sampledWallMs, index: observed.index,
          attachment: observed.material.attachment, version: observed.material.version, positionHash: observed.material.shape.positionHash, materialMatrix: observed.material.matrix, previousIndex: previous?.index ?? null });
      }
      gl.domElement.dataset.carbonState = JSON.stringify(observed);
      const contact = observed.contacts.find(c => c.machineDistanceM === null || c.materialDistanceM === null || c.machineDistanceM > .01 || c.materialDistanceM > .01);
      const invalidPart = observed.parts.find(p => p.matrix.some((v, i) => Math.abs(v - (p.expected[i] ?? Infinity)) > 3e-5));
      let failure: CarbonFailure | null = contact ? { code: 'carbon:support', reference: `${entity.asset.variant}/LOD${entity.level}/sample${observed.index}/${contact.primitive}`, observed: contact } :
        invalidPart ? { code: 'carbon:pivot', reference: invalidPart.id, observed: invalidPart } :
        observed.clearance?.hitCount ? { code: 'carbon:clearance', reference: `${entity.asset.variant}/sample${observed.index}`, observed: observed.clearance } :
        observed.material.shape.components !== null && observed.material.shape.components !== 1 ? { code: 'carbon:material_components', reference: entity.asset.variant, observed: observed.material.shape.components } : null;
      if (!observed.exactHeld) failure = { code: 'carbon:held_scalar', reference: entity.asset.variant, observed: observed.channels };
      if (failure) publishFailure(failure);
    } catch (error) {
      const failure = { code: 'carbon:observation', reference: entity.asset.variant, observed: { message: error instanceof Error ? error.message : String(error), owner: ownerEvidence() } };
      publishFailure(failure);
    }
  });
  return null;
}
