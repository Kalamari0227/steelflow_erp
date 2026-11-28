import * as THREE from 'three';

export type InspectionAsset = {
  owner: string;
  support: { surface_node: string; point_m: readonly [number, number, number] };
  cutaway: { roof_node_ids: readonly string[]; interior_node_ids: readonly string[] };
};
type NodeId = (node: THREE.Object3D) => string;
type Plan = { support: string; roofs: readonly string[]; interiors: readonly string[]; direction: readonly [number, number, number] };
// Reviewed against delivery.json and the four real LOD0 GLBs. This is an authoring
// section, never a door-opening animation, production state or material witness.
const plans: Record<string, Plan> = {
  'TI-CR-05': { support: 'vaf_batch_saddle', roofs: ['vacuum_door'], interiors: ['thermal_chamber', 'vaf_batch_saddle'], direction: [.2, 1, .15] },
  'TI-SHEET-05': { support: 'vaf_batch_saddle', roofs: ['vacuum_door'], interiors: ['thermal_chamber', 'vaf_batch_saddle'], direction: [.2, 1, .15] },
  'STS-HR-09': { support: 'batch_base', roofs: ['roof', 'near_envelope'], interiors: ['thermal_chamber', 'treatment_feed'], direction: [.25, .9, -1] },
  'TI-PLATE-06': { support: 'pickling_feed_surface', roofs: ['extraction_hood'], interiors: ['acid_tank', 'pickling_feed'], direction: [.8, 1, .4] },
};
export const inspectionOwners = Object.freeze(Object.keys(plans));
function requireValue(ok: unknown, message: string): asserts ok { if (!ok) throw new Error(message); }
export function effectiveVisible(node: THREE.Object3D): boolean {
  for (let n: THREE.Object3D | null = node; n; n = n.parent) if (!n.visible) return false;
  return true;
}
function belongs(node: THREE.Object3D, ancestor: THREE.Object3D): boolean {
  for (let n: THREE.Object3D | null = node; n; n = n.parent) if (n === ancestor) return true;
  return false;
}
const tuple = (v: THREE.Vector3) => v.toArray();
const bounds = (b: THREE.Box3) => ({ min: tuple(b.min), max: tuple(b.max) });
function cameraFor(box: THREE.Box3, assembly: THREE.Box3, direction: readonly [number, number, number]) {
  const camera = new THREE.PerspectiveCamera(36, 960 / 648, .001, 10000);
  const center = box.getCenter(new THREE.Vector3());
  const radius = box.getSize(new THREE.Vector3()).length() / 2;
  const unit = new THREE.Vector3(...direction).normalize();
  // Keep camera outside the intact assembly, including for close inspection.
  let distance = radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 1.12;
  while (assembly.containsPoint(center.clone().addScaledVector(unit, distance))) distance *= 1.1;
  camera.position.copy(center).addScaledVector(unit, distance);
  camera.near = Math.max(.001, distance / 1000); camera.far = distance * 4 + assembly.getSize(new THREE.Vector3()).length();
  camera.lookAt(center); camera.updateProjectionMatrix(); camera.updateMatrixWorld(true);
  return camera;
}
function cameraRecord(camera: THREE.PerspectiveCamera) {
  return { position: tuple(camera.position), matrixWorld: camera.matrixWorld.toArray(), projectionMatrix: camera.projectionMatrix.toArray(),
    fov: camera.fov, aspect: camera.aspect, near: camera.near, far: camera.far };
}
function materialForHit(hit: THREE.Intersection<THREE.Object3D>) {
  if (!(hit.object instanceof THREE.Mesh)) return undefined;
  const material = hit.object.material;
  return Array.isArray(material) ? material[hit.face?.materialIndex ?? 0] : material;
}
function rayProbe(camera: THREE.PerspectiveCamera, target: THREE.Vector3, meshes: THREE.Mesh[], support: THREE.Object3D, nodeId: NodeId) {
  const ndc = target.clone().project(camera);
  const ray = new THREE.Raycaster(); ray.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), camera);
  // Mesh.raycast does not apply ancestor visibility; never treat hidden descendants
  // as blockers. Keep original material sides, draw ranges and triangles intact.
  const hits = ray.intersectObjects(meshes.filter(m => effectiveVisible(m) && camera.layers.test(m.layers)), false)
    .filter(h => materialForHit(h)?.visible !== false);
  const targetDistance = camera.position.distanceTo(target);
  const first = hits[0];
  const nearestSupportHit = hits.find(h => belongs(h.object, support));
  const hitRecord = (hit: THREE.Intersection<THREE.Object3D> | undefined) => hit ? {
    semanticId: nodeId(hit.object), loaderName: hit.object.name, faceIndex: hit.faceIndex ?? null,
    pointWorld: tuple(hit.point), distanceM: hit.distance,
    distanceToProbePointM: hit.point.distanceTo(target), materialSide: materialForHit(hit)?.side ?? null,
  } : null;
  const inFrustum = Math.abs(ndc.x) <= 1 && Math.abs(ndc.y) <= 1 && ndc.z >= -1 && ndc.z <= 1;
  // Require an actual target triangle at the declared/witness point, not a hit
  // somewhere else on the support, and do not accept a later support behind a blocker.
  const visibleAtPoint = !!first && belongs(first.object, support) && first.faceIndex != null &&
    first.point.distanceTo(target) <= .01 && inFrustum && first.distance >= camera.near && first.distance <= camera.far;
  return { targetWorld: tuple(target), ndc: tuple(ndc), targetDistanceM: targetDistance, inFrustum,
    visibleAtPoint, firstHit: hitRecord(first), supportHit: hitRecord(nearestSupportHit),
    hitsBeforeProbe: hits.filter(h => h.distance <= targetDistance + .01).map(hitRecord) };
}
function closestTriangle(support: THREE.Object3D, point: THREE.Vector3, nodeId: NodeId) {
  let nearest = Infinity, witness: { point: THREE.Vector3; mesh: string; faceIndex: number; vertices: number[][] } | undefined;
  const tri = new THREE.Triangle(), closest = new THREE.Vector3();
  support.traverse(node => {
    if (!(node instanceof THREE.Mesh)) return;
    requireValue(!(node instanceof THREE.SkinnedMesh) && !(node instanceof THREE.InstancedMesh), 'static support required');
    const p = node.geometry.getAttribute('position'), ix = node.geometry.index;
    for (let i = 0; i < (ix?.count ?? p.count); i += 3) {
      tri.a.fromBufferAttribute(p, ix ? ix.getX(i) : i).applyMatrix4(node.matrixWorld);
      tri.b.fromBufferAttribute(p, ix ? ix.getX(i + 1) : i + 1).applyMatrix4(node.matrixWorld);
      tri.c.fromBufferAttribute(p, ix ? ix.getX(i + 2) : i + 2).applyMatrix4(node.matrixWorld);
      tri.closestPointToPoint(point, closest);
      const distance = closest.distanceTo(point);
      if (distance < nearest) { nearest = distance; witness = { point: closest.clone(), mesh: nodeId(node), faceIndex: i / 3, vertices: [tuple(tri.a), tuple(tri.b), tuple(tri.c)] }; }
    }
  });
  requireValue(witness, 'no real support triangles');
  return { distanceM: nearest, pointWorld: tuple(witness.point), mesh: witness.mesh, faceIndex: witness.faceIndex, verticesWorld: witness.vertices };
}
export type InspectionFrame = 'normal-assembly-before' | 'normal-close' | 'section-close' | 'normal-assembly-restored';
export type PixelMedia = { mime: 'image/jpeg'; width: number; height: number; image: string; rgbaSha256: string; hud: string; renderer: string };
export type Capture = (camera: THREE.PerspectiveCamera, frame: InspectionFrame, hud: string) => Promise<PixelMedia>;

export async function inspectFamilySection(asset: InspectionAsset, root: THREE.Object3D, nodeId: NodeId, capture?: Capture) {
  const plan = plans[asset.owner]; requireValue(plan, `unsupported inspection owner: ${asset.owner}`);
  const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().every((s, i) => s === [...b].sort()[i]);
  requireValue(asset.support.surface_node === plan.support, 'reviewed support mismatch');
  requireValue(same(asset.cutaway.roof_node_ids, plan.roofs) && same(asset.cutaway.interior_node_ids, plan.interiors), 'reviewed cutaway metadata mismatch');
  root.updateMatrixWorld(true);
  const nodes: THREE.Object3D[] = [], meshes: THREE.Mesh[] = [];
  root.traverse(n => { nodes.push(n); if (n instanceof THREE.Mesh) meshes.push(n); });
  requireValue(meshes.length > 0 && meshes.length <= 2048, 'mesh budget');
  requireValue(nodes.every(effectiveVisible), 'normal assembly must be fully visible; finish/restore motion inspection first');
  const one = (id: string) => { const found = nodes.filter(n => nodeId(n) === id); requireValue(found.length === 1, `semantic match count ${id}: ${found.length}`); return found[0]!; };
  const support = one(plan.support), roofs = plan.roofs.map(one), interiors = plan.interiors.map(one);
  requireValue(interiors.some(n => belongs(support, n)), 'support outside authored interior');
  requireValue(roofs.every(n => !belongs(support, n)), 'cutaway would hide support');
  const assemblyBox = new THREE.Box3().setFromObject(root), supportBox = new THREE.Box3().setFromObject(support);
  requireValue(!assemblyBox.isEmpty() && !supportBox.isEmpty(), 'empty inspection bounds');
  requireValue([...assemblyBox.min.toArray(), ...assemblyBox.max.toArray(), ...asset.support.point_m].every(Number.isFinite), 'finite inspection coordinates required');
  const point = root.localToWorld(new THREE.Vector3(...asset.support.point_m));
  const witness = closestTriangle(support, point, nodeId);
  const fullCamera = cameraFor(assemblyBox, assemblyBox, [.7, .6, 1]);
  const closeCamera = cameraFor(supportBox.clone().expandByScalar(.12), assemblyBox, plan.direction);
  const originalVisibility = nodes.map(n => n.visible);
  const originalMatrices = nodes.map(n => n.matrix.toArray());
  const originalMaterials = meshes.map(n => n.material);
  const originalGeometry = meshes.map(n => n.geometry);
  const hidden = roofs.map(n => ({ semanticId: nodeId(n), loaderName: n.name, descendants: meshes.filter(m => belongs(m, n)).map(m => ({ semanticId: nodeId(m), loaderName: m.name })) }));
  const media: { frame: InspectionFrame; camera: ReturnType<typeof cameraRecord>; hiddenSemanticIds: string[]; hiddenLoaderNames: string[];
    visibleMeshCount: number; inFrustumMeshCount: number; pixels: PixelMedia | null; missingEvidence: string | null }[] = [];
  const frame = async (camera: THREE.PerspectiveCamera, name: InspectionFrame) => {
    const hud = `${asset.owner} | ${name === 'section-close' ? 'SECTION / AUTHORING CUTAWAY — NOT NORMAL STATE' : 'NORMAL / INTACT ASSEMBLY'} | ${plan.support} | static equipment only`;
    const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    media.push({ frame: name, camera: cameraRecord(camera), hiddenSemanticIds: nodes.filter(n => !n.visible).map(nodeId),
      hiddenLoaderNames: nodes.filter(n => !n.visible).map(n => n.name), visibleMeshCount: meshes.filter(effectiveVisible).length,
      inFrustumMeshCount: meshes.filter(n => effectiveVisible(n) && frustum.intersectsObject(n)).length,
      pixels: capture ? await capture(camera, name, hud) : null,
      missingEvidence: capture ? null : 'NO_RENDER_CAPTURE: CPU-only run; actual WebGL full-resolution pixels not collected (browser prohibited).' });
  };
  const probes = () => ({ declaredSupportPoint: rayProbe(closeCamera, point, meshes, support, nodeId),
    nearestTrianglePoint: rayProbe(closeCamera, new THREE.Vector3(...witness.pointWorld), meshes, support, nodeId) });
  const normal = probes();
  let section: ReturnType<typeof probes>;
  try {
    await frame(fullCamera, 'normal-assembly-before');
    await frame(closeCamera, 'normal-close');
    for (const n of roofs) n.visible = false;
    section = probes();
    await frame(closeCamera, 'section-close');
  } finally { nodes.forEach((n, i) => { n.visible = originalVisibility[i]!; }); }
  await frame(fullCamera, 'normal-assembly-restored');
  const restored = probes();
  const restoration = {
    visibility: nodes.every((n, i) => n.visible === originalVisibility[i]),
    localMatrices: nodes.every((n, i) => n.matrix.toArray().every((v, j) => v === originalMatrices[i]![j])),
    materials: meshes.every((n, i) => n.material === originalMaterials[i]),
    geometry: meshes.every((n, i) => n.geometry === originalGeometry[i]),
    normalRay: JSON.stringify(restored) === JSON.stringify(normal),
  };
  const visible = section.declaredSupportPoint.visibleAtPoint && witness.distanceM <= .01;
  return { owner: asset.owner, scope: 'static_authored_family_section_only', operationalAcceptance: false, materialContact: null, motionObserved: false,
    geometryStatus: visible ? 'target_triangle_visible' : 'blocked', pixelStatus: capture ? 'captured_pending_visual_review' : 'missing',
    matchedSupport: { semanticId: nodeId(support), loaderName: support.name, count: 1, declaredPointWorld: tuple(point), nearestTriangle: witness },
    authoredCutaway: { roof_node_ids: plan.roofs, interior_node_ids: plan.interiors, hidden },
    meshCount: meshes.length, triangles: meshes.reduce((sum, m) => sum + (m.geometry.index?.count ?? m.geometry.getAttribute('position').count) / 3, 0),
    assemblyBounds: bounds(assemblyBox), supportBounds: bounds(supportBox),
    cameras: { normalAssembly: cameraRecord(fullCamera), closeInspection: cameraRecord(closeCamera) },
    normal, section, restored, restoration, media,
    missingEvidence: [
      ...(!capture ? ['Actual normal/close/section/restored WebGL pixel media and independent visual review.'] : ['Independent review of actual captured pixels.']),
      ...(!visible ? [`Support-point ray remains blocked by ${section.declaredSupportPoint.firstHit?.semanticId ?? 'no hit'}; no non-authored occluder was hidden.`] : []),
      'Loaded process material, operational motion, batch contact and handoff are outside this static inspection.',
    ],
  };
}

// Uses the caller's actual renderer, scene, original materials and lights.
// HUD occupies a separate 64px band; geometry pixels are copied at native 960x648,
// never enlarged from the 320x216 contact sheet. No root isolation renders.
export function createInspectionCapture(renderer: THREE.WebGLRenderer, scene: THREE.Scene): Capture {
  return async (camera, _frame, hud) => {
    const size = renderer.getSize(new THREE.Vector2()), ratio = renderer.getPixelRatio();
    const viewport = renderer.getViewport(new THREE.Vector4()), scissor = renderer.getScissor(new THREE.Vector4());
    const scissorTest = renderer.getScissorTest(), target = renderer.getRenderTarget();
    const cubeFace = renderer.getActiveCubeFace(), mipLevel = renderer.getActiveMipmapLevel();
    try {
      renderer.setRenderTarget(null); renderer.setPixelRatio(1); renderer.setSize(960, 648, false);
      renderer.setViewport(0, 0, 960, 648); renderer.setScissorTest(false); renderer.render(scene, camera);
      const output = document.createElement('canvas'); output.width = 960; output.height = 712;
      const ctx = output.getContext('2d', { willReadFrequently: true }); requireValue(ctx, 'inspection 2D context unavailable');
      ctx.drawImage(renderer.domElement, 0, 64);
      const rgba = ctx.getImageData(0, 64, 960, 648).data;
      const rgbaSha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', rgba)), b => b.toString(16).padStart(2, '0')).join('');
      ctx.fillStyle = '#192330'; ctx.fillRect(0, 0, 960, 64); ctx.fillStyle = '#ffffff'; ctx.font = '14px system-ui';
      const [owner, state, support, scope] = hud.split(' | ');
      ctx.fillText(`${owner} | ${state}`, 12, 24); ctx.fillText(`${support} | ${scope}`, 12, 48);
      return { mime: 'image/jpeg', width: 960, height: 712, image: output.toDataURL('image/jpeg', .86), rgbaSha256, hud,
        renderer: `existing THREE.WebGLRenderer r${THREE.REVISION}; original scene/materials/lights` };
    } finally {
      renderer.setRenderTarget(target, cubeFace, mipLevel); renderer.setPixelRatio(ratio); renderer.setSize(size.x, size.y, false);
      renderer.setViewport(viewport); renderer.setScissor(scissor); renderer.setScissorTest(scissorTest);
    }
  };
}
export type FamilySectionInspection = Awaited<ReturnType<typeof inspectFamilySection>>;
