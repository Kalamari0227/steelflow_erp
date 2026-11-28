import { Box3, BufferGeometry, DoubleSide, Float32BufferAttribute, Group, LineBasicMaterial, LineLoop, LineSegments, Mesh, MeshBasicMaterial, ShapeUtils, Vector2, Vector3 } from 'three';
import type { CastStrandHardware } from './castStrandHardware';
import { sliceCastStrandMesh } from './castStrandPlaneSection';
import type { CastStrandPlaneSection } from './castStrandPlaneSection';
import { CAST_STRAND_DESIGN as d } from './castStrandDesign';

type Role = 'sample' | 'slot_plate' | 'collector' | 'front_pad' | 'front_stem' | 'wrist_header';
export type CastStrandSlotAnchor = { readonly id: string; readonly text: string; readonly point: Vector3; readonly dx: number; readonly dy: number; readonly align: 'left' | 'right' };
export const CAST_STRAND_SLOT_PLANE_Z_M = 10.035;

function createBody(mesh: Mesh, role: Role) {
  const colors = role === 'sample' ? ['#e16a0a', '#9c3300'] : role === 'slot_plate' ? ['#c1d1d8', '#16485e'] : role === 'collector' ? ['#cabb9c', '#655136'] : ['#dfb52f', '#68500a'];
  const fill = new Mesh(new BufferGeometry(), new MeshBasicMaterial({ color: colors[0], side: DoubleSide, depthTest: false, depthWrite: false, toneMapped: false }));
  const edgeMaterial = new LineBasicMaterial({ color: colors[1], depthTest: false, depthWrite: false, toneMapped: false }), edge = new LineLoop(new BufferGeometry(), edgeMaterial), tangent = new LineSegments(new BufferGeometry(), edgeMaterial);
  const prefix = `castStrandSlotSection:${mesh.name}`;
  fill.name = `${prefix}:fill`; edge.name = `${prefix}:actualBoundary`; tangent.name = `${prefix}:actualTangent`;
  const order = role === 'sample' ? 1080 : role === 'front_pad' ? 1060 : role === 'front_stem' || role === 'wrist_header' ? 1040 : role === 'collector' ? 1020 : 1000;
  for (const object of [fill, edge, tangent]) { object.userData = { annotation: true, display_only: true, routeSceneKind: 'annotation', source_mesh_uuid: mesh.uuid, role }; object.renderOrder = order + (object === fill ? 0 : 1); }
  const update = (section: CastStrandPlaneSection, origin: Vector3) => {
    const positions = section.vertices.flatMap(point => point.clone().sub(origin).toArray()), polygon = section.kind === 'polygon' || section.kind === 'coplanar';
    const geometry = new BufferGeometry().setAttribute('position', new Float32BufferAttribute(polygon ? positions : [], 3));
    geometry.setIndex(polygon ? ShapeUtils.triangulateShape(section.vertices.map(point => new Vector2(point.x - origin.x, point.y - origin.y)), []).flat() : []);
    fill.geometry.dispose(); fill.geometry = geometry; fill.visible = polygon;
    edge.geometry.dispose(); edge.geometry = new BufferGeometry().setAttribute('position', new Float32BufferAttribute(polygon ? positions : [], 3)); edge.visible = polygon;
    tangent.geometry.dispose(); tangent.geometry = new BufferGeometry().setAttribute('position', new Float32BufferAttribute(section.kind === 'tangent' ? section.segments.flatMap(segment => segment.flatMap(point => point.clone().sub(origin).toArray())) : [], 3)); tangent.visible = section.kind === 'tangent' && section.segments.length > 0;
  };
  return { mesh, role, fill, edge, tangent, update, dispose: () => { fill.geometry.dispose(); edge.geometry.dispose(); tangent.geometry.dispose(); fill.material.dispose(); edgeMaterial.dispose(); } };
}

export function createCastStrandSlotSection(material: Mesh, hardware: CastStrandHardware, collector: readonly Mesh[]) {
  const sources: { readonly mesh: Mesh; readonly role: Role }[] = [{ mesh: material, role: 'sample' }, ...hardware.plate.map(mesh => ({ mesh, role: 'slot_plate' as const })), ...collector.map(mesh => ({ mesh, role: 'collector' as const })), ...hardware.pads.filter(mesh => mesh.name.endsWith(':1')).map(mesh => ({ mesh, role: 'front_pad' as const })), ...hardware.stems.filter(mesh => mesh.name.endsWith(':1')).map(mesh => ({ mesh, role: 'front_stem' as const })), { mesh: hardware.header, role: 'wrist_header' }];
  const bodies = sources.map(source => createBody(source.mesh, source.role)), group = new Group(), origin = new Vector3(d.initial_center_m[0], 4.78, CAST_STRAND_SLOT_PLANE_Z_M);
  group.name = 'castStrandSlotSection'; group.userData = { annotation: true, display_only: true, routeSceneKind: 'annotation' }; group.position.copy(origin); group.visible = false;
  for (const body of bodies) group.add(body.fill, body.edge, body.tangent);
  const apply = (enabled: boolean) => {
    group.visible = enabled; if (!enabled) return null;
    const rows = bodies.map(body => {
      let section: CastStrandPlaneSection;
      try { section = sliceCastStrandMesh(body.mesh, origin.z); body.update(section, origin); }
      catch (error: unknown) {
        section = { kind: 'unsupported', vertices: [], segments: [], area_m2: 0, endpoint_weld_error_m: 0, diagnostic: error instanceof Error ? error.message : '단면 표시 계산 실패' }; body.update(section, origin);
      }
      return { body, section, bounds: new Box3().setFromPoints([...section.vertices]) };
    });
    group.updateMatrixWorld(true);
    const anchors: CastStrandSlotAnchor[] = [];
    const left = rows.find(row => row.body.mesh.name.endsWith('slottedPlateLeft')), right = rows.find(row => row.body.mesh.name.endsWith('slottedPlateRight'));
    if (left && right && !left.bounds.isEmpty() && !right.bounds.isEmpty()) {
      anchors.push({ id: 'upper', text: `판 상면 ${left.bounds.max.y.toFixed(3)}m`, point: new Vector3(left.bounds.max.x, left.bounds.max.y, origin.z), dx: -110, dy: -12, align: 'right' }, { id: 'lower', text: `판 하면 ${left.bounds.min.y.toFixed(3)}m`, point: new Vector3(left.bounds.max.x, left.bounds.min.y, origin.z), dx: -110, dy: 12, align: 'right' });
      anchors.push({ id: 'left', text: '왼쪽 슬롯 벽', point: new Vector3(left.bounds.max.x, left.bounds.getCenter(new Vector3()).y, origin.z), dx: -40, dy: 0, align: 'right' }, { id: 'right', text: '오른쪽 슬롯 벽', point: new Vector3(right.bounds.min.x, right.bounds.getCenter(new Vector3()).y, origin.z), dx: 40, dy: 0, align: 'left' });
    }
    for (const [role, id, text, dx, dy] of [['sample', 'sample', '같은 시편', 140, 10], ['front_pad', 'pad', '앞쪽 접촉 패드', 140, -18]] as const) {
      const row = rows.find(row => row.body.role === role), first = row?.section.vertices[0];
      if (row && first) anchors.push({ id, text, point: row.section.vertices.reduce((rightmost, point) => point.x > rightmost.x ? point : rightmost, first).clone(), dx, dy, align: 'left' });
    }
    const floor = rows.find(row => row.body.role === 'collector' && row.body.mesh.name.endsWith('collectorFloor'));
    if (floor && !floor.bounds.isEmpty()) anchors.push({ id: 'collector', text: '이동 collector', point: floor.bounds.getCenter(new Vector3()), dx: -160, dy: 10, align: 'right' });
    const sections = rows.map(({ body, section }) => ({ role: body.role, name: body.mesh.name, source_mesh_uuid: body.mesh.uuid, source_geometry_uuid: body.mesh.geometry.uuid, vertices_m: section.vertices.map(point => point.toArray()), boundaries_m: section.area_m2 > 0 ? [section.vertices.map(point => point.toArray())] : [], segments_m: section.segments.map(segment => segment.map(point => point.toArray())), area_m2: section.area_m2, intersection_kind: section.kind, endpoint_weld_error_m: section.endpoint_weld_error_m, diagnostic: section.diagnostic, display_mesh_uuid: body.fill.uuid, display_geometry_uuid: body.fill.geometry.uuid, display_edge_uuid: body.edge.uuid, display_edge_geometry_uuid: body.edge.geometry.uuid, display_tangent_uuid: body.tangent.uuid, displayed: body.fill.visible || body.tangent.visible }));
    const diagnostics = sections.filter(section => section.intersection_kind === 'unsupported').map(section => `${section.name}: ${section.diagnostic}`);
    return { bounds: new Box3(new Vector3(origin.x - .35, 4.50, origin.z), new Vector3(origin.x + .35, 4.995, origin.z)), anchors, observation: { active: true, display_only: true, plane_z_m: origin.z, root_uuid: group.uuid, local_origin_m: origin.toArray(), scope: '앞쪽 접촉 패드·스템·헤더, 같은 시편, 실제 슬롯4판·이동collector5부품; 반대 패드는 단면 밖, 전체 연결은 FOLLOW', method: 'actual transformed triangle/plane segments, coplanar internal edges removed, closed boundary; no hull', outline: '1 display pixel derived boundary, physical thickness unchanged', caption_reserved_px: 90, sections, valid: diagnostics.length === 0 && sections.length === 13, diagnostics } };
  };
  return { group, apply, dispose: () => { group.removeFromParent(); bodies.forEach(body => body.dispose()); } };
}
