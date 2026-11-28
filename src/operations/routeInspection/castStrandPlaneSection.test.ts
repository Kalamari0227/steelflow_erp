import { Box3, BoxGeometry, ExtrudeGeometry, Mesh, MeshBasicMaterial, Shape, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { sliceCastStrandMesh } from './castStrandPlaneSection';
import { castStrandTriangles } from './castStrandGeometry';

it('retains an actual concave closed boundary instead of bridging it with a hull', () => {
  const shape = new Shape(); shape.moveTo(0, 0); for (const [x, y] of [[2, 0], [2, 1], [1, 1], [1, 2], [0, 2], [0, 0]]) if (x !== undefined && y !== undefined) shape.lineTo(x, y);
  const mesh = new Mesh(new ExtrudeGeometry(shape, { depth: .2, bevelEnabled: false }), new MeshBasicMaterial()); mesh.position.set(538, 4, 10);
  try {
    const section = sliceCastStrandMesh(mesh, 10.035), faces = castStrandTriangles(mesh);
    expect(section.kind).toBe('polygon'); expect(section.area_m2).toBeCloseTo(3, 9);
    expect(section.vertices.some(point => point.distanceTo(new Vector3(539, 5, 10.035)) < 1e-8)).toBe(true);
    for (const [a, b] of section.segments) { const middle = a.clone().lerp(b, .5); expect(Math.min(...faces.map(face => face.closestPointToPoint(middle, new Vector3()).distanceTo(middle)))).toBeLessThan(1e-8); }
  } finally { mesh.geometry.dispose(); mesh.material.dispose(); }
});

it('distinguishes real empty, face-coplanar, interior and empty transitions without an invented closing edge', () => {
  const mesh = new Mesh(new BoxGeometry(.12, .01, .12), new MeshBasicMaterial()), plane = 10.035;
  mesh.position.set(538.45, 4.815, 10); mesh.geometry.computeBoundingBox(); const local = mesh.geometry.boundingBox; if (!local) throw new Error('Actual closed source bounds required');
  const original = mesh.geometry.getAttribute('position').array.slice(), volumeArea = (local.max.x - local.min.x) * (local.max.y - local.min.y);
  try {
    for (const [offset, kind] of [[-1e-5, 'empty'], [0, 'coplanar'], [1e-5, 'polygon']] as const) {
      mesh.position.z = plane - local.max.z + offset;
      const section = sliceCastStrandMesh(mesh, plane); expect(section.kind).toBe(kind); expect(section.area_m2).toBeCloseTo(kind === 'empty' ? 0 : volumeArea, 12);
    }
    for (const [offset, kind] of [[-1e-5, 'polygon'], [0, 'coplanar'], [1e-5, 'empty']] as const) {
      mesh.position.z = plane - local.min.z + offset;
      const section = sliceCastStrandMesh(mesh, plane); expect(section.kind).toBe(kind); expect(section.area_m2).toBeCloseTo(kind === 'empty' ? 0 : volumeArea, 12);
      if (kind === 'coplanar') expect(section.segments).toHaveLength(4);
      if (kind === 'empty') expect(section.vertices).toEqual([]);
    }
    expect(mesh.geometry.getAttribute('position').array).toEqual(original);
  } finally { mesh.geometry.dispose(); mesh.material.dispose(); }
});

it('keeps a true edge or vertex tangent at zero area rather than fabricating a polygon', () => {
  const mesh = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial()); mesh.rotation.x = .4;
  try {
    for (const y of [0, .3]) {
      mesh.rotation.y = y;
      const plane = new Box3().setFromObject(mesh, true).max.z, section = sliceCastStrandMesh(mesh, plane);
      expect(section.kind).toBe('tangent'); expect(section.area_m2).toBe(0); expect(section.vertices.length).toBeGreaterThan(0);
    }
  } finally { mesh.geometry.dispose(); mesh.material.dispose(); }
});
