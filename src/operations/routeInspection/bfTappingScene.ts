import { Box3, BoxGeometry, Group, Mesh, MeshStandardMaterial, Plane, Quaternion, Raycaster, Vector3 } from 'three';
import { BF_TAPPING_DESIGN, BF_TAPPING_FALL_TRAVEL_S, BF_TAPPING_RUNNER_TRAVEL_S, BF_TAPPING_TRACER_VOLUME_M3, BFTappingGeometryError, bfTappingPathPoint } from './bfTappingDesign';
import type { BFTappingPose, BFTappingView } from './bfTappingDesign';
import { buildBFTappingHardware, cutBFTappingShell } from './bfTappingGeometry';
import { disposeRouteGroup, routePalette } from './routeScene';

export function createBFTappingScene(sample: Mesh, nativeBF: Group) {
  nativeBF.updateWorldMatrix(true, true); sample.updateWorldMatrix(true, false);
  const sourceShell = nativeBF.getObjectByName('furnace_shell');
  if (!(sourceShell instanceof Mesh) || !sourceShell.parent) throw new BFTappingGeometryError('actual native furnace_shell required');
  const foundation = nativeBF.getObjectByName('foundation');
  if (!(foundation instanceof Mesh)) throw new BFTappingGeometryError('native foundation required for rail support');
  const foundationContact = new Raycaster(new Vector3(118.25, 1, 10.11), new Vector3(0, -1, 0), 0, 2).intersectObject(foundation)[0];
  if (!foundationContact) throw new BFTappingGeometryError('actual foundation support triangle required');
  const original = { parent: sample.parent, position: sample.position.clone(), quaternion: sample.quaternion.clone(), scale: sample.scale.clone(), visible: sample.visible, material: sample.material, shellVisible: sourceShell.visible };
  const landed = sample.getWorldPosition(new Vector3()), size = new Box3().setFromObject(sample).getSize(new Vector3());
  if (landed.distanceTo(new Vector3(...BF_TAPPING_DESIGN.origin)) > 1e-5 || size.distanceTo(new Vector3(.02, .02, .02)) > 1e-5) throw new BFTappingGeometryError('same landed 20mm sample required');
  const cut = cutBFTappingShell(sourceShell);
  const visualSectionPlane = new Plane(new Vector3(0, 0, -1), 10.20);
  const shellMaterials = (Array.isArray(sourceShell.material) ? sourceShell.material : [sourceShell.material]).map(material => {
    const clone = material.clone(); clone.clippingPlanes = null; clone.clipShadows = false; return clone;
  });
  const derivedMaterial = shellMaterials[0];
  if (!derivedMaterial) throw new BFTappingGeometryError('native shell material required');
  const derivedShell = new Mesh(cut.geometry, derivedMaterial);
  derivedShell.name = 'designedBFThroughCutShell'; derivedShell.position.copy(sourceShell.position); derivedShell.quaternion.copy(sourceShell.quaternion); derivedShell.scale.copy(sourceShell.scale);
  derivedShell.userData = { origin: 'DERIVED_ORIGINAL', source: BF_TAPPING_DESIGN.source, ...cut.provenance }; derivedShell.visible = false; sourceShell.parent.add(derivedShell);
  const hardware = buildBFTappingHardware(), group = hardware.group;
  group.visible = false;
  const liquidMaterial = new MeshStandardMaterial({ color: routePalette.hotMetal, emissive: routePalette.hotMetal, emissiveIntensity: 1.2, roughness: .3, metalness: .25 });
  const unitBox = new BoxGeometry(1, 1, 1), molten = new Mesh(unitBox, liquidMaterial), received = new Mesh(unitBox, liquidMaterial);
  molten.name = 'sameTracerMoltenInventory'; received.name = 'sameTracerReceivedInventory'; group.add(molten, received);
  const flow = new Group(); flow.name = 'sameTracerInFlightInventory'; group.add(flow);
  const flowMeshes: Mesh[] = [];
  const pathVectors = BF_TAPPING_DESIGN.path.map(point => new Vector3(...point));
  const pathLengths = pathVectors.slice(1).map((point, index) => point.distanceTo(pathVectors[index] ?? point));
  const pathLength = pathLengths.reduce((sum, length) => sum + length, 0);
  const cornerAges = pathLengths.map((_, index) => pathLengths.slice(0, index + 1).reduce((sum, length) => sum + length, 0) / pathLength * BF_TAPPING_RUNNER_TRAVEL_S);
  let active = false, view: BFTappingView = 'overview', lastPose: BFTappingPose | null = null;
  let receiverRenderer: ((quantity: number) => number) | null = null;
  const foundationTop = foundationContact.point.y;
  for (const object of group.children) {
    if (/^(fixedRail|railAnchor|wheel:|axle:|journal:|lockedWheelChock|receiverChassis|vesselSaddle|openLinedTorpedoReceiver|receiverBottomPlate)/.test(object.name)) object.position.y += foundationTop - .18;
  }
  const receiverFloor = BF_TAPPING_DESIGN.receiver.innerFloor + foundationTop - .18;
  const car = new Group(); car.name = 'sameMiniatureTorpedoCar'; car.position.set(118.25, receiverFloor, 10.11); group.add(car);
  car.userData = { origin: 'NEW_DESIGN', authority: 'local_design', design_car_id: 'miniature-bf-torpedo-01', routeSceneKind: 'moving-solid' };
  for (const moving of [hardware.valve, hardware.stem]) moving.userData.routeSceneKind = 'moving-solid';
  group.updateMatrixWorld(true);
  for (const object of [...group.children]) {
    if (/^(wheel:|axle:|journal:|receiverChassis|vesselSaddle|openLinedTorpedoReceiver|sameTracerReceivedInventory)/.test(object.name)) car.attach(object);
  }
  const restoreSample = () => { sample.position.copy(original.position); sample.quaternion.copy(original.quaternion); sample.scale.copy(original.scale); sample.material = original.material; sample.visible = original.visible; sample.updateWorldMatrix(true, false); };
  const bounds = new Box3(new Vector3(114.27, .18, 9.87), new Vector3(118.95, 1.02, 10.35));
  const focus = {
    overview: bounds.clone(),
    section: new Box3(new Vector3(114.25, .49, 10.01), new Vector3(116.55, .98, 10.21)),
    material: new Box3().setFromCenterAndSize(landed, new Vector3(.14, .14, .14)),
  };
  const configureFlow = (a: Vector3, b: Vector3, volume: number, falling: boolean, index: number) => {
    let mesh = flowMeshes[index];
    if (!mesh) { mesh = new Mesh(unitBox, liquidMaterial); mesh.name = `sameTracerFlow:${index}`; flowMeshes.push(mesh); flow.add(mesh); }
    const length = a.distanceTo(b), width = falling ? Math.sqrt(volume / length) : .008;
    const height = volume / length / width, tangent = b.clone().sub(a).normalize();
    mesh.quaternion.setFromUnitVectors(new Vector3(1, 0, 0), tangent);
    mesh.scale.set(length, height, width); mesh.position.copy(a).lerp(b, .5);
    if (!falling) mesh.position.add(new Vector3(0, height / 2, 0).applyQuaternion(mesh.quaternion));
    mesh.visible = true; mesh.userData = { inventory: falling ? 'falling' : 'runner', volume_m3: volume };
  };
  const apply = (pose: BFTappingPose) => {
    const q = pose.quantities, values = Object.values(q);
    if (values.some(value => !Number.isFinite(value) || value < -1e-10 || value > 1 + 1e-10) || Math.abs(values.reduce((sum, value) => sum + value, 0) - 1) > 1e-9 || !Number.isFinite(pose.time_s) || !Number.isFinite(pose.valve) || pose.valve < 0 || pose.valve > 1) throw new BFTappingGeometryError('invalid conservative inventory or valve');
    lastPose = pose;
    if (!active) return observe();
    const meltWidth = .02 + .02 * pose.conversion, sourceMinX = BF_TAPPING_DESIGN.origin[0] - meltWidth / 2;
    const sourceMaxX = BF_TAPPING_DESIGN.origin[0] + meltWidth / 2 + .02 * pose.valve;
    const footprintArea = (sourceMaxX - sourceMinX) * meltWidth;
    const moltenHeight = BF_TAPPING_TRACER_VOLUME_M3 * q.molten / footprintArea;
    const solidHeight = BF_TAPPING_TRACER_VOLUME_M3 * q.solid / footprintArea;
    const centerX = (sourceMinX + sourceMaxX) / 2;
    molten.scale.set(sourceMaxX - sourceMinX, moltenHeight, meltWidth); molten.position.set(centerX, BF_TAPPING_DESIGN.floor + moltenHeight / 2, 10.11); molten.visible = q.molten > 0;
    const sourceWorld = new Vector3(centerX, BF_TAPPING_DESIGN.floor + moltenHeight + solidHeight / 2, 10.11);
    sample.position.copy(original.parent ? original.parent.worldToLocal(sourceWorld) : sourceWorld);
    const parentScale = original.parent?.getWorldScale(new Vector3()) ?? new Vector3(1, 1, 1);
    sample.scale.set((sourceMaxX - sourceMinX) / parentScale.x, solidHeight / parentScale.y, meltWidth / parentScale.z); sample.quaternion.copy(original.quaternion); sample.visible = q.solid > 0;
    let poolHeight = BF_TAPPING_TRACER_VOLUME_M3 * q.received / (.04 * .04);
    received.scale.set(.04, poolHeight, .04); received.position.set(-.25, poolHeight / 2, 0); received.visible = q.received > 0;
    if (receiverRenderer) poolHeight = receiverRenderer(q.received);
    hardware.valve.position.y = BF_TAPPING_DESIGN.valve.floor + .045 + BF_TAPPING_DESIGN.valve.stroke * pose.valve;
    hardware.stem.position.y = BF_TAPPING_DESIGN.valve.floor + .19 + BF_TAPPING_DESIGN.valve.stroke * pose.valve;
    flowMeshes.forEach(mesh => { mesh.visible = false; });
    let meshIndex = 0;
    const totalTravel = BF_TAPPING_RUNNER_TRAVEL_S + BF_TAPPING_FALL_TRAVEL_S;
    for (const interval of pose.emissionIntervals) {
      const minAge = Math.max(0, pose.time_s - (interval.end_s ?? pose.time_s)), maxAge = Math.min(totalTravel, pose.time_s - interval.start_s);
      if (maxAge <= minAge) continue;
      const boundaries = [minAge, maxAge, BF_TAPPING_RUNNER_TRAVEL_S, ...cornerAges, ...Array.from({ length: 65 }, (_, i) => i / 64 * BF_TAPPING_RUNNER_TRAVEL_S)]
        .filter(age => age >= minAge && age <= maxAge).sort((a, b) => a - b);
      for (let index = 1; index < boundaries.length; index++) {
        const lo = boundaries[index - 1], hi = boundaries[index];
        if (lo === undefined || hi === undefined || hi - lo < 1e-12) continue;
        const volume = (pose.cumulativeAt(lo) - pose.cumulativeAt(hi)) * BF_TAPPING_TRACER_VOLUME_M3;
        if (volume <= 1e-20) continue;
        const falling = lo >= BF_TAPPING_RUNNER_TRAVEL_S;
        const point = (age: number) => falling
          ? new Vector3(118, .52 - (age - BF_TAPPING_RUNNER_TRAVEL_S) / BF_TAPPING_FALL_TRAVEL_S * (.52 - receiverFloor - poolHeight), 10.11)
          : bfTappingPathPoint(age / BF_TAPPING_RUNNER_TRAVEL_S);
        configureFlow(point(lo), point(hi), volume, falling, meshIndex++);
      }
    }
    group.updateMatrixWorld(true); sample.updateWorldMatrix(true, false);
    return observe();
  };
  const observe = () => {
    const measured = (mesh: Mesh) => {
      const scale = mesh.getWorldScale(new Vector3()), position = mesh.getWorldPosition(new Vector3());
      return { mesh_uuid: mesh.uuid, visible: mesh.visible && active, position_m: position.toArray(), scale_m: scale.toArray(), quaternion_xyzw: mesh.getWorldQuaternion(new Quaternion()).toArray(), volume_m3: mesh.visible && active ? Math.abs(scale.x * scale.y * scale.z) : 0 };
    };
    const solid = measured(sample), liquid = measured(molten), carMaterial = measured(received), flowing = flowMeshes.filter(mesh => mesh.visible).map(mesh => ({ ...measured(mesh), inventory: mesh.userData.inventory }));
    const runnerVolume = flowing.filter(value => value.inventory === 'runner').reduce((sum, value) => sum + value.volume_m3, 0), fallingVolume = flowing.filter(value => value.inventory === 'falling').reduce((sum, value) => sum + value.volume_m3, 0);
    return { active, view, sample_uuid: sample.uuid, original_sample_parent_uuid: original.parent?.uuid ?? null, original_source: BF_TAPPING_DESIGN.source, original_shell_uuid: sourceShell.uuid, derived_shell_uuid: derivedShell.uuid, cut: cut.provenance,
      physical_scale: 1, tracer_volume_m3: BF_TAPPING_TRACER_VOLUME_M3, mass_capacity_kg: null, labels: BF_TAPPING_DESIGN.labels, visualization_section_plane: { enabled: view !== 'overview', normal: visualSectionPlane.normal.toArray(), constant: visualSectionPlane.constant, physical_aperture_uses_clipping: false },
      material: { solid, molten: liquid, received: carMaterial, flow: flowing }, material_volumes_m3: { solid: solid.volume_m3, molten: liquid.volume_m3, runner: runnerVolume, falling: fallingVolume, received: carMaterial.volume_m3 },
      actual_valve: { position_m: hardware.valve.getWorldPosition(new Vector3()).toArray(), bounds_m: new Box3().setFromObject(hardware.valve) },
      receiver_open_bounds_m: hardware.receiverBounds.clone().translate(car.position.clone().sub(new Vector3(118.25, .34, 10.11))), foundation_top_m: foundationTop, source_uuid_preserved: sample.parent === original.parent };
  };
  return {
    group, car, received, receiverFloor, foundation, bounds, focus, apply, observe,
    setReceiverRenderer: (renderer: ((quantity: number) => number) | null) => { receiverRenderer = renderer; },
    setActive: (enabled: boolean) => {
      active = enabled; group.visible = enabled; derivedShell.visible = enabled; sourceShell.visible = enabled ? false : original.shellVisible;
      if (!enabled) restoreSample(); else if (lastPose) apply(lastPose);
    },
    setView: (next: BFTappingView) => {
      if (view === next) return;
      view = next;
      shellMaterials.forEach(material => { material.clippingPlanes = next === 'overview' ? null : [visualSectionPlane]; material.clipShadows = next !== 'overview'; material.needsUpdate = true; });
      hardware.sectionWalls.forEach(wall => { wall.visible = next !== 'section'; });
    },
    dispose: () => { active = false; restoreSample(); sourceShell.visible = original.shellVisible; derivedShell.removeFromParent(); cut.geometry.dispose(); shellMaterials.forEach(material => material.dispose()); disposeRouteGroup(group); },
  };
}
export type BFTappingScene = ReturnType<typeof createBFTappingScene>;
