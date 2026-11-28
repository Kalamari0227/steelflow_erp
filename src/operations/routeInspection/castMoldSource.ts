import { Box3, BufferAttribute, Mesh, Raycaster, Vector3 } from 'three';
import type { Object3D } from 'three';
import { resolveLfTundishSource } from './lfTundishSource';
import { CAST_MOLD_DESIGN as d, CastMoldGeometryError } from './castMoldDesign';
import { castStrandMatrixPreserved } from './castStrandNative';

export function resolveCastMoldSource(world: Object3D) {
  const original = resolveLfTundishSource(world), { root } = original;
  const requireMesh = (name: string) => { const mesh = root.getObjectByName(name); if (!(mesh instanceof Mesh)) throw new CastMoldGeometryError(`원본 ${name} 필요`); return mesh; };
  const sen = requireMesh('submerged_entry_nozzle'), support = requireMesh('mold_slide_frame'), walls = ['mold_narrow_-1', 'mold_narrow_1', 'mold_broad_-1', 'mold_broad_1'].map(requireMesh);
  const senBounds = new Box3().setFromObject(sen, true);
  if (Math.abs(senBounds.min.y - d.nozzle_bottom_y) > 1e-7 || Math.abs(sen.getWorldPosition(new Vector3()).x - d.nozzle_x) > 1e-7) throw new CastMoldGeometryError('원본 capped SEN 좌표 불일치');
  const floorPositions = original.floor.geometry.getAttribute('position'), topHoleLoop: Vector3[] = [];
  for (let i = 0; i < floorPositions.count; i++) {
    const point = new Vector3().fromBufferAttribute(floorPositions, i).applyMatrix4(original.floor.matrixWorld), radius = Math.hypot(point.x - d.nozzle_x, point.z - d.z);
    if (Math.abs(point.y - original.floor_y) < 1e-7 && radius > .04 && radius < .06 && !topHoleLoop.some(p => p.distanceTo(point) < 1e-10)) topHoleLoop.push(point);
  }
  if (topHoleLoop.length !== 40) throw new CastMoldGeometryError('실제 원본 top hole40 꼭짓점 필요');
  topHoleLoop.sort((a, b) => Math.atan2(a.z - d.z, a.x - d.nozzle_x) - Math.atan2(b.z - d.z, b.x - d.nozzle_x));
  const contacts = [-.06, -.03, 0, .03, .06].flatMap(x => [-.06, -.03, 0, .03, .06].map(z => {
    const hit = new Raycaster(new Vector3(d.mold_center_x + x, 4.9, d.z + z), new Vector3(0, -1, 0), 0, .2).intersectObject(support)[0];
    if (!hit?.face || hit.faceIndex == null || Math.abs(hit.point.y - d.support_y) > 1e-7 || hit.face.normal.clone().transformDirection(support.matrixWorld).y < .999) throw new CastMoldGeometryError('collector 실제 원본 slide frame 접촉 불일치');
    return { mesh_uuid: support.uuid, geometry_uuid: support.geometry.uuid, triangle: hit.faceIndex, point_m: hit.point.toArray(), normal: hit.face.normal.clone().transformDirection(support.matrixWorld).toArray() };
  }));
  const version = (a: ReturnType<Mesh['geometry']['getAttribute']>) => a instanceof BufferAttribute ? a.version : a.data.version;
  const pins = original.meshes.map(mesh => { const position = mesh.geometry.getAttribute('position'); return { mesh, parent: mesh.parent, geometry: mesh.geometry, material: mesh.material, matrix: mesh.matrixWorld.clone(), position, version: version(position), index: mesh.geometry.index, indexVersion: mesh.geometry.index?.version ?? 0 }; });
  const preserved = () => { root.updateWorldMatrix(true, true); return original.preserved() && pins.every(p => p.mesh.parent === p.parent && p.mesh.geometry === p.geometry && p.mesh.material === p.material && castStrandMatrixPreserved(p.mesh, p.matrix) && p.mesh.geometry.getAttribute('position') === p.position && version(p.position) === p.version && p.mesh.geometry.index === p.index && (p.index?.version ?? 0) === p.indexVersion); };
  return { ...original, sen, support, walls, topHoleLoop, contacts, preserved };
}
export type CastMoldSource = ReturnType<typeof resolveCastMoldSource>;
