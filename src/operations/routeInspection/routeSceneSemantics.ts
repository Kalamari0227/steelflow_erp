import type { Mesh, Object3D } from 'three';
import { MeshBasicMaterial, RingGeometry } from 'three';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { FIRST_LADLE_LF_DESIGN } from './firstLadleLfDesign';
import { LF_TUNDISH_DESIGN } from './lfTundishDesign';

export type RouteMeshKind = 'annotation' | 'material' | 'moving-solid' | 'static-solid';
const legacyLocators = new Set(['oreJourneyMaterialLocator', 'oreLoaderSampleLocator', 'oreSampleLocationIndicator']);
const legacyPaths = new Set(['qualifiedProjectSamplePath', 'qualifiedOreLoaderSamplePath']);
const legacySamples = new Set(['oreJourneySame20mmSample', 'oreLoaderSame20mmSample', 'representativeOreSample', 'sameTracerMoltenInventory', 'sameTracerReceivedInventory', 'sameTracerCarDrainPassage', 'sameTracerOriginalBOFInventory', 'sameTracerFirstLadlePool']);
const legacyFlow = /^sameTracer(?:Flow|BOFStream|BofFiniteFlow):\d+$/;

function legacyAnnotation(mesh: Mesh): boolean {
  const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  if (!materials.length || !materials.every(material => !material.depthTest && !material.depthWrite)) return false;
  if (legacyLocators.has(mesh.name)) return mesh.geometry instanceof RingGeometry && mesh.geometry.parameters.innerRadius === .8 && mesh.geometry.parameters.outerRadius === 1 && materials.every(material => material instanceof MeshBasicMaterial);
  return legacyPaths.has(mesh.name) && mesh.geometry instanceof LineSegmentsGeometry && materials.every(material => material instanceof LineMaterial);
}

export function routeMeshKind(mesh: Mesh, sameSampleUuid?: string): RouteMeshKind {
  if (mesh.name.startsWith('axis_') || mesh.name.endsWith('_contact')) return 'annotation';
  const ancestors: Object3D[] = [];
  for (let parent: Object3D | null = mesh; parent; parent = parent.parent) ancestors.push(parent);
  if (ancestors.some(object => object.userData.sourceSha256 === FIRST_LADLE_LF_DESIGN.source_lf_sha256 || object.userData.sourceSha256 === LF_TUNDISH_DESIGN.source_cast_sha256)) return 'static-solid';
  if (mesh.userData.footprintId || legacyAnnotation(mesh) || ancestors.some(object => object.userData.annotation === true || object.userData.routeSceneKind === 'annotation')) return 'annotation';
  if (mesh.uuid === sameSampleUuid || legacySamples.has(mesh.name) || legacyFlow.test(mesh.name) || ancestors.some(object => object.userData.routeSceneKind === 'material')) return 'material';
  if (typeof mesh.userData.motionGroup === 'string' || ancestors.some(object => object.userData.routeSceneKind === 'moving-solid')) return 'moving-solid';
  return 'static-solid';
}
