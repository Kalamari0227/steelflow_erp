import { Box3, Group, Mesh, MeshBasicMaterial, SphereGeometry, TorusGeometry, Vector3 } from 'three';
import type { FirstLadleLfScene } from './firstLadleLfScene';
import type { FirstLadleLfState } from './firstLadleLfState';
import type { LfRefiningNative } from './lfRefiningNative';
import { LF_REFINING_DESIGN as d, LfRefiningGeometryError } from './lfRefiningDesign';
import { lfRefiningBindingKey } from './lfRefiningBinding';
import type { LfRefiningReceipt } from './lfRefiningBinding';
import { firstLadleLfActual } from './firstLadleLfGeometry';
import { LF_REFINING_DURATION_S, sampleLfRefining } from './lfRefiningState';
import type { LfRefiningState } from './lfRefiningState';
import { disposeRouteGroup } from './routeScene';

export function createLfRefiningScene(dock: FirstLadleLfScene, lfState: FirstLadleLfState, motion: LfRefiningNative) {
  const docking = dock.observe();
  if (lfState.stage !== 'received' || lfState.status !== 'finished' || lfState.bindingKey !== docking.binding_key || lfState.epoch !== docking.epoch || !docking.docking_verified || !motion.preserved()) throw new LfRefiningGeometryError('현재 동일 래들 LF 안착 확인 필요');
  const parts = [...dock.vessel.children].filter((object): object is Mesh => object instanceof Mesh), pool = parts.find(mesh => mesh.uuid === dock.receipt.pool.mesh_uuid);
  if (parts.length !== 6 || !pool) throw new LfRefiningGeometryError('같은 bowl5+pool1 필요');
  dock.group.updateWorldMatrix(true, true);
  const pins = parts.map(mesh => ({ mesh, geometry: mesh.geometry, material: mesh.material, parent: mesh.parent, local: mesh.matrix.clone(), world: mesh.matrixWorld.clone() })), vesselMatrix = dock.vessel.matrixWorld.clone();
  const receipt: LfRefiningReceipt = { docking: dock.receipt, lf_binding_key: lfState.bindingKey, lf_epoch: lfState.epoch, native_lf_uuid: motion.native.uuid, native_clip: d.native_clip, design_revision: d.revision, vessel_uuid: dock.vessel.uuid,
    parts: pins.map(pin => ({ mesh_uuid: pin.mesh.uuid, geometry_uuid: pin.geometry.uuid, parent_uuid: dock.vessel.uuid, world_matrix: pin.world.toArray() })), geometry_ready: true, docking_verified: true };
  const bindingKey = lfRefiningBindingKey(receipt);
  const group = new Group(); group.name = 'lfRefiningLocalCirculation'; group.userData = { origin: 'NEW_DESIGN', annotation: true, inventory_volume_m3: 0 };
  const fluidBounds = new Box3().setFromObject(pool), center = fluidBounds.getCenter(new Vector3()); center.y = fluidBounds.max.y + .00005;
  group.position.copy(dock.group.worldToLocal(center)); dock.group.add(group);
  const material = new MeshBasicMaterial({ color: '#fff1a8', toneMapped: false }), markers: Mesh[] = [];
  for (const index of [0, 1, 2]) {
    const arc = new Mesh(new TorusGeometry(.014, .00045, 5, 24, Math.PI / 3), material); arc.name = `lfRefining:newCirculationArc:${index}`; arc.rotation.x = Math.PI / 2; arc.rotation.z = index * Math.PI * 2 / 3; group.add(arc);
    const marker = new Mesh(new SphereGeometry(.0014, 8, 6), material); marker.name = `lfRefining:newCirculationMarker:${index}`; marker.position.set(.014 * Math.cos(index * Math.PI * 2 / 3), 0, .014 * Math.sin(index * Math.PI * 2 / 3)); group.add(marker); markers.push(marker);
  }
  group.traverse(object => { object.userData = { ...object.userData, origin: 'NEW_DESIGN', annotation: true, inventory_volume_m3: 0 }; }); group.visible = false;
  let lastState: LfRefiningState | null = null, active = false;
  const inPlace = () => {
    dock.group.updateWorldMatrix(true, true);
    return dock.vessel.matrixWorld.equals(vesselMatrix) && pins.every(pin => pin.mesh.parent === pin.parent && pin.mesh.geometry === pin.geometry && pin.mesh.material === pin.material && pin.mesh.matrix.equals(pin.local) && pin.mesh.matrixWorld.equals(pin.world));
  };
  const observe = () => {
    const materialFact = firstLadleLfActual(pool), frame = lastState ? sampleLfRefining(lastState) : null, native = motion.observe(), currentDock = dock.observe();
    const volume = currentDock.material.volume_m3, preserved = inPlace() && native.preserved && currentDock.docking_verified && Math.abs(volume - d.volume_m3) < 1e-12;
    return { authority: 'local_design', live_execution: false, design_revision: d.revision, binding_key: bindingKey, epoch: lastState?.epoch ?? 0, stage: lastState?.stage ?? 'ready', status: lastState?.status ?? 'ready', elapsed_s: lastState?.elapsed_s ?? 0, active,
      current_owner: currentDock.current_owner, quantities: currentDock.downstream_custody ? { lf: currentDock.downstream_custody.volumes_m3.lf / d.volume_m3, transit: (currentDock.downstream_custody.volumes_m3.ladle + currentDock.downstream_custody.volumes_m3.air + (currentDock.downstream_custody.volumes_m3.nozzle ?? 0)) / d.volume_m3, cast: (currentDock.downstream_custody.volumes_m3.tundish + (currentDock.downstream_custody.volumes_m3.mold ?? 0)) / d.volume_m3 } : { lf: 1, transit: 0, cast: 0 }, inventory_volume_m3: currentDock.downstream_custody ? 0 : volume, downstream_volumes_m3: currentDock.downstream_custody?.volumes_m3 ?? null,
      material: { ...materialFact, volume_m3: volume, form: 'LIQUID_STEEL', source_sample_uuid: dock.receipt.upstream.binding.sample_uuid }, bowl: parts.filter(mesh => mesh !== pool).map(firstLadleLfActual), vessel: { uuid: dock.vessel.uuid, world_matrix: dock.vessel.matrixWorld.toArray() },
      native, local_design: { origin: 'NEW_DESIGN', meaning: 'local circulation visualization; no physical electrode contact or thermochemical calculation', inventory_volume_m3: 0, visible: group.visible, world_matrix: group.matrixWorld.toArray(), markers: markers.map(firstLadleLfActual) },
      docking_verified: currentDock.docking_verified, in_place_preserved: preserved,
      completion_verified: preserved && lastState?.elapsed_s === LF_REFINING_DURATION_S && native.clip_time_s === 3,
      next_equipment_id: frame?.next_equipment_id ?? null, source_route_status: 'gap', physical_handoff: currentDock.downstream_custody?.physical_handoff ?? 'PENDING', receipt,
    };
  };
  const prepare = (enabled: boolean) => { active = enabled; group.visible = enabled && Boolean(lastState && sampleLfRefining(lastState).circulation_active); };
  const reset = () => { motion.reset(); lastState = null; group.rotation.y = 0; prepare(false); group.updateWorldMatrix(true, true); };
  const apply = (state: LfRefiningState, enabled: boolean) => {
    if (dock.tundishOwned() && state.status === 'finished' && state.bindingKey === bindingKey && state.epoch === lastState?.epoch) { group.visible = false; return { ...observe(), in_place_preserved: false, completion_verified: false, completion_receipt_is_history: true }; }
    if (state.bindingKey !== bindingKey || !inPlace() || !motion.preserved()) throw new LfRefiningGeometryError('오래된 binding 또는 같은 래들·원본 자세 변경');
    const frame = sampleLfRefining(state); motion.apply(frame.native_clip_time_s); group.rotation.y = frame.circulation_angle_rad; lastState = state; prepare(enabled); group.updateWorldMatrix(true, true);
    const observation = observe(); if (!observation.in_place_preserved) throw new LfRefiningGeometryError('현재8mL·제자리 지지 보존 실패');
    return observation;
  };
  return { group, receipt, apply, observe, prepare, reset, dispose: () => { reset(); group.removeFromParent(); disposeRouteGroup(group); } };
}
export type LfRefiningScene = ReturnType<typeof createLfRefiningScene>;
