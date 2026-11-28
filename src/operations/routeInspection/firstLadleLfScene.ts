import { Box3, Group, Mesh, Quaternion, Raycaster, Vector3 } from 'three';
import type { Object3D } from 'three';
import type { BofProcessScene } from './bofProcessScene';
import type { BofProcessState } from './bofProcessState';
import { bofProcessBindingKey } from './bofProcessBinding';
import { firstLadleLfAdmissionReady, firstLadleLfBindingKey } from './firstLadleLfBinding';
import type { FirstLadleLfMeshPin, FirstLadleLfReceipt } from './firstLadleLfBinding';
import { FIRST_LADLE_LF_DESIGN as d, FirstLadleLfGeometryError } from './firstLadleLfDesign';
import { FIRST_LADLE_LF_DURATION_S, sampleFirstLadleLf } from './firstLadleLfState';
import type { FirstLadleLfState } from './firstLadleLfState';
import { buildFirstLadleLfHardware } from './firstLadleLfHardware';
import { firstLadleLfActual as actual, firstLadleLfBounds as bounds, validateFirstLadleLfSweeps } from './firstLadleLfGeometry';
import { disposeRouteGroup } from './routeScene';
import type { LfRefiningNative } from './lfRefiningNative';

export function createFirstLadleLfScene(process: BofProcessScene, bofState: BofProcessState, nativeLF: Group, obstacles: Object3D, nativePose?: LfRefiningNative) {
  if (nativeLF.userData.sourceSha256 !== d.source_lf_sha256 || nativeLF.getWorldPosition(new Vector3()).distanceTo(new Vector3(230.5, 0, 10)) > 1e-9 || nativeLF.getWorldQuaternion(new Quaternion()).angleTo(new Quaternion()) > 1e-9 || nativeLF.getWorldScale(new Vector3()).distanceTo(new Vector3(1, 1, 1)) > 1e-9) throw new FirstLadleLfGeometryError('원본 LF SHA·배치·자세 필요');
  nativeLF.updateWorldMatrix(true, true); process.nativeBOF.updateWorldMatrix(true, true); process.group.updateWorldMatrix(true, true);
  const hardware = buildFirstLadleLfHardware(process.nativeBOF, nativeLF), group = hardware.group, vessel = new Group(); vessel.name = 'firstLadleLfSameVessel'; vessel.position.set(d.start_x, d.underside_y, d.z); group.add(vessel);
  const bowl = process.hardware.bowlMeshes, pool = process.receiverPool;
  group.updateWorldMatrix(true, true); process.group.updateWorldMatrix(true, true); nativeLF.updateWorldMatrix(true, true);
  const pin = (mesh: Mesh): FirstLadleLfMeshPin => { mesh.updateWorldMatrix(true, false); if (!mesh.parent) throw new FirstLadleLfGeometryError('실제 수신 mesh 부모 필요'); return { name: mesh.name, mesh_uuid: mesh.uuid, geometry_uuid: mesh.geometry.uuid, parent_uuid: mesh.parent.uuid, start_world_matrix: mesh.matrixWorld.toArray() }; };
  const receipt: FirstLadleLfReceipt = { upstream: process.receipt, bof_epoch: bofState.epoch, process_binding_key: bofProcessBindingKey(process.receipt), bowl_meshes: bowl.map(pin), pool: pin(pool), native_lf_uuid: nativeLF.uuid, native_lf_sha256: d.source_lf_sha256, design_revision: d.revision, dock_contacts: hardware.dockContacts, geometry_ready: true };
  if (!firstLadleLfAdmissionReady({ ready: true, bofState, bofReceipt: process.receipt, receipt }) || Math.abs(pool.getWorldScale(new Vector3()).toArray().reduce((a, b) => a * b, 1) - d.volume_m3) > 1e-12) { disposeRouteGroup(group); throw new FirstLadleLfGeometryError('같은 첫 래들 실제 8mL 전량 수신·닫힌 게이트 필요'); }
  const nativePins: { mesh: Mesh; geometry: Mesh['geometry']; material: Mesh['material']; matrix: Mesh['matrixWorld'] }[] = [];
  nativeLF.traverse(object => { if (object instanceof Mesh) nativePins.push({ mesh: object, geometry: object.geometry, material: object.material, matrix: object.matrixWorld.clone() }); });
  if (nativePose && nativePose.native !== nativeLF) throw new FirstLadleLfGeometryError('원본 LF와 전극 운동 소유자 불일치');
  const electrodeSubtree = new Set<Object3D>();
  if (nativePose) nativeLF.getObjectByName('electrode_lift')?.traverse(object => electrodeSubtree.add(object));
  const geometries = [...bowl, pool].map(mesh => mesh.geometry), originalPoolScale = pool.scale.clone();
  const movingMeshes: Mesh[] = []; hardware.cart.traverse(mesh => { if (mesh instanceof Mesh) movingMeshes.push(mesh); });
  let proof: ReturnType<typeof validateFirstLadleLfSweeps>;
  try { proof = validateFirstLadleLfSweeps(hardware, bowl, obstacles, group); } catch (error: unknown) { disposeRouteGroup(group); throw error; }
  let lastState: FirstLadleLfState | null = null, enabled = false;
  type Downstream = { readonly key: string; readonly volumes: () => { readonly lf: number; readonly ladle: number; readonly air: number; readonly tundish: number; readonly nozzle?: number; readonly mold?: number }; readonly handoff: () => 'PENDING' | 'RECEIVED_LOCAL_DESIGN'; readonly owner?: () => string };
  let downstream: Downstream | null = null;
  const preserved = () => (!nativePose || nativePose.preserved()) && nativePins.every(row => { row.mesh.updateWorldMatrix(true, false); return row.mesh.geometry === row.geometry && row.mesh.material === row.material && (electrodeSubtree.has(row.mesh) || row.mesh.matrixWorld.equals(row.matrix)); });
  const contact = (source: Mesh, x: number, z: number, expectedY: number, up: boolean, width = .006, depth = .006) => {
    const hits = [-width / 2, 0, width / 2].flatMap(dx => [-depth / 2, 0, depth / 2].map(dz => {
      const hit = new Raycaster(new Vector3(x + dx, expectedY + (up ? -.01 : .01), z + dz), new Vector3(0, up ? 1 : -1, 0), 0, .02).intersectObject(source)[0];
      return hit?.face && hit.faceIndex != null ? { triangle: hit.faceIndex, point_m: hit.point.toArray(), normal: hit.face.normal.clone().transformDirection(source.matrixWorld).toArray(), residual_m: Math.abs(hit.point.y - expectedY) } : null;
    }));
    return { source_mesh_uuid: source.uuid, samples: hits, valid: hits.every(hit => hit && hit.residual_m <= 1e-6 && (up ? (hit.normal[1] ?? 0) < -.999 : (hit.normal[1] ?? 0) > .999)) };
  };
  const observe = () => {
    group.updateWorldMatrix(true, true); process.group.updateWorldMatrix(true, true);
    const owned = process.firstLadleOwnedBy(vessel), frame = lastState ? sampleFirstLadleLf(lastState, hardware.dockTop) : null, floor = bounds(process.hardware.receiverFloor), material = actual(pool), fluid = bounds(pool);
    const wallsX = bowl.filter(mesh => mesh.name.startsWith('bofProcessLadleWallX:')).map(bounds), wallsZ = bowl.filter(mesh => mesh.name.startsWith('bofProcessLadleWallZ:')).map(bounds);
    const inner = new Box3(new Vector3(Math.min(...wallsX.map(box => box.max.x)), floor.max.y - 1e-7, Math.min(...wallsZ.map(box => box.max.z))), new Vector3(Math.max(...wallsX.map(box => box.min.x)), floor.max.y + .08, Math.max(...wallsZ.map(box => box.min.z))));
    const poolContained = inner.containsBox(fluid) && Math.abs(fluid.min.y - floor.max.y) <= 1e-7;
    const forkContacts = hardware.forkMeshes.map(mesh => { const b = bounds(mesh); return { fork_uuid: mesh.uuid, ...contact(process.hardware.receiverFloor, floor.getCenter(new Vector3()).x, b.getCenter(new Vector3()).z, b.max.y, true, .098, .006) }; });
    const dockContacts = hardware.crossbars.map(mesh => { const b = bounds(mesh); return { crossbar_uuid: mesh.uuid, ...contact(mesh, d.end_x, b.getCenter(new Vector3()).z, floor.min.y, false, .098, .018) }; });
    const fixedLegs = process.hardware.group.children.filter((part): part is Mesh => part instanceof Mesh && part.name.startsWith('bofProcessLeg:'));
    const standContacts = fixedLegs.map(mesh => { const b = bounds(mesh), c = b.getCenter(new Vector3()); return { leg_uuid: mesh.uuid, ...contact(process.hardware.receiverFloor, c.x, c.z, b.max.y, true, .010, .010) }; });
    const standValid = standContacts.length === 4 && standContacts.every(row => row.valid) && Math.abs(floor.getCenter(new Vector3()).x - d.start_x) < 1e-6;
    const wheelContacts = hardware.wheels.map(wheel => {
      const positions = wheel.geometry.getAttribute('position'), indices = wheel.geometry.index, point = new Vector3(), vertex = new Vector3(); let vertexId = -1; point.y = Infinity;
      for (let i = 0; i < positions.count; i++) { vertex.fromBufferAttribute(positions, i).applyMatrix4(wheel.matrixWorld); if (vertex.y < point.y) { point.copy(vertex); vertexId = i; } }
      let triangle = Math.floor(vertexId / 3); if (indices) for (let i = 0; i < indices.count; i++) if (indices.getX(i) === vertexId) { triangle = Math.floor(i / 3); break; }
      const rail = hardware.rails[wheel.position.z < 0 ? 0 : 1], hit = rail ? new Raycaster(point.clone().add(new Vector3(0, .001, 0)), new Vector3(0, -1, 0), 0, .002).intersectObject(rail)[0] : null;
      const residual = point.y - (hit?.point.y ?? NaN);
      return { wheel_uuid: wheel.uuid, wheel_triangle: triangle, rail_uuid: rail?.uuid ?? null, rail_triangle: hit?.faceIndex ?? null, point_m: point.toArray(), normal: hit?.face && rail ? hit.face.normal.clone().transformDirection(rail.matrixWorld).toArray() : [], residual_m: residual, valid: residual >= -1e-7 && residual <= 1e-6 };
    });
    const dockSupported = dockContacts.every(row => row.valid), forkSupported = forkContacts.every(row => row.valid), supportValid = (!owned || standValid || forkSupported || dockSupported) && wheelContacts.every(row => row.valid);
    const volume = downstream ? downstream.volumes().lf + downstream.volumes().ladle : material.scale_m.reduce((a, b) => a * b, 1), forkClearance = floor.min.y - Math.max(...hardware.forkMeshes.map(mesh => bounds(mesh).max.y));
    const dockingVerified = owned && (lastState?.elapsed_s ?? 0) >= FIRST_LADLE_LF_DURATION_S && dockSupported && forkClearance >= .01 - 1e-6 && poolContained && preserved();
    return { authority: 'local_design', live_execution: false, design_revision: d.revision, active: enabled, receipt, binding_key: firstLadleLfBindingKey(receipt), epoch: lastState?.epoch ?? 0, stage: lastState?.stage ?? 'ready', status: lastState?.status ?? 'ready', elapsed_s: lastState?.elapsed_s ?? 0,
      current_owner: downstream ? downstream.owner?.() ?? 'lf_tundish' : owned ? 'first_ladle_lf' : 'bof_process', source_route_status: 'gap', lf_physical_handoff: downstream || dockingVerified && lastState?.status === 'finished' ? 'RECEIVED_LOCAL_DESIGN' : 'PENDING',
      quantities: downstream ? { bof: 0, transit: (downstream.volumes().air + (downstream.volumes().nozzle ?? 0)) / d.volume_m3, ladle: downstream.volumes().ladle / d.volume_m3, lf: downstream.volumes().lf / d.volume_m3 } : owned && frame ? frame.quantities : { bof: 0, transit: 0, ladle: 0, lf: 0 }, inventory_volume_m3: downstream ? downstream.volumes().lf : owned ? volume : 0,
      downstream_custody: downstream ? { owner: downstream.owner?.() ?? 'lf_tundish', volumes_m3: downstream.volumes(), physical_handoff: downstream.handoff(), previous_lf_receipt_is_history: true } : null,
      material: { ...material, volume_m3: volume, form: 'LIQUID_STEEL', source_sample_uuid: receipt.upstream.binding.sample_uuid, original_20mm_volume_m3: 8e-6 },
      bowl: bowl.map(actual), vessel_uuid: vessel.uuid, vessel_world_matrix: vessel.matrixWorld.toArray(), cart: actualGroup(hardware.cart), forks: hardware.forkMeshes.map(actual), wheels: hardware.wheels.map(actual), moving_parts: movingMeshes.map(actual),
      support: { valid: supportValid, mode: dockSupported ? 'LF_NEW_DOCK' : forkSupported ? 'NEW_CARRIER_FORKS' : 'BOF_FIXED_STAND', fork_contacts: forkContacts, dock_contacts: dockContacts, stand_contacts: standContacts, stand_valid: standValid, wheel_contacts: wheelContacts, cradle_contacts: hardware.dockContacts, foundation_contacts: hardware.foundationContacts },
      fixed_hardware: hardware.fixed.children.filter((mesh): mesh is Mesh => mesh instanceof Mesh).map(actual),
      original_lf: { uuid: nativeLF.uuid, sha256: d.source_lf_sha256, world_matrix: nativeLF.matrixWorld.toArray(), preserved: preserved(), physical_meshes: nativePins.length },
      geometry_proof: { ...proof, assertPreserved: undefined }, pool_contained: poolContained, docking_verified: dockingVerified, fork_clearance_m: forkClearance, physical_scale: 1, mass_capacity_kg: null, original_lf_process_executed: false };
  };
  const prepare = (active: boolean) => { enabled = active; group.visible = active; nativeLF.visible = true; };
  const reset = () => { process.releaseFirstLadle(); vessel.position.set(d.start_x, d.underside_y, d.z); lastState = null; group.updateWorldMatrix(true, true); };
  const apply = (state: FirstLadleLfState, active: boolean) => {
    if (state.bindingKey !== firstLadleLfBindingKey(receipt)) throw new FirstLadleLfGeometryError('오래된 LF 시료 binding');
    if (downstream && state.status === 'finished' && state.epoch === lastState?.epoch) { prepare(active); return observe(); }
    if (!preserved() || [...bowl, pool].some((mesh, index) => mesh.geometry !== geometries[index])) throw new FirstLadleLfGeometryError('원본 LF·같은 래들 geometry 변경');
    proof.assertPreserved();
    const frame = sampleFirstLadleLf(state, hardware.dockTop);
    if (!frame.owned && process.firstLadleOwnedBy(vessel)) reset();
    if (frame.owned && !process.firstLadleOwnedBy(vessel)) process.acquireFirstLadle(vessel, bofState);
    if (frame.owned && ([...bowl, pool].some(mesh => mesh.parent !== vessel) || pool.scale.distanceTo(originalPoolScale) > 1e-10)) throw new FirstLadleLfGeometryError('같은 첫 래들 부모·실제 8mL 변경');
    hardware.apply(frame); if (frame.owned) vessel.position.fromArray(frame.bowl_position_m);
    lastState = state; prepare(active); group.updateWorldMatrix(true, true);
    const observation = observe();
    if (!observation.pool_contained || Math.abs(observation.material.volume_m3 - d.volume_m3) > 1e-12 || !observation.support.valid) throw new FirstLadleLfGeometryError('실제 8mL containment·기계 지지 불일치');
    process.setFirstLadleHandoff(vessel, observation.lf_physical_handoff === 'RECEIVED_LOCAL_DESIGN' ? 'RECEIVED_LOCAL_DESIGN' : 'PENDING');
    return observation;
  };
  const claimTundish = (value: Downstream) => {
    if (downstream && downstream.key !== value.key || !downstream && !observe().docking_verified) throw new FirstLadleLfGeometryError('현재 도킹·단일 후속 소유권 필요');
    downstream = value;
  };
  const releaseTundish = (key: string) => { if (downstream?.key === key) downstream = null; };
  return { group, hardware, vessel, receipt, apply, observe, prepare, reset, claimTundish, releaseTundish, tundishOwned: () => Boolean(downstream), dispose: () => { reset(); group.removeFromParent(); disposeRouteGroup(group); } };
}
function actualGroup(group: Object3D) { group.updateWorldMatrix(true, false); return { name: group.name, uuid: group.uuid, parent_uuid: group.parent?.uuid ?? null, local_matrix: group.matrix.toArray(), world_matrix: group.matrixWorld.toArray() }; }
export type FirstLadleLfScene = ReturnType<typeof createFirstLadleLfScene>;
