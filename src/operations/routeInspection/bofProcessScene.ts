import { Box3, BoxGeometry, Color, DoubleSide, Group, Mesh, MeshStandardMaterial, Quaternion, Raycaster, Vector3 } from 'three';
import type { TorpedoBofScene } from './torpedoBofScene';
import type { TorpedoBofState } from './torpedoBofState';
import { sampleTorpedoBof } from './torpedoBofState';
import { BOF_PROCESS_DESIGN as d, BofProcessGeometryError } from './bofProcessDesign';
import { cutBofProcessBottom } from './bofProcessCut';
import { buildBofProcessHardware } from './bofProcessHardware';
import { bofProcessBindingKey } from './bofProcessBinding';
import type { BofProcessReceipt } from './bofProcessBinding';
import { BOF_PROCESS_TIMING, sampleBofProcess, sampleBofProcessGate } from './bofProcessState';
import type { BofProcessState } from './bofProcessState';
import { disposeRouteGroup } from './routeScene';
import { torpedoBofBindingKey } from './torpedoBofBinding';
import { lfTundishMeshVolume } from './lfTundishGeometry';

export function createBofProcessScene(transport: TorpedoBofScene, torpedo: TorpedoBofState) {
  const native = transport.nativeBOF, pool = transport.bofPool, observation = transport.observe(), quantities = sampleTorpedoBof(torpedo, 1).quantities;
  if (torpedo.stage !== 'returned' || torpedo.status !== 'finished' || torpedo.gateOpen || torpedo.bindingKey !== torpedoBofBindingKey(transport.binding) || quantities.car !== 0 || quantities.transfer !== 0 || quantities.bof !== 1 || observation.cumulative.arrived !== 1 || Math.abs(pool.scale.x * pool.scale.y * pool.scale.z - d.volume_m3) > 1e-12 || native.userData.sourceSha256 !== d.source_bof_sha256 || !pool.parent) throw new BofProcessGeometryError('같은 시료·원본 BOF·빈 차 복귀 영수증 필요');
  const shell = native.getObjectByName('refractory_vessel'), lining = native.getObjectByName('refractory_lining'), tilt = native.getObjectByName('vessel_tilt');
  if (!(shell instanceof Mesh) || !(lining instanceof Mesh) || !tilt || tilt.quaternion.angleTo(new Quaternion()) > 1e-8) throw new BofProcessGeometryError('직립 원본 shell/lining 필요');
  native.updateWorldMatrix(true, true);
  const floorHit = new Raycaster(new Vector3(d.x, 1.3, d.z), new Vector3(0, -1, 0), 0, .5).intersectObjects([shell, lining])[0];
  const underside = new Raycaster(new Vector3(d.x, .8, d.z), new Vector3(0, 1, 0), 0, .4).intersectObject(shell)[0];
  if (!floorHit || !underside || Math.abs(floorHit.point.y - d.floor_y) > 1e-6 || Math.abs(underside.point.y - d.outer_y) > 1e-6 || Math.abs(pool.position.y - pool.scale.y / 2 - floorHit.point.y) > 1e-6) throw new BofProcessGeometryError('실제 동일 pool·원본 바닥/저면 불일치');
  const floorY = floorHit.point.y, outerY = underside.point.y;
  // Verify the whole finite slot lies within the same flat source slab before fitting its cut caps.
  for (const x of [d.x + d.slot.x_min, d.x, d.x + d.slot.x_max]) for (const z of [d.z - .008, d.z, d.z + .008]) {
    const top = new Raycaster(new Vector3(x, 1.3, z), new Vector3(0, -1, 0), 0, .5).intersectObject(shell)[0];
    const low = new Raycaster(new Vector3(x, .8, z), new Vector3(0, 1, 0), 0, .4).intersectObject(shell)[0];
    if (!top || !low || Math.abs(top.point.y - floorY) > 1e-6 || Math.abs(low.point.y - outerY) > 1e-6) throw new BofProcessGeometryError('slot 범위 원본 평면 슬래브 확인 실패');
  }
  const hardware = buildBofProcessHardware(native, floorY), group = hardware.group;
  const derived = [shell, lining].map(source => {
    const cut = cutBofProcessBottom(source, floorY, outerY), material = Array.isArray(source.material) ? source.material.map(m => m.clone()) : source.material.clone();
    for (const m of Array.isArray(material) ? material : [material]) m.side = DoubleSide;
    const mesh = new Mesh(cut.geometry, material); mesh.name = `bofProcessDerived:${source.name}`; mesh.position.copy(source.position); mesh.quaternion.copy(source.quaternion); mesh.scale.copy(source.scale);
    mesh.userData = { origin: 'DERIVED_ORIGINAL', source_mesh_uuid: source.uuid }; mesh.visible = false; source.parent?.add(mesh);
    return { source, sourceGeometry: source.geometry, sourceMatrix: source.matrixWorld.clone(), mesh, cut };
  });
  const receipt: BofProcessReceipt = { binding: transport.binding, torpedo_epoch: torpedo.epoch, torpedo_binding_key: torpedo.bindingKey, pool_uuid: pool.uuid, pool_geometry_uuid: pool.geometry.uuid, pool_parent_uuid: pool.parent.uuid };
  const originalMaterial = pool.material, liquid = new MeshStandardMaterial({ color: '#ff7d23', emissive: '#74330b', roughness: .35, side: DoubleSide });
  const unit = new BoxGeometry(1, 1, 1), receiverPool = new Mesh(unit, liquid), flowRoot = new Group(), flow: Mesh[] = [];
  receiverPool.name = 'sameTracerFirstLadlePool'; flowRoot.name = 'sameTracerBofFiniteFlow'; group.add(receiverPool, flowRoot); receiverPool.visible = false;
  let active = false, lastState: BofProcessState | null = null;
  let firstLadleOwner: Group | null = null, firstLadleEpoch = -1, firstLadleHandoff: 'PENDING' | 'RECEIVED_LOCAL_DESIGN' = 'PENDING';
  const firstLadleParts = [...hardware.bowlMeshes, receiverPool].map(mesh => ({ mesh, geometry: mesh.geometry, parent: mesh.parent, position: mesh.position.clone(), quaternion: mesh.quaternion.clone(), scale: mesh.scale.clone() }));
  const releaseFirstLadle = () => {
    if (!firstLadleOwner) return;
    for (const row of firstLadleParts) { row.parent?.add(row.mesh); row.mesh.position.copy(row.position); row.mesh.quaternion.copy(row.quaternion); row.mesh.scale.copy(row.scale); }
    firstLadleOwner = null; firstLadleEpoch = -1; firstLadleHandoff = 'PENDING'; group.updateWorldMatrix(true, true);
  };
  const acquireFirstLadle = (owner: Group, state: BofProcessState) => {
    if (firstLadleOwner === owner) return;
    const q = sampleBofProcess(state).quantities, gate = sampleBofProcessGate(state);
    if (firstLadleOwner || lastState?.epoch !== state.epoch || state.bindingKey !== bofProcessBindingKey(receipt) || state.stage !== 'received' || state.status !== 'finished' || q.bof !== 0 || q.transit !== 0 || q.ladle !== 1 || gate.actual_open || gate.requested_open || firstLadleParts.some(row => row.mesh.geometry !== row.geometry || row.mesh.parent !== row.parent)) throw new BofProcessGeometryError('동일 첫 래들 전량 수신·단일 소유권 필요');
    const size = receiverPool.getWorldScale(new Vector3());
    if (Math.abs(size.x * size.y * size.z - d.volume_m3) > 1e-12) throw new BofProcessGeometryError('첫 래들 실제 8mL 필요');
    owner.updateWorldMatrix(true, true);
    for (const row of firstLadleParts) { row.position.copy(row.mesh.position); row.quaternion.copy(row.mesh.quaternion); row.scale.copy(row.mesh.scale); owner.attach(row.mesh); }
    firstLadleOwner = owner; firstLadleEpoch = state.epoch;
  };
  const actual = (mesh: Mesh) => {
    mesh.updateWorldMatrix(true, false); const size = mesh.getWorldScale(new Vector3());
    let visible = mesh.visible; for (let parent = mesh.parent; parent; parent = parent.parent) visible &&= parent.visible;
    return { mesh_uuid: mesh.uuid, geometry_uuid: mesh.geometry.uuid, parent_uuid: mesh.parent?.uuid ?? null, visible, position_m: mesh.getWorldPosition(new Vector3()).toArray(), scale_m: size.toArray(), world_matrix: mesh.matrixWorld.toArray(), volume_m3: visible ? lfTundishMeshVolume(mesh) : 0 };
  };
  const prepare = (enabled: boolean) => {
    active = enabled; transport.setBofRendererOwned(enabled); group.visible = enabled;
    for (const row of derived) { row.source.visible = !enabled; row.mesh.visible = enabled; }
    pool.material = enabled ? liquid : originalMaterial;
    if (!enabled) { pool.visible = false; if (!firstLadleOwner) receiverPool.visible = false; flow.forEach(mesh => { mesh.visible = false; }); }
  };
  const observe = () => {
    group.updateWorldMatrix(true, true); native.updateWorldMatrix(true, true);
    const bof = actual(pool), ladle = actual(receiverPool), flowing = flow.filter(mesh => mesh.visible && active).map(actual), frame = lastState ? sampleBofProcess(lastState) : null;
    const gateControl = lastState ? sampleBofProcessGate(lastState, { poolFloorY: floorY, receiverFloorY: hardware.receiverFloorY, thickness_m: d.gate_thickness }) : null;
    const passageVolume = flowing.reduce((sum, row) => sum + Math.max(0, Math.min(floorY, (row.position_m[1] ?? 0) + (row.scale_m[1] ?? 0) / 2) - Math.max(floorY - d.gate_thickness, (row.position_m[1] ?? 0) - (row.scale_m[1] ?? 0) / 2)) * (row.scale_m[0] ?? 0) * (row.scale_m[2] ?? 0), 0);
    return { authority: 'local_design', live_execution: false, design_revision: d.revision, active, receipt, binding_key: bofProcessBindingKey(receipt), source_hashes: { bf: receipt.binding.source_bf_sha256, bof: receipt.binding.source_bof_sha256 },
      epoch: lastState?.epoch ?? 0, stage: lastState?.stage ?? 'ready', status: lastState?.status ?? 'ready', form: frame?.form ?? 'HOT_METAL', conversion: frame?.conversion ?? 0,
      local_material_version: `${receipt.binding.sample_uuid}:bof:${lastState?.epoch ?? 0}:${frame?.form ?? 'HOT_METAL'}`, material_version_id: null, event_id: null,
      clock: { process_s: lastState?.process_s ?? 0, flow_s: lastState?.flow_s ?? 0, timing: BOF_PROCESS_TIMING, authority: 'synthetic_replay' },
      historical_torpedo_arrived: observation.cumulative.arrived, cumulative: { receipt: 1, departed: frame?.departed ?? 0, arrived: frame?.arrived ?? 0 }, historical_quantities: frame?.quantities ?? { bof: 1, transit: 0, ladle: 0 },
      inventory_owner: firstLadleOwner ? 'first_ladle_lf' : 'bof_process', quantities: { bof: frame?.quantities.bof ?? 1, transit: frame?.quantities.transit ?? 0, ladle: firstLadleOwner ? 0 : frame?.quantities.ladle ?? 0 },
      pool: bof, flow: flowing, receiver_pool: ladle, material_volumes_m3: { bof: bof.volume_m3, transit: flowing.reduce((sum, row) => sum + row.volume_m3, 0), ladle: firstLadleOwner ? 0 : ladle.volume_m3 },
      transit_partition_m3: { gate_passage: passageVolume, below_plate: flowing.reduce((sum, row) => sum + row.volume_m3, 0) - passageVolume },
      original_preserved: derived.every(row => row.source.geometry === row.sourceGeometry && row.source.matrixWorld.equals(row.sourceMatrix)), original_tilt_quaternion: tilt.quaternion.toArray(),
      derived: derived.map(row => ({ mesh_uuid: row.mesh.uuid, geometry_uuid: row.mesh.geometry.uuid, origin: 'DERIVED_ORIGINAL', source_mesh_uuid: row.source.uuid, ...row.cut, geometry: undefined })),
      gate: { ...actual(hardware.gate), volume_m3: (d.gate_length * d.gate_width - d.bore_width ** 2) * d.gate_thickness, bounds_m: new Box3().setFromObject(hardware.gate), open: gateControl?.actual_open ?? false, requested_open: gateControl?.requested_open ?? false, actual_open: gateControl?.actual_open ?? false, closing_clearance: gateControl?.closing_clearance ?? false, passage_s: gateControl?.passage_s ?? 0, passage_quantity: gateControl?.passage_quantity ?? 0, stroke_m: hardware.gate.position.x - d.x, aperture_center_m: [hardware.gate.position.x - d.gate_stroke, floorY, d.z] },
      bore: { width_m: d.bore_width, floor_m: [d.x, floorY, d.z], discharge_boundary_m: [d.x, floorY, d.z], gate_lower_face_m: [d.x, floorY - d.gate_thickness, d.z], underside_m: [d.x, outerY, d.z], receiver_m: [d.x, hardware.receiverFloorContact.point_m[1], d.z], capacity_m3: d.bore_width ** 2 * (floorY - outerY) },
      receiver_id: 'NEW-BOF-FIRST-LADLE', receiver_bounds_m: new Box3(new Vector3(d.x - .04, .5, d.z - .04), new Vector3(d.x + .04, .58, d.z + .04)), receiver_floor: hardware.receiverFloorContact,
      foot_contacts: hardware.footContacts, support: group.children.filter(part => part instanceof Mesh && !part.name.startsWith('sameTracer')).map(part => ({ name: part.name, uuid: part.uuid, world_matrix: part.matrixWorld.toArray(), bounds_m: new Box3().setFromObject(part) })),
      physical_scale: 1, mass_capacity_kg: null, next_equipment: 'LF-A', lf_physical_handoff: firstLadleHandoff, labels: { source: '원본 BOF 직립·변환 공정', design: '신규 저부 관통 배출·첫 래들', pending: firstLadleHandoff === 'PENDING' ? 'LF-A 물리 이송 미확인' : '같은 첫 래들 LF-A 신규 받침 안착' } };
  };
  const apply = (state: BofProcessState, enabled: boolean) => {
    if (state.bindingKey !== bofProcessBindingKey(receipt)) throw new BofProcessGeometryError('stale pool binding');
    if (firstLadleOwner && (state.epoch !== firstLadleEpoch || state.stage !== 'received' || state.status !== 'finished')) releaseFirstLadle();
    native.updateWorldMatrix(true, true);
    if (pool.uuid !== receipt.pool_uuid || pool.geometry.uuid !== receipt.pool_geometry_uuid || pool.parent?.uuid !== receipt.pool_parent_uuid || native.userData.sourceSha256 !== receipt.binding.source_bof_sha256 || tilt.quaternion.angleTo(new Quaternion()) > 1e-8 || derived.some(row => row.source.geometry !== row.sourceGeometry || !row.source.matrixWorld.equals(row.sourceMatrix))) throw new BofProcessGeometryError('같은 pool·원본 geometry·부모/자세 바인딩 변경');
    lastState = state;
    const gateControl = sampleBofProcessGate(state, { poolFloorY: floorY, receiverFloorY: hardware.receiverFloorY, thickness_m: d.gate_thickness });
    hardware.applyGate(gateControl.actual_open ? 1 : 0); prepare(enabled); if (!enabled) return observe();
    const frame = sampleBofProcess(state), q = frame.quantities;
    if (Object.values(q).some(value => !Number.isFinite(value) || value < 0) || Math.abs(q.bof + q.transit + q.ladle - 1) > 1e-9) throw new BofProcessGeometryError('비정상 추적 재고');
    pool.material = liquid; liquid.color.copy(new Color('#ff7d23')).lerp(new Color('#ffdf9f'), frame.conversion); liquid.emissive.copy(new Color('#74330b')).lerp(new Color('#7d6843'), frame.conversion);
    const h = q.bof * d.volume_m3 / .04 ** 2, receivedH = q.ladle * d.volume_m3 / .04 ** 2;
    pool.scale.set(.04, h, .04); pool.position.set(d.x, floorY + h / 2, d.z); pool.visible = h > 0;
    if (!firstLadleOwner) { receiverPool.scale.set(.04, receivedH, .04); receiverPool.position.set(d.x, d.receiver_floor_y + receivedH / 2, d.z); receiverPool.visible = receivedH > 0; }
    flow.forEach(mesh => { mesh.visible = false; });
    let meshIndex = 0;
    for (const interval of state.intervals) {
      const lo = Math.max(0, state.flow_s - (interval.end_s ?? state.flow_s)), hi = Math.min(BOF_PROCESS_TIMING.transit_s, state.flow_s - interval.start_s);
      if (hi <= lo) continue;
      const points = [lo, hi, gateControl.passage_s, ...Array.from({ length: 33 }, (_, index) => index / 32 * BOF_PROCESS_TIMING.transit_s)].filter(age => age >= lo && age <= hi).sort((a, b) => a - b);
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1], b = points[i]; if (a === undefined || b === undefined || b - a < 1e-12) continue;
        const volume = (frame.cumulativeAt(a) - frame.cumulativeAt(b)) * d.volume_m3; if (volume <= 1e-20) continue;
        const lowerFaceY = floorY - d.gate_thickness;
        const y = (age: number) => age <= gateControl.passage_s
          ? floorY + (lowerFaceY - floorY) * age / gateControl.passage_s
          : lowerFaceY + (hardware.receiverFloorY + receivedH - lowerFaceY) * (age - gateControl.passage_s) / (BOF_PROCESS_TIMING.transit_s - gateControl.passage_s);
        const top = y(a), bottom = y(b), length = top - bottom, width = Math.sqrt(volume / length);
        if (!(length > 0) || width >= d.bore_width) throw new BofProcessGeometryError('유한 stream 보어 여유 불일치');
        let mesh = flow[meshIndex++]; if (!mesh) { mesh = new Mesh(unit, liquid); mesh.name = `sameTracerBofFiniteFlow:${flow.length}`; flow.push(mesh); flowRoot.add(mesh); }
        mesh.scale.set(width, length, width); mesh.position.set(d.x, (top + bottom) / 2, d.z); mesh.visible = true;
      }
    }
    return observe();
  };
  return { group, hardware, receipt, receiverPool, nativeBOF: native, prepare, apply, observe, acquireFirstLadle, releaseFirstLadle,
    firstLadleOwnedBy: (owner: Group) => firstLadleOwner === owner,
    setFirstLadleHandoff: (owner: Group, handoff: 'PENDING' | 'RECEIVED_LOCAL_DESIGN') => { if (firstLadleOwner === owner) firstLadleHandoff = handoff; },
    dispose: () => { releaseFirstLadle(); prepare(false); pool.material = originalMaterial; for (const row of derived) { row.mesh.removeFromParent(); row.mesh.geometry.dispose(); for (const material of Array.isArray(row.mesh.material) ? row.mesh.material : [row.mesh.material]) material.dispose(); } group.removeFromParent(); disposeRouteGroup(group); liquid.dispose(); unit.dispose(); },
  };
}
export type BofProcessScene = ReturnType<typeof createBofProcessScene>;
