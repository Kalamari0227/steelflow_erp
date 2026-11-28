import { BoxGeometry, Group, Mesh, MeshBasicMaterial, RingGeometry } from 'three';
import { expect, it } from 'vitest';
import { routeMeshKind } from './routeSceneSemantics';
import { createLfTundishCollisionCheck } from './lfTundishGeometry';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';

it.each(['oreJourneyMaterialLocator', 'oreLoaderSampleLocator', 'oreSampleLocationIndicator'])('protects a same-name solid while allowing the actual legacy annotation ring: %s', name => {
  const material = new MeshBasicMaterial({ depthTest: false, depthWrite: false }), solid = new Mesh(new BoxGeometry(.1, .1, .1), material), ring = new Mesh(new RingGeometry(.8, 1, 24), material), world = new Group(), own = new Group();
  solid.name = name; ring.name = name; solid.position.set(800, 30, 40); ring.position.set(800, 30, 40); world.add(solid, ring); world.updateMatrixWorld(true);
  try {
    expect(routeMeshKind(solid)).toBe('static-solid'); expect(routeMeshKind(ring)).toBe('annotation');
    const check = createLfTundishCollisionCheck(world, own, [], new Mesh());
    ring.rotation.y = 1; ring.scale.setScalar(2); expect(() => check.assertPreserved()).not.toThrow();
    solid.position.y += .000001; expect(() => check.assertPreserved()).toThrow(`기존 고정 형상 변경 ${name}`);
  } finally { solid.geometry.dispose(); ring.geometry.dispose(); material.dispose(); }
});

it('requires the real legacy ring geometry and both display material flags for an untagged fallback', () => {
  const ring = new Mesh(new RingGeometry(.8, 1, 32), new MeshBasicMaterial({ depthTest: false, depthWrite: false })); ring.name = 'oreJourneyMaterialLocator';
  try {
    ring.material.depthTest = true; expect(routeMeshKind(ring)).toBe('static-solid');
    ring.material.depthTest = false; ring.material.depthWrite = true; expect(routeMeshKind(ring)).toBe('static-solid');
  } finally { ring.geometry.dispose(); ring.material.dispose(); }
});

it.each(['qualifiedProjectSamplePath', 'qualifiedOreLoaderSamplePath'])('requires the actual legacy line geometry and material for %s', name => {
  const material = new LineMaterial({ depthTest: false, depthWrite: false }), line = new Mesh(new LineSegmentsGeometry(), material), solid = new Mesh(new BoxGeometry(.1, .1, .1), material); line.name = name; solid.name = name;
  try { expect(routeMeshKind(line)).toBe('annotation'); expect(routeMeshKind(solid)).toBe('static-solid'); }
  finally { line.geometry.dispose(); solid.geometry.dispose(); material.dispose(); }
});
