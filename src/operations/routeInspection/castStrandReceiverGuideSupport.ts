import { Matrix3, Raycaster, Vector3 } from 'three';
import type { Mesh } from 'three';
import type { CastStrandReceiverGuideHardware } from './castStrandReceiverGuideHardware';
import { RECEIVER_GUIDE_DESIGN as d } from './castStrandReceiverGuideHardware';
import { castStrandPointInClosed } from './castStrandGeometry';

export function observeCastStrandReceiverGuideSupport(material: Mesh, hardware: CastStrandReceiverGuideHardware) {
  material.updateWorldMatrix(true, false); hardware.group.updateWorldMatrix(true, true);
  const center = material.getWorldPosition(new Vector3()), t = new Vector3(1, 0, 0).transformDirection(material.matrixWorld), n = new Vector3(0, 1, 0).transformDirection(material.matrixWorld);
  const contacts = hardware.pockets.flatMap(pocket => {
    const backMagnitude = .048 * n.y / .007, frontMagnitude = .041 * n.y / .007;
    return [
      { mesh: pocket.back, u: .041, v: -.0004, normal: n, magnitude: backMagnitude / 2, kind: 'back' },
      { mesh: pocket.front, u: .048, v: .0004, normal: n.clone().negate(), magnitude: frontMagnitude / 2, kind: 'front' },
      { mesh: pocket.floor, u: .05, v: 0, normal: t.clone().negate(), magnitude: -t.y / 2, kind: 'floor' },
    ].map(row => {
      const point = center.clone().addScaledVector(t, row.u).addScaledVector(n, row.v).add(new Vector3(0, 0, pocket.w));
      const hit = new Raycaster(point.clone().addScaledVector(row.normal, 1e-5), row.normal.clone().negate(), 0, 2e-5).intersectObject(row.mesh)[0];
      const normal = hit?.face ? hit.face.normal.clone().applyMatrix3(new Matrix3().getNormalMatrix(row.mesh.matrixWorld)).normalize() : new Vector3();
      const force = normal.clone().multiplyScalar(row.magnitude), lever = (hit?.point ?? point).clone().sub(center), moment = lever.cross(force);
      return { kind: row.kind, lane_z_m: pocket.w, mesh_uuid: row.mesh.uuid, point_m: hit?.point.toArray() ?? null, outward_normal: normal.toArray(),
        gap_m: hit ? point.distanceTo(hit.point) : null, reaction_per_unit_weight: force.toArray(), reaction_magnitude: row.magnitude, moment_per_unit_weight_m: moment.toArray(),
        valid: Boolean(hit && point.distanceTo(hit.point) < 1e-7 && normal.dot(row.normal) > .999999 && castStrandPointInClosed(point, material) && row.magnitude >= 0) };
    });
  });
  const force = contacts.reduce((sum, row) => sum.add(new Vector3().fromArray(row.reaction_per_unit_weight)), new Vector3());
  const moment = contacts.reduce((sum, row) => sum.add(new Vector3().fromArray(row.moment_per_unit_weight_m)), new Vector3());
  const forceError = force.distanceTo(new Vector3(0, 1, 0)), momentError = moment.length();
  const points = contacts.flatMap(row => row.point_m ? [row.point_m] : []), xValues = points.map(point => point[0] ?? Infinity), zValues = points.map(point => point[2] ?? Infinity);
  const projectionInside = points.length === 6 && center.x >= Math.min(...xValues) && center.x <= Math.max(...xValues) && center.z >= Math.min(...zValues) && center.z <= Math.max(...zValues);
  return { valid: contacts.every(row => row.valid) && forceError < 1e-7 && momentError < 1e-7, contacts,
    gravity_support_proof: { valid: contacts.every(row => row.valid) && forceError < 1e-7 && momentError < 1e-7, force_residual_per_unit_weight: forceError, moment_residual_per_unit_weight_m: momentError,
      resultant_force: force.toArray(), resultant_moment_m: moment.toArray(), method: 'six measured triangle contacts, nonnegative frictionless opposing-normal fixture reactions balancing unit gravity and moment; constrained screw/brake mount carries fixture moments' },
    support_polygon: { contact_points_m: points, center_of_mass_projection_xz_m: [center.x, center.z], gravity_projection_inside_contact_polygon: projectionInside,
      method: 'opposing-normal fixture uses gravitational wrench closure, not a horizontal shelf footprint; projection alone is not sufficient' },
    authority: 'local_design', measured_load: false, dynamic_stability_certified: false, design_basis: { tangent: d.tangent, normal: d.normal } };
}
