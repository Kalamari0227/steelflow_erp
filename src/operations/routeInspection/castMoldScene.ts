import { Box3, BoxGeometry, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, Plane, Raycaster, Vector3 } from 'three';
import type { Object3D } from 'three';
import type { LfTundishScene } from './lfTundishScene';
import type { LfTundishState } from './lfTundishState';
import { lfTundishBindingKey } from './lfTundishBinding';
import { castMoldAdmissionReady, castMoldBindingKey } from './castMoldBinding';
import type { CastMoldReceipt } from './castMoldBinding';
import { CAST_MOLD_DESIGN as d, CastMoldGeometryError } from './castMoldDesign';
import { buildCastMoldHardware } from './castMoldHardware';
import { createCastMoldGuard } from './castMoldGeometry';
import { resolveCastMoldSource } from './castMoldSource';
import { CAST_MOLD_DURATION_S, castMoldDeparture, castMoldFallTime, castMoldFlowY, initialCastMoldState, sampleCastMold } from './castMoldState';
import type { CastMoldState, CastMoldView } from './castMoldState';
import { lfTundishMeshFact, lfTundishMeshVolume } from './lfTundishGeometry';
import { disposeRouteGroup } from './routeScene';
import type { CastStrandCustody } from './castStrandCustody';

export function createCastMoldScene(upstream: LfTundishScene, state: LfTundishState, world: Object3D) {
  const previous = upstream.observe(), source = resolveCastMoldSource(world), pool = upstream.receiver;
  if (!previous.receipt_verified || previous.receipt_is_history || previous.status !== 'finished' || previous.stage !== 'received' || state.status !== 'finished' || state.stage !== 'received' || !upstream.moldSourceCurrent(state.bindingKey, state.epoch) || state.bindingKey !== lfTundishBindingKey(upstream.receipt) || state.epoch !== previous.epoch
    || previous.volumes.lf !== 0 || previous.volumes.ladle !== 0 || previous.volumes.air !== 0 || previous.volumes.tundish !== d.volume_m3 || previous.measured_volumes_m3.ladle !== 0 || previous.measured_volumes_m3.air !== 0
    || pool.uuid !== previous.receiver.pool.mesh_uuid || !pool.visible || Math.abs(lfTundishMeshVolume(pool) - d.volume_m3) > 1e-12) throw new CastMoldGeometryError('현재 턴디시의 실제 같은 8mL 수신 필요');
  const sample = previous.source_sample_uuid, hardware = buildCastMoldHardware(source.topHoleLoop), group = new Group(), comparison = new Group();
  group.name = 'castMoldSameLiquidTransfer'; group.add(hardware.group); comparison.name = 'castMoldSourceComparisonDisplays'; comparison.userData = { routeSceneKind: 'annotation', annotation: true, authority: 'local_design_comparison' }; comparison.visible = false;
  const pin = { parent: pool.parent, position: pool.position.clone(), quaternion: pool.quaternion.clone(), scale: pool.scale.clone(), visible: pool.visible, userData: { ...pool.userData } }, visibility = [source.sen, source.floor, ...source.walls].map(mesh => ({ mesh, visible: mesh.visible }));
  const liquid = new MeshStandardMaterial({ color: '#ff9b35', emissive: '#d84606', emissiveIntensity: .65, roughness: .25 });
  const makeLiquid = (name: string) => { const mesh = new Mesh(new BoxGeometry(1, 1, 1), liquid); mesh.name = `castMold:${name}`; mesh.userData = { routeSceneKind: 'material', origin: 'SAME_SAMPLE_FINITE_FLOW', source_sample_uuid: sample, upstream_pool_uuid: pool.uuid, form: 'LIQUID_STEEL' }; mesh.visible = false; group.add(mesh); return mesh; };
  const receiver = makeLiquid('originalMoldSameSampleCollector'), nozzleFlow = Array.from({ length: 32 }, (_, i) => makeLiquid(`nozzleFiniteLiquid:${i}`)), airFlow = Array.from({ length: 16 }, (_, i) => makeLiquid(`fallFiniteLiquid:${i}`));
  const sectionDisplays = [source.floor, ...source.walls].map(original => { const mesh = new Mesh(original.geometry.clone(), new MeshBasicMaterial({ color: '#9faebb', transparent: true, opacity: .13, depthWrite: false })); mesh.name = `castMold:sectionDisplay:${original.name}`; mesh.matrixAutoUpdate = false; mesh.matrix.copy(original.matrixWorld); mesh.userData = { annotation: true, original_mesh_uuid: original.uuid, representation: 'display-only transparent copy; original physical geometry unchanged' }; mesh.visible = false; comparison.add(mesh); return mesh; });
  const highlighted = new Group(); highlighted.name = 'castMoldSeparateLocalDesignComparison'; highlighted.position.x = d.comparison_offset_m; highlighted.visible = false; comparison.add(highlighted);
  for (const original of [hardware.nozzle, hardware.ledge, hardware.seat]) { original.updateWorldMatrix(true, false); const mesh = new Mesh(original.geometry.clone(), new MeshBasicMaterial({ color: '#f3c45f', wireframe: true })); mesh.matrixAutoUpdate = false; mesh.matrix.copy(original.matrixWorld); mesh.userData = { annotation: true, authority: 'local_design', representation: `separate +${d.comparison_offset_m}m comparison only; no liquid` }; highlighted.add(mesh); }
  const receipt: CastMoldReceipt = { tundish: upstream.receipt, tundish_binding_key: state.bindingKey, tundish_epoch: state.epoch, design_revision: d.revision, source_sample_uuid: sample, source_pool_uuid: pool.uuid, native_cast_uuid: source.root.uuid, native_cast_sha256: source.sha256, native_sen_uuid: source.sen.uuid, native_mold_uuid: source.walls[0]?.parent?.uuid ?? '', native_support_uuid: source.support.uuid, mold_floor_y: d.mold_floor_y, initial_volume_m3: d.volume_m3, geometry_ready: true };
  if (!castMoldAdmissionReady({ ready: true, tundishState: state, tundishReceipt: upstream.receipt, receipt })) throw new CastMoldGeometryError('동일 표본·원본 몰드 계약 불일치');
  const key = castMoldBindingKey(receipt), guard = createCastMoldGuard(world, group, pool, source.sen, sample, upstream.predecessorLiquid);
  try { guard.preflight(); } catch (error) { disposeRouteGroup(group); disposeRouteGroup(comparison); throw error; }
  let lastState = initialCastMoldState(key), frame = sampleCastMold(lastState), active = false, claimed = false, revoked = false, view: CastMoldView = 'follow';
  let strandCustody: CastStrandCustody | null = null;
  let collisionProof = { valid: true, static_meshes: 0, moving_solids: 0, method: 'not started' };
  const measure = () => ({ tundish: frame.volumes.tundish > 0 ? lfTundishMeshVolume(pool) : 0, nozzle: nozzleFlow.reduce((sum, mesh) => sum + (mesh.visible ? lfTundishMeshVolume(mesh) : 0), 0), air: airFlow.reduce((sum, mesh) => sum + (mesh.visible ? lfTundishMeshVolume(mesh) : 0), 0), mold: !strandCustody && receiver.visible ? lfTundishMeshVolume(receiver) : 0, ...strandCustody ? { strand: strandCustody.measuredVolume() } : {} });
  const revokeStrand = () => { const previousCustody = strandCustody; strandCustody = null; previousCustody?.onRevoke(); if (receiver.parent !== group) group.attach(receiver); };
  const restoreVisibility = () => visibility.forEach(p => { p.mesh.visible = p.visible; });
  const revoke = () => {
    revokeStrand();
    revoked = true; claimed = false; active = false; restoreVisibility();
    [receiver, ...nozzleFlow, ...airFlow].forEach(mesh => { mesh.visible = false; }); group.visible = false; comparison.visible = false;
    lastState = initialCastMoldState('', lastState.epoch + 1); frame = sampleCastMold(lastState);
  };
  const reset = () => {
    revokeStrand();
    const currentSource = upstream.moldSourceCurrent(state.bindingKey, state.epoch), released = upstream.releaseMold(key); claimed = false;
    if (pin.parent && pool.parent === group) pin.parent.attach(pool);
    if (released) { pool.position.copy(pin.position); pool.quaternion.copy(pin.quaternion); pool.scale.copy(pin.scale); pool.visible = pin.visible; pool.userData = { ...pin.userData }; }
    if (!revoked) restoreVisibility(); [receiver, ...nozzleFlow, ...airFlow].forEach(mesh => { mesh.visible = false; });
    sectionDisplays.forEach(mesh => { mesh.visible = false; }); highlighted.visible = false; comparison.visible = false;
    lastState = initialCastMoldState(currentSource ? key : '', lastState.epoch + 1); frame = sampleCastMold(lastState); group.visible = false;
    hardware.apply(frame); group.updateWorldMatrix(true, true);
  };
  const setView = (next: CastMoldView, enabled: boolean) => {
    view = next; active = enabled; restoreVisibility(); group.visible = enabled && next !== 'source';
    source.sen.visible = enabled && next !== 'source' ? false : visibility[0]?.visible ?? true;
    const section = enabled && (next === 'section' || next === 'nozzle');
    for (const original of [source.floor, ...source.walls]) if (section) original.visible = false;
    sectionDisplays.forEach(mesh => { mesh.visible = section; }); highlighted.visible = enabled && next === 'source'; comparison.visible = section || highlighted.visible;
    const material = hardware.nozzle.material; if (!Array.isArray(material)) material.clippingPlanes = section ? [new Plane(new Vector3(0, 0, -1), d.z)] : null;
  };
  const support = () => {
    if (frame.volumes.tundish === 0) return { valid: true, contacts: [] };
    const box = new Box3().setFromObject(pool, true), contacts = [0, .25, .5, .75, 1].flatMap(u => [0, .25, .5, .75, 1].map(v => {
      const x = box.min.x + (box.max.x - box.min.x) * u, z = box.min.z + (box.max.z - box.min.z) * v;
      const hit = new Raycaster(new Vector3(x, d.floor_y + .01, z), new Vector3(0, -1, 0), 0, .02).intersectObjects([source.floor, hardware.nozzle, hardware.ledge], false)[0];
      return { point_m: hit?.point.toArray() ?? null, mesh_uuid: hit?.object.uuid ?? null, valid: Boolean(hit && Math.abs(hit.point.y - box.min.y) < 1e-7) };
    }));
    return { valid: contacts.every(row => row.valid), contacts };
  };
  const observe = () => {
    group.updateWorldMatrix(true, true); const measured = measure(), total = Object.values(measured).reduce((sum, value) => sum + value, 0), supportProof = support();
    const bounds = new Box3().setFromObject(receiver, true), floor = new Box3().setFromObject(hardware.collectorFloor, true), contactValid = source.contacts.every(row => Math.abs((row.point_m[1] ?? Infinity) - floor.min.y) < 1e-7) && Math.abs(floor.max.y - d.mold_floor_y) < 1e-7;
    const containment = !receiver.visible || bounds.min.x >= d.mold_center_x - .05 - 1e-7 && bounds.max.x <= d.mold_center_x + .05 + 1e-7 && bounds.min.z >= d.z - .05 - 1e-7 && bounds.max.z <= d.z + .05 + 1e-7 && Math.abs(bounds.min.y - d.mold_floor_y) < 1e-7 && bounds.max.y <= d.mold_floor_y + .04;
    const originals = source.preserved(), verified = !strandCustody && lastState.elapsed_s === CAST_MOLD_DURATION_S && frame.volumes.tundish === 0 && frame.volumes.nozzle === 0 && frame.volumes.air === 0 && measured.tundish === 0 && measured.nozzle === 0 && measured.air === 0 && Math.abs(measured.mold - d.volume_m3) < 1e-12 && originals && contactValid && containment && collisionProof.valid;
    return { authority: 'local_design', live_execution: false, design_revision: d.revision, binding_key: key, epoch: lastState.epoch, stage: lastState.stage, status: lastState.status, elapsed_s: lastState.elapsed_s, active, view,
      current_owner: strandCustody ? strandCustody.owner() : frame.volumes.mold === d.volume_m3 ? 'original_mold_local_sample' : claimed ? 'cast_mold' : 'original_tundish_local_sample', source_sample_uuid: sample, form: strandCustody?.form() ?? 'LIQUID_STEEL', volumes: strandCustody ? { tundish: 0, nozzle: 0, air: 0, mold: 0, strand: strandCustody.measuredVolume() } : frame.volumes, measured_volumes_m3: measured, total_mesh_volume_m3: total, physical_handoff: frame.handoff, receipt_is_history: Boolean(strandCustody), downstream_volumes_m3: strandCustody?.volumes() ?? null,
      source: lfTundishMeshFact(pool), source_original_pool_uuid: receipt.source_pool_uuid,
      feed: { method: 'explicit active wiper translation and lateral jaws; flush ledge supports floor patch to open edge; finite local gravity feed', ...frame.source, support_valid: supportProof.valid, contacts: supportProof.contacts, piston: lfTundishMeshFact(hardware.piston), jaws: hardware.jaws.map(lfTundishMeshFact), ledge: lfTundishMeshFact(hardware.ledge), no_uphill: true },
      nozzle: { mesh: lfTundishMeshFact(hardware.nozzle), bore_radius_m: d.nozzle_bore_r, outer_radius_m: d.nozzle_outer_r, top_y: d.floor_y, bottom_y: d.nozzle_bottom_y, opening_x_max: d.feed_edge_x, support: [lfTundishMeshFact(hardware.seat), ...hardware.parts.filter(mesh => mesh.name.includes('nozzleSupport')).map(lfTundishMeshFact)] },
      flow: { nozzle: nozzleFlow.filter(mesh => mesh.visible).map(lfTundishMeshFact), air: airFlow.filter(mesh => mesh.visible).map(lfTundishMeshFact) },
      hardware: hardware.parts.map(lfTundishMeshFact),
      receiver: { pool: lfTundishMeshFact(receiver), floor: lfTundishMeshFact(hardware.collectorFloor), walls: hardware.collectorWalls.map(lfTundishMeshFact), native_support_uuid: source.support.uuid, contacts: source.contacts, contact_valid: contactValid, containment_valid: containment },
      original_cast: { uuid: source.root.uuid, sha256: source.sha256, world_matrix: source.root.matrixWorld.toArray(), sen: lfTundishMeshFact(source.sen), tundish: lfTundishMeshFact(source.floor), top_hole_loop_m: source.topHoleLoop.map(point => point.toArray()), mold: source.walls.map(lfTundishMeshFact), slide_frame: lfTundishMeshFact(source.support) }, originals_preserved: originals,
      presentation: { physical_originals_intact: true, original_sen_shown: source.sen.visible, local_replacement_shown: group.visible, source_comparison_offset_m: d.comparison_offset_m, section: view === 'section' || view === 'nozzle', section_display_only: true }, collision_proof: collisionProof, receipt_verified: verified, receipt };
  };
  const fillFlow = (meshes: readonly Mesh[], start: number, end: number, time: number) => {
    for (let i = 0; i < meshes.length; i++) {
      const mesh = meshes[i]; if (!mesh) continue;
      const a = start + Math.max(0, end - start) * i / meshes.length, b = start + Math.max(0, end - start) * (i + 1) / meshes.length, volume = castMoldDeparture(b) - castMoldDeparture(a);
      mesh.visible = volume > 1e-18;
      if (!mesh.visible) continue;
      const bottom = castMoldFlowY(time - a), top = castMoldFlowY(time - b), height = top - bottom, width = volume / (height * d.feed_depth);
      if (height <= 0 || width <= 0) throw new CastMoldGeometryError('유한 낙하 parcel 순서 불일치');
      mesh.scale.set(width, height, d.feed_depth); mesh.position.set(d.feed_edge_x - width / 2, (top + bottom) / 2, d.z); mesh.userData.volume_m3 = volume;
    }
  };
  const apply = (next: CastMoldState, enabled: boolean, nextView: CastMoldView) => {
    if (next.bindingKey !== key) throw new CastMoldGeometryError('오래된 턴디시 binding');
    if (!upstream.moldSourceCurrent(state.bindingKey, state.epoch) || claimed && !upstream.moldOwnedBy(key)) throw new CastMoldGeometryError('오래된 상류 binding·몰드 소유권');
    if (!Number.isSafeInteger(next.epoch) || next.epoch < lastState.epoch || next.epoch === lastState.epoch && next.elapsed_s < lastState.elapsed_s - 1e-9) throw new CastMoldGeometryError('오래된 epoch·역행 시각');
    if (!source.preserved()) throw new CastMoldGeometryError('원본 CAST 변경'); guard.assertPreserved();
    const nextFrame = sampleCastMold(next); if (!nextFrame.owned && claimed) reset();
    if (nextFrame.owned && !claimed) {
      group.attach(pool); pool.userData = { ...pin.userData, routeSceneKind: 'material', source_sample_uuid: sample, form: 'LIQUID_STEEL' };
      upstream.claimMold({ key, volumes: () => strandCustody ? { tundish: 0, nozzle: 0, air: 0, mold: 0, strand: strandCustody.measuredVolume() } : frame.volumes, measuredDownstream: () => { const q = measure(); return { nozzle: q.nozzle, air: q.air, mold: q.mold, ...q.strand === undefined ? {} : { strand: q.strand } }; }, owner: () => strandCustody?.owner() ?? (frame.volumes.mold === d.volume_m3 ? 'original_mold_local_sample' : 'cast_mold'), form: () => strandCustody?.form() ?? 'LIQUID_STEEL', onRevoke: revoke }); claimed = true;
    }
    lastState = next; frame = nextFrame; hardware.apply(frame); setView(nextView, enabled);
    if (claimed) { pool.position.set(frame.source.center_x, d.floor_y + frame.source.height_m / 2, d.z); pool.scale.set(frame.source.length_m, frame.source.height_m, frame.source.depth_m); pool.quaternion.identity(); pool.visible = frame.volumes.tundish > 0; }
    const end = Math.min(next.elapsed_s, d.feed_start_s + d.feed_duration_s), exit = Math.max(d.feed_start_s, Math.min(end, next.elapsed_s - castMoldFallTime(d.nozzle_bottom_y))), arrived = frame.arrived_emission_s;
    fillFlow(nozzleFlow, Math.max(arrived, exit), end, next.elapsed_s); fillFlow(airFlow, arrived, exit, next.elapsed_s);
    if (!strandCustody) { const height = frame.volumes.mold / (d.mold_width * d.mold_depth); receiver.quaternion.identity(); receiver.scale.set(d.mold_width, height, d.mold_depth); receiver.position.set(d.mold_center_x, d.mold_floor_y + height / 2, d.z); receiver.visible = height > 0; }
    group.updateWorldMatrix(true, true);
    if (claimed) collisionProof = guard.check([pool, ...nozzleFlow, ...airFlow, ...strandCustody ? [] : [receiver]], hardware.parts);
    const observation = observe();
    if (Math.abs(observation.total_mesh_volume_m3 - d.volume_m3) > 1e-10 || !observation.feed.support_valid || !strandCustody && (!observation.receiver.contact_valid || !observation.receiver.containment_valid)) throw new CastMoldGeometryError(`실제 체적·바닥 지지·몰드 containment 불일치: t=${next.elapsed_s}, volume=${observation.total_mesh_volume_m3}, support=${observation.feed.support_valid}, contact=${observation.receiver.contact_valid}, containment=${observation.receiver.containment_valid}`);
    return observation;
  };
  hardware.apply(frame); group.visible = false;
  return { group, comparison, hardware, source, receipt, receiver, apply, observe, reset,
    claimStrand: (custody: CastStrandCustody) => { if (!strandCustody && !observe().receipt_verified || strandCustody && strandCustody.key !== custody.key) throw new CastMoldGeometryError('현재 실제 몰드 전량 수신·단일 후속 소유권 필요'); strandCustody = custody; },
    releaseStrand: (custodyKey: string) => { if (strandCustody?.key !== custodyKey) return false; strandCustody = null; return true; },
    strandOwnedBy: (custodyKey: string) => strandCustody?.key === custodyKey,
    strandSourceCurrent: (bindingKey: string, epoch: number) => !revoked && lastState.bindingKey === bindingKey && lastState.epoch === epoch && lastState.stage === 'received' && lastState.status === 'finished',
    prepare: (enabled: boolean) => setView(view, enabled), dispose: () => { reset(); group.removeFromParent(); comparison.removeFromParent(); disposeRouteGroup(group); disposeRouteGroup(comparison); } };
}
export type CastMoldScene = ReturnType<typeof createCastMoldScene>;
