import { Box3, BoxGeometry, Mesh, MeshBasicMaterial, Quaternion, Vector3 } from 'three';
import type { Matrix4 } from 'three';
import { castStrandBounds, castStrandBoxIntersects } from './castStrandGeometry';
import { CastStrandGeometryError } from './castStrandDesign';

type Joint = { readonly a: Mesh; readonly b: Mesh; readonly radius_m: number; readonly point: () => Vector3 };
type Assembly = { readonly moving: readonly Mesh[]; readonly obstacles: readonly Mesh[]; readonly joints: readonly Joint[] };
const matrixEqual = (a: Matrix4, b: Matrix4) => a.elements.every((value, index) => Math.abs(value - (b.elements[index] ?? Infinity)) < 1e-9);
export function createCastStrandReceiverGuideSweep(assembly: Assembly) {
  const geometry = new BoxGeometry(1, 1, 1), material = new MeshBasicMaterial();
  const stats = { valid: false, intervals: 0, checked_pairs: 0, relative_invariance_pairs: 0,
    method: 'full endpoint corner hull in fixed body basis for monotone straight translations and telescoping stages; every original triangle incl instances; relative matrix invariance only for actual equal rigid motion; bounded named joint trajectories' };
  const capture = () => ({
    poses: assembly.moving.map(mesh => {
      mesh.updateWorldMatrix(true, false); mesh.geometry.computeBoundingBox(); const bounds = mesh.geometry.boundingBox ?? new Box3(), vertices: Vector3[] = [];
      for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) for (const z of [bounds.min.z, bounds.max.z]) vertices.push(new Vector3(x, y, z).applyMatrix4(mesh.matrixWorld));
      return { mesh, matrix: mesh.matrixWorld.clone(), quaternion: mesh.getWorldQuaternion(new Quaternion()), position: mesh.getWorldPosition(new Vector3()), vertices };
    }), contacts: assembly.joints.map(joint => ({ joint, point: joint.point() })),
  });
  const check = (before: ReturnType<typeof capture>, after: ReturnType<typeof capture>) => {
    stats.intervals++;
    const envelopes = after.poses.map((pose, index) => {
      const prior = before.poses[index];
      if (!prior || prior.mesh !== pose.mesh || prior.quaternion.angleTo(pose.quaternion) > 1e-7) throw new CastStrandGeometryError('수신 가이드 선형 sweep 자세 계약 불일치');
      const inverse = pose.quaternion.clone().invert();
      const box = new Box3().setFromPoints([...prior.vertices, ...pose.vertices].map(point => point.clone().sub(pose.position).applyQuaternion(inverse)));
      const proxy = new Mesh(geometry, material); proxy.name = pose.mesh.name;
      proxy.position.copy(box.getCenter(new Vector3()).applyQuaternion(pose.quaternion).add(pose.position)); proxy.quaternion.copy(pose.quaternion); proxy.scale.copy(box.getSize(new Vector3())); proxy.updateMatrixWorld(true);
      return { proxy, bounds: castStrandBounds(proxy), changed: !matrixEqual(prior.matrix, pose.matrix) };
    });
    for (let i = 0; i < after.poses.length; i++) {
      const a = after.poses[i], pa = before.poses[i], ea = envelopes[i]; if (!a || !pa || !ea) continue;
      if (ea.changed) for (const fixed of assembly.obstacles) {
        if (!ea.bounds.intersectsBox(castStrandBounds(fixed))) continue; stats.checked_pairs++;
        if (castStrandBoxIntersects(ea.proxy, fixed)) throw new CastStrandGeometryError(`수신 가이드 연속 원본 간섭 ${a.mesh.name} ↔ ${fixed.name}`);
      }
      for (let j = i + 1; j < after.poses.length; j++) {
        const b = after.poses[j], pb = before.poses[j], eb = envelopes[j]; if (!b || !pb || !eb || !ea.changed && !eb.changed) continue;
        if (matrixEqual(pa.matrix.clone().invert().multiply(pb.matrix), a.matrix.clone().invert().multiply(b.matrix))) { stats.relative_invariance_pairs++; continue; }
        if (!ea.bounds.intersectsBox(eb.bounds)) continue; stats.checked_pairs++;
        if (!castStrandBoxIntersects(ea.proxy, eb.proxy)) continue;
        const seam = assembly.joints.find(row => row.a === a.mesh && row.b === b.mesh || row.a === b.mesh && row.b === a.mesh);
        const p = before.contacts.find(row => row.joint === seam), q = after.contacts.find(row => row.joint === seam);
        if (!seam || !p || !q || !new Box3().setFromPoints([p.point, q.point]).expandByScalar(seam.radius_m).containsBox(ea.bounds.clone().intersect(eb.bounds)))
          throw new CastStrandGeometryError(`수신 가이드 연속 자체·잔류 장치 간섭 ${a.mesh.name} ↔ ${b.mesh.name}`);
      }
    }
  };
  return { capture, check, stats, dispose: () => { geometry.dispose(); material.dispose(); } };
}
