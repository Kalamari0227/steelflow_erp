import { Box3, Mesh, Raycaster, Vector3 } from 'three';
import type { CastStrandHardware } from './castStrandHardware';
import { castStrandTriangles } from './castStrandGeometry';
import { CAST_STRAND_DESIGN as d } from './castStrandDesign';
import type { sampleCastStrand } from './castStrandState';
import { lfTundishMeshFact } from './lfTundishGeometry';

type Assembly = { readonly material: Mesh; readonly hardware: CastStrandHardware; readonly tray: readonly Mesh[]; readonly nativeSurface: Mesh };
export function observeCastStrandSupport(assembly: Assembly, frame: ReturnType<typeof sampleCastStrand>) {
  const { material, hardware, tray, nativeSurface } = assembly, normal = new Vector3(0, 1, 0).applyQuaternion(material.getWorldQuaternion(material.quaternion.clone()));
  material.updateWorldMatrix(true, false); hardware.group.updateWorldMatrix(true, true);
  const center = material.getWorldPosition(new Vector3()), trayFloor = tray[0];
  const linerContacts = [-.04, .04].flatMap(x => [-.04, .04].map(z => {
    const point = new Vector3(x, -.0004, z).applyMatrix4(material.matrixWorld.clone().scale(new Vector3(10, 1250, 10)));
    const hit = trayFloor ? new Raycaster(point.clone().add(new Vector3(0, .001, 0)), new Vector3(0, -1, 0), 0, .002).intersectObject(trayFloor)[0] : undefined;
    return { point_m: hit?.point.toArray() ?? null, mesh_uuid: hit?.object.uuid ?? null, gap_m: hit ? point.distanceTo(hit.point) : null, valid: Boolean(hit && point.distanceTo(hit.point) < 1e-7) };
  }));
  const shoeContacts = hardware.pads.map((pad, index) => {
    const local = new Vector3(0, .0004, (index === 0 ? -1 : 1) * .035), point = local.applyQuaternion(material.getWorldQuaternion(material.quaternion.clone())).add(center);
    const hit = new Raycaster(point.clone().addScaledVector(normal, -1e-5), normal, 0, .02).intersectObject(pad)[0];
    return { point_m: hit?.point.toArray() ?? null, mesh_uuid: pad.uuid, gap_m: hit ? point.distanceTo(hit.point) : null, valid: Boolean(hit && point.distanceTo(hit.point) < 1e-7) };
  });
  const anchorContacts = hardware.anchors.map(({ mesh, native }) => {
    const box = new Box3().setFromObject(mesh, true), origin = box.getCenter(new Vector3()); origin.x = box.max.x - .001;
    const hit = new Raycaster(origin, new Vector3(1, 0, 0), 0, .002).intersectObject(native)[0];
    return { arm_uuid: mesh.uuid, native_uuid: native.uuid, point_m: hit?.point.toArray() ?? null, valid: Boolean(hit && Math.abs(hit.point.x - box.max.x) < 1e-7) };
  });
  const rodJoints = hardware.rods.map((rod, index) => {
    const sign = index === 0 ? -1 : 1, endpoint = new Vector3(0, hardware.header.position.y + .002, sign * .057).applyMatrix4(hardware.wrist.matrixWorld);
    const rodBounds = new Box3().setFromObject(rod, true), carriage = hardware.carriages[index], carriageBounds = carriage ? new Box3().setFromObject(carriage, true) : new Box3();
    const upper = hardware.upperRods[index], bridge = hardware.bridges[index], upperBounds = upper ? new Box3().setFromObject(upper, true) : new Box3(), bridgeBounds = bridge ? new Box3().setFromObject(bridge, true) : new Box3();
    const railContacts = hardware.rails.filter(rail => Math.sign(rail.position.z - d.initial_center_m[2]) === sign).map(rail => {
      const box = new Box3().setFromObject(rail, true);
      return Math.abs(box.max.y - carriageBounds.min.y) < 1e-7 && box.min.x <= carriageBounds.min.x && box.max.x >= carriageBounds.max.x;
    });
    return { rod_uuid: rod.uuid, header_uuid: hardware.header.uuid, carriage_uuid: carriage?.uuid ?? null, articulated_endpoint_m: endpoint.toArray(),
      valid: rodBounds.clone().expandByScalar(1e-7).containsPoint(endpoint) && Math.abs(rodBounds.max.y - bridgeBounds.min.y) < 1e-7 && Math.abs(bridgeBounds.max.y - upperBounds.min.y) < 1e-7 && Math.abs(upperBounds.max.y - carriageBounds.min.y) < 1e-7 && railContacts.length === 2 && railContacts.every(Boolean), joint: 'local articulated rod/header attachment, bounded at the measured endpoint; dogleg bridge below actual nozzle seat; vacuum pickup assumption is illustrative' };
  });
  const face = castStrandTriangles(nativeSurface)[d.native_triangle], faceNormal = face?.getNormal(new Vector3()) ?? new Vector3();
  const hit = new Raycaster(center, normal.clone().negate(), 0, .01).intersectObject(nativeSurface)[0];
  const contactError = hit ? Math.abs(hit.distance - .0004) : Infinity;
  const nativeContact = { valid: Boolean(hit && hit.faceIndex === d.native_triangle && contactError < 1e-7 && normal.dot(faceNormal) > .999999), mesh_uuid: nativeSurface.uuid, triangle: hit?.faceIndex ?? null,
    point_m: hit?.point.toArray() ?? null, outward_normal: faceNormal.toArray(), distance_m: hit?.distance ?? null, thickness_half_m: .0004, error_m: Number.isFinite(contactError) ? contactError : null };
  const slotRays = [-.014, 0, .014].flatMap(x => [-.059, 0, .059].map(z => new Raycaster(new Vector3(d.initial_center_m[0] + x, 4.9, d.initial_center_m[2] + z), new Vector3(0, -1, 0), 0, .3).intersectObjects(hardware.plate, false).length === 0));
  const slotOpen = new Raycaster(new Vector3(d.initial_center_m[0], 4.9, d.initial_center_m[2]), new Vector3(0, -1, 0), 0, .3).intersectObjects([...hardware.plate, ...tray], false).length === 0;
  const trayContacts = trayFloor ? [-.045, .045].map(x => {
    const box = new Box3().setFromObject(trayFloor, true), origin = box.getCenter(new Vector3()); origin.x = d.initial_center_m[0] + x; origin.y = box.min.y + .001;
    const first = new Raycaster(origin, new Vector3(0, -1, 0), 0, .002).intersectObjects(hardware.plate, false)[0];
    return { point_m: first?.point.toArray() ?? null, plate_uuid: first?.object.uuid ?? null, valid: Boolean(first && Math.abs(first.point.y - box.min.y) < 1e-7) };
  }) : [];
  const carrierValid = shoeContacts.every(row => row.valid) && rodJoints.every(row => row.valid) && anchorContacts.every(row => row.valid);
  const linerValid = linerContacts.every(row => row.valid) && trayContacts.every(row => row.valid);
  return { valid: frame.carrier_engaged ? carrierValid && (!frame.contact_expected || nativeContact.valid) : linerValid,
    chain: frame.contact_expected ? 'same sheet → vacuum shoes / articulated rods → rail carriage → source-tower arms, plus actual native roll face' : frame.carrier_engaged ? 'same sheet → vacuum shoes / articulated rods → rail carriage → actual source-tower face' : 'same sheet → original local collector liner → new slotted replacement → inherited original plate mounting envelope',
    liner_valid: linerValid, carrier_valid: carrierValid, liner_contacts: linerContacts, pickup_shoe_contacts: shoeContacts, rod_joints: rodJoints, native_anchor_contacts: anchorContacts, tray_contacts: trayContacts, native_contact: nativeContact,
    slot: { physical_opening_valid: slotRays.every(Boolean), effective_open: slotOpen, size_xz_m: [d.slot_x_m, d.slot_z_m], replacement_plate: hardware.plate.map(lfTundishMeshFact) } };
}
