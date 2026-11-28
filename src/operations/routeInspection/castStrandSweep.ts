import { Box3, BoxGeometry, Matrix4, Mesh, MeshBasicMaterial, Quaternion, Vector3 } from 'three';
import type { Object3D } from 'three';
import type { CastStrandHardware } from './castStrandHardware';
import { castStrandBounds, castStrandBoxIntersects } from './castStrandGeometry';
import { CAST_STRAND_DESIGN as d, CastStrandGeometryError } from './castStrandDesign';

type Joint = { readonly a: Mesh; readonly b: Mesh; readonly kind: string; readonly radius_m: number; readonly pivot: Mesh | null };
type Contact = { readonly a_uuid: string; readonly b_uuid: string; readonly point_m: readonly number[] };
type Pose = { readonly mesh: Mesh; readonly matrix: Matrix4; readonly vertices: readonly Vector3[]; readonly position: Vector3; readonly quaternion: Quaternion };
type Assembly = { readonly material: Mesh; readonly hardware: CastStrandHardware; readonly tray: readonly Mesh[]; readonly nativeRoll: Object3D; readonly nativeMeshes: readonly Mesh[]; readonly obstacles: readonly Mesh[]; readonly joints: readonly Joint[] };
const equalMatrix = (a: Matrix4, b: Matrix4) => a.elements.every((value, index) => Math.abs(value - (b.elements[index] ?? Infinity)) < 1e-9);

export function createCastStrandSweep(assembly: Assembly) {
  const meshes = [assembly.material, ...assembly.hardware.parts, ...assembly.tray], native = new Set(assembly.nativeMeshes);
  const geometry = new BoxGeometry(1, 1, 1), material = new MeshBasicMaterial();
  const doglegs = [0, 1].map(i => { const family = new Set<Mesh>(); for (const mesh of [assembly.hardware.upperRods[i], assembly.hardware.bridges[i], assembly.hardware.carriages[i]]) if (mesh) family.add(mesh); return family; });
  const families: readonly ReadonlySet<Mesh>[] = [new Set([assembly.material, ...assembly.hardware.pads, ...assembly.hardware.stems, assembly.hardware.header, ...assembly.hardware.pivots]), new Set(assembly.tray), ...doglegs];
  const stats = { valid: true, intervals: 0, checked_pairs: 0, coupled_native_intervals: 0, maximum_angle_step_rad: 0,
    method: 'complete endpoint corner envelopes in each end frame; arc sagitta r(1-cos(delta/2)) covers contracted analytic rotational intervals; moving native roll displacement bound, with actual rigid relative-transform invariance for its coupled sheet/wrist; exact named joint-path envelopes only' };
  const capture = (angle: number, contacts: readonly Contact[]) => {
    const poses: Pose[] = meshes.map(mesh => {
      mesh.updateWorldMatrix(true, false); mesh.geometry.computeBoundingBox(); const bounds = mesh.geometry.boundingBox ?? new Box3(), vertices: Vector3[] = [];
      for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) for (const z of [bounds.min.z, bounds.max.z]) vertices.push(new Vector3(x, y, z).applyMatrix4(mesh.matrixWorld));
      return { mesh, matrix: mesh.matrixWorld.clone(), vertices, position: mesh.getWorldPosition(new Vector3()), quaternion: mesh.getWorldQuaternion(new Quaternion()) };
    });
    return { poses, angle, contacts, roll: assembly.nativeRoll.matrixWorld.clone() };
  };
  const check = (before: ReturnType<typeof capture>, after: ReturnType<typeof capture>) => {
    const delta = Math.abs(after.angle - before.angle); stats.maximum_angle_step_rad = Math.max(stats.maximum_angle_step_rad, delta); stats.intervals++;
    const envelopes = new Map<Mesh, Mesh>();
    for (const end of after.poses) {
      const start = before.poses.find(row => row.mesh === end.mesh); if (!start) throw new CastStrandGeometryError('연속 sweep 시작 형상 필요');
      const inverse = end.quaternion.clone().invert(), points = [...start.vertices, ...end.vertices], box = new Box3().setFromPoints(points.map(point => point.clone().sub(end.position).applyQuaternion(inverse)));
      const pivot = new Vector3(...(after.angle < d.tip_z_rad - 1e-8 ? d.native_roll_center_m : d.lift_center_m));
      const radius = Math.max(...points.map(point => Math.hypot(point.x - pivot.x, point.y - pivot.y))), sagitta = equalMatrix(start.matrix, end.matrix) ? 0 : radius * (1 - Math.cos(delta / 2));
      box.expandByScalar(sagitta); const size = box.getSize(new Vector3()), center = box.getCenter(new Vector3()).applyQuaternion(end.quaternion).add(end.position);
      const proxy = new Mesh(geometry, material); proxy.name = end.mesh.name; proxy.position.copy(center); proxy.quaternion.copy(end.quaternion); proxy.scale.copy(size); proxy.updateMatrixWorld(true); envelopes.set(end.mesh, proxy);
    }
    const rollMoved = !equalMatrix(before.roll, after.roll), rollDisplacement = .20 * delta;
    const envelopeBounds = new Map([...envelopes].map(([mesh, envelope]) => [mesh, castStrandBounds(envelope)])), obstacleBounds = new Map(assembly.obstacles.map(mesh => [mesh, castStrandBounds(mesh)]));
    const relative = (pose: Pose, roll: Matrix4) => roll.clone().invert().multiply(pose.matrix);
    for (const end of after.poses) {
      const start = before.poses.find(row => row.mesh === end.mesh), envelope = envelopes.get(end.mesh); if (!start || !envelope || equalMatrix(start.matrix, end.matrix)) continue;
      if (assembly.hardware.plate.includes(end.mesh)) continue;
      for (const obstacle of assembly.obstacles) {
        if (native.has(obstacle) && rollMoved && families[0]?.has(end.mesh) && equalMatrix(relative(start, before.roll), relative(end, after.roll))) { stats.coupled_native_intervals++; continue; }
        const extra = native.has(obstacle) && rollMoved ? rollDisplacement : 0, originalScale = envelope.scale.clone();
        if (!envelopeBounds.get(end.mesh)?.clone().expandByScalar(extra).intersectsBox(obstacleBounds.get(obstacle) ?? new Box3())) continue;
        if (extra) { envelope.scale.addScalar(extra * 2); envelope.updateMatrixWorld(true); }
        stats.checked_pairs++;
        const hit = castStrandBoxIntersects(envelope, obstacle); envelope.scale.copy(originalScale); envelope.updateMatrixWorld(true);
        if (hit) throw new CastStrandGeometryError(`연속 원본·장면 sweep 간섭 ${end.mesh.name} ↔ ${obstacle.name}`);
      }
    }
    for (let i = 0; i < after.poses.length; i++) {
      const a = after.poses[i], pa = before.poses[i], ea = a ? envelopes.get(a.mesh) : null; if (!a || !pa || !ea) continue;
      for (let j = i + 1; j < after.poses.length; j++) {
        const b = after.poses[j], pb = before.poses[j], eb = b ? envelopes.get(b.mesh) : null; if (!b || !pb || !eb || equalMatrix(pa.matrix, a.matrix) && equalMatrix(pb.matrix, b.matrix)) continue;
        if (families.some(family => family.has(a.mesh) && family.has(b.mesh)) && equalMatrix(pa.matrix.clone().invert().multiply(pb.matrix), a.matrix.clone().invert().multiply(b.matrix))) continue;
        stats.checked_pairs++;
        if (!envelopeBounds.get(a.mesh)?.intersectsBox(envelopeBounds.get(b.mesh) ?? new Box3()) || !castStrandBoxIntersects(ea, eb)) continue;
        const seam = assembly.joints.find(row => row.a === a.mesh && row.b === b.mesh || row.a === b.mesh && row.b === a.mesh);
        const matches = (row: Contact) => row.a_uuid === a.mesh.uuid && row.b_uuid === b.mesh.uuid || row.a_uuid === b.mesh.uuid && row.b_uuid === a.mesh.uuid;
        const p = before.contacts.find(matches), q = after.contacts.find(matches);
        if (!seam || !p || !q) throw new CastStrandGeometryError(`연속 새 장치 sweep 간섭 ${a.mesh.name} ↔ ${b.mesh.name}`);
        const jointPath = new Box3().setFromPoints([new Vector3().fromArray(p.point_m), new Vector3().fromArray(q.point_m)]).expandByScalar(seam.radius_m);
        const overlap = new Box3().setFromObject(ea, true).intersect(new Box3().setFromObject(eb, true));
        if (!jointPath.containsBox(overlap)) throw new CastStrandGeometryError(`연속 joint envelope 초과 ${a.mesh.name} ↔ ${b.mesh.name}`);
      }
    }
  };
  return { capture, check, stats, dispose: () => { geometry.dispose(); material.dispose(); } };
}
