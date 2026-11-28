import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { z } from 'zod';
import { nativeForOwner, nativeView, setMaterialSources } from './native-observation';
import { inspectFamilySection, inspectionOwners, createInspectionCapture } from './family-inspection';
import { inspectAuthoredClips, legacyManifestSchema, legacyOwners, posePhases } from './authored-motion';

const vector = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const artifact = z.object({ path: z.string(), sha256: z.string().regex(/^[a-f0-9]{64}$/) });
const assetSchema = z.object({ family: z.enum(['stainless', 'titanium']), input_form: z.string(), output_form: z.string(), owner: z.string(), variant: z.string(), source: artifact,
  lods: z.array(artifact.extend({ level: z.number().int().min(0).max(2), node_ids: z.array(z.string()).max(2048) })).length(3),
  parts: z.array(z.object({ function: z.string(), node_id: z.string(), axis: vector, motion_status: z.string() })).max(256),
  cutaway: z.object({ roof_node_ids: z.array(z.string()).max(32), interior_node_ids: z.array(z.string()).max(32) }).optional(),
  support: z.object({ surface_node: z.string(), form: z.string(), kind: z.string(), point_m: vector }),
});
export type CandidateAsset = z.infer<typeof assetSchema>;
const limits = { glbBytes: 16 * 1024 * 1024, nodes: 2048, triangles: 500_000, meshInstances: 2048 } as const;
const directions = [['front', 0, .45, 1], ['side', 1, .45, 0], ['rear', -.75, .65, -1]] as const;
const gltfNodeSchema = z.object({ name: z.string().optional(), extras: z.object({ semantic_id: z.string().optional() }).optional() });
function ensure(ok: unknown, message: string): asserts ok { if (!ok) throw new Error(message); }
function canvas(id: string) { const node = document.getElementById(id); ensure(node instanceof HTMLCanvasElement, `missing canvas ${id}`); return node; }
const renderCanvas = canvas('render'), sheet = canvas('sheet');
function context2d(target: HTMLCanvasElement) { const result = target.getContext('2d', { willReadFrequently: true }); ensure(result, '2D context unavailable'); return result; }
const context = context2d(sheet);
const pixels = document.createElement('canvas'); pixels.width = 320; pixels.height = 216;
const pixelContext = context2d(pixels);
const renderer = new THREE.WebGLRenderer({ canvas: renderCanvas, antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(1); renderer.setSize(320, 216, false); renderer.setClearColor(0xe8edf2);
const scene = new THREE.Scene();
scene.add(new THREE.HemisphereLight(0xffffff, 0x526070, 2.4));
const light = new THREE.DirectionalLight(0xffffff, 3); light.position.set(6, 10, 8); scene.add(light);
const camera = new THREE.PerspectiveCamera(36, 320 / 216, .01, 10000);
const loader = new GLTFLoader();
// A parse must never fetch an unverified external buffer, image, or decoder.
loader.manager.setURLModifier(() => { throw new Error('GLB external resource refused'); });
let busy = false;
let legacyManifest: Promise<{ manifest: z.infer<typeof legacyManifestSchema>; sha256: string }> | undefined;
async function originalLegacyContract(asset: CandidateAsset, lod: CandidateAsset['lods'][number]) {
  if (!legacyOwners.some(owner => owner === asset.owner)) return null;
  legacyManifest ??= (async () => {
    const response = await fetch('/assets/steelworks/stainless/manifest.json', { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(20000) });
    ensure(response.ok && response.body, 'original legacy manifest HTTP');
    const reader = response.body.getReader(), chunks: Uint8Array[] = []; let count = 0;
    try {
      for (;;) { const row = await reader.read(); if (row.done) break; count += row.value.length; ensure(count <= 8 * 1024 * 1024, 'manifest byte budget'); chunks.push(row.value); }
      const bytes = new Uint8Array(count); let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
      const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
      return { manifest: legacyManifestSchema.parse(JSON.parse(new TextDecoder().decode(bytes))), sha256 };
    } finally { chunks.length = 0; await reader.cancel(); reader.releaseLock(); }
  })();
  const source = await legacyManifest;
  const contract = source.manifest.assets.find(a => a.placement_ids.includes('equipment:' + asset.owner));
  ensure(contract && contract.variant === asset.variant && contract.source.artifact.sha256 === asset.source.sha256 && contract.source.artifact.path === asset.source.path, 'original legacy source/variant identity');
  const originalLod = contract.lods.find(l => l.level === lod.level);
  ensure(originalLod?.artifact.sha256 === lod.sha256 && originalLod.artifact.path === lod.path, 'original legacy LOD identity');
  return { contract, manifest: { path: 'public/assets/steelworks/stainless/manifest.json', sha256: source.sha256 } };
}

const bounds = (box: THREE.Box3) => ({ min: box.min.toArray(), max: box.max.toArray() });
function effectiveVisible(node: THREE.Object3D): boolean { for (let n: THREE.Object3D | null = node; n; n = n.parent) if (!n.visible) return false; return true; }

async function verifiedBytes(ref: z.infer<typeof artifact>) {
  ensure(/^public\/assets\/[a-zA-Z0-9_./-]+\.glb$/.test(ref.path) && !ref.path.includes('..'), 'unsafe GLB path');
  const response = await fetch('/' + ref.path.slice('public/'.length), { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(20000) });
  ensure(response.ok && response.body, `GLB HTTP ${response.status}`);
  const reader = response.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength; ensure(size <= limits.glbBytes, 'GLB byte budget'); chunks.push(value);
    }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
    ensure(digest === ref.sha256, `GLB hash mismatch: ${ref.path}`);
    const header = new DataView(bytes.buffer);
    ensure(size >= 20 && header.getUint32(0, true) === 0x46546c67 && header.getUint32(4, true) === 2 && header.getUint32(8, true) === size && header.getUint32(16, true) === 0x4e4f534a, 'GLB v2 header');
    const jsonLength = header.getUint32(12, true); ensure(20 + jsonLength <= size, 'GLB JSON length');
    const json = z.object({ nodes: z.array(z.unknown()).max(limits.nodes),
      buffers: z.array(z.object({ uri: z.string().optional() })),
      images: z.array(z.object({ uri: z.string().optional() })).optional(),
    }).parse(JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength))));
    ensure(json.buffers.every(b => b.uri === undefined) && (json.images ?? []).every(i => i.uri === undefined), 'only embedded GLB resources allowed');
    return bytes.buffer;
  } finally { chunks.length = 0; await reader.cancel(); reader.releaseLock(); }
}

function dispose(root: THREE.Object3D) {
  const geometries = new Set<THREE.BufferGeometry>(), materials = new Set<THREE.Material>(), textures = new Set<THREE.Texture>();
  root.traverse(node => { if (node instanceof THREE.Mesh) {
    geometries.add(node.geometry);
    for (const material of Array.isArray(node.material) ? node.material : [node.material]) materials.add(material);
  } });
  for (const material of materials) for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value);
  for (const texture of textures) { const image: unknown = texture.source.data; if (image instanceof ImageBitmap) image.close(); texture.dispose(); }
  for (const material of materials) material.dispose();
  for (const geometry of geometries) geometry.dispose();
  root.removeFromParent(); root.clear(); geometries.clear(); materials.clear(); textures.clear(); renderer.renderLists.dispose();
}

async function inspectLod(asset: CandidateAsset, lod: CandidateAsset['lods'][number], baseline: Map<string, ImageData>) {
  let bytes: ArrayBuffer | null = await verifiedBytes(lod);
  const gltf = await loader.parseAsync(bytes, ''); bytes = null;
  const root = gltf.scene;
  try {
    const sourceNodes = z.object({ nodes: z.array(gltfNodeSchema) }).parse(gltf.parser.json).nodes;
    const nodeId = (node: THREE.Object3D) => {
      const index = gltf.parser.associations.get(node)?.nodes;
      const source = index === undefined ? undefined : sourceNodes[index];
      return source?.extras?.semantic_id ?? source?.name ?? node.name;
    };
    root.updateMatrixWorld(true);
    const meshes: THREE.Mesh[] = [], nodes: { id: string; loaderName: string; matrix: number[]; matrixWorld: number[]; effectiveVisible: boolean; bounds: ReturnType<typeof bounds> | null }[] = [];
    root.traverse(node => {
      if (node instanceof THREE.Mesh) meshes.push(node);
      nodes.push({ id: nodeId(node), loaderName: node.name, matrix: node.matrix.toArray(), matrixWorld: node.matrixWorld.toArray(), effectiveVisible: effectiveVisible(node), bounds: node instanceof THREE.Mesh ? bounds(new THREE.Box3().setFromObject(node)) : null });
    });
    ensure(nodes.length <= limits.nodes && meshes.length > 0 && meshes.length <= limits.meshInstances, 'loaded node/mesh budget');
    let triangles = 0;
    for (const mesh of meshes) {
      const instances = mesh instanceof THREE.InstancedMesh ? mesh.count : 1;
      triangles += (mesh.geometry.index?.count ?? mesh.geometry.getAttribute('position').count) / 3 * instances;
    }
    ensure(Number.isInteger(triangles) && triangles > 0 && triangles <= limits.triangles, 'triangle budget or unsupported topology');
    const box = new THREE.Box3().setFromObject(root), center = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
    ensure(!box.isEmpty() && [...box.min.toArray(), ...box.max.toArray()].every(Number.isFinite) && size.length() > 0, 'finite nonempty geometry');
    const missingNodeIds = lod.node_ids.filter(id => !nodes.some(n => n.id === id));
    // This is the distance from the declared asset-local point to real support triangles,
    // not a material contact or acceptance witness. No material is created here.
    const supportNodes: THREE.Object3D[] = [];
    root.traverse(node => { if (nodeId(node) === asset.support.surface_node) supportNodes.push(node); });
    const point = root.localToWorld(new THREE.Vector3(...asset.support.point_m));
    let nearest = Infinity; const closest = new THREE.Vector3(), triangle = new THREE.Triangle();
    for (const support of supportNodes) support.traverse(node => { if (node instanceof THREE.Mesh) {
      ensure(!(node instanceof THREE.SkinnedMesh) && !(node instanceof THREE.InstancedMesh), 'support distance requires static triangles');
      const position = node.geometry.getAttribute('position'), index = node.geometry.index;
      for (let i = 0; i < (index?.count ?? position.count); i += 3) {
        triangle.a.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(node.matrixWorld);
        triangle.b.fromBufferAttribute(position, index ? index.getX(i + 1) : i + 1).applyMatrix4(node.matrixWorld);
        triangle.c.fromBufferAttribute(position, index ? index.getX(i + 2) : i + 2).applyMatrix4(node.matrixWorld);
        nearest = Math.min(nearest, triangle.closestPointToPoint(point, closest).distanceTo(point));
      }
    } });
    scene.add(root);
    const views = [];
    for (const [column, [direction, x, y, z]] of directions.entries()) {
      const radius = size.length() / 2, distance = radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 1.12;
      camera.position.copy(center).add(new THREE.Vector3(x, y, z).normalize().multiplyScalar(distance)); camera.near = Math.max(.001, distance / 1000); camera.far = distance * 4 + radius;
      camera.lookAt(center); camera.updateProjectionMatrix(); camera.updateMatrixWorld(true);
      renderer.render(scene, camera); pixelContext.drawImage(renderCanvas, 0, 0);
      const visible = pixelContext.getImageData(0, 0, 320, 216);
      const imageSha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', visible.data)), b => b.toString(16).padStart(2, '0')).join('');
      const previous = baseline.get(direction); let changedFromLod0Pixels: number | null = previous ? 0 : null;
      if (previous) for (let i = 0; i < visible.data.length; i += 4) if (Math.abs((visible.data[i] ?? 0) - (previous.data[i] ?? 0)) + Math.abs((visible.data[i + 1] ?? 0) - (previous.data[i + 1] ?? 0)) + Math.abs((visible.data[i + 2] ?? 0) - (previous.data[i + 2] ?? 0)) > 24) changedFromLod0Pixels = (changedFromLod0Pixels ?? 0) + 1;
      if (lod.level === 0) baseline.set(direction, visible);
      context.drawImage(renderCanvas, column * 320, lod.level * 248 + 32);
      const priorVisibility = root.visible; root.visible = false;
      try { renderer.render(scene, camera); pixelContext.drawImage(renderCanvas, 0, 0); }
      finally { root.visible = priorVisibility; }
      const hidden = pixelContext.getImageData(0, 0, 320, 216); let changedPixels = 0;
      for (let i = 0; i < visible.data.length; i += 4) if (Math.abs((visible.data[i] ?? 0) - (hidden.data[i] ?? 0)) + Math.abs((visible.data[i + 1] ?? 0) - (hidden.data[i + 1] ?? 0)) + Math.abs((visible.data[i + 2] ?? 0) - (hidden.data[i + 2] ?? 0)) > 24) changedPixels++;
      renderer.render(scene, camera);
      const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      const ray = new THREE.Raycaster();
      const probes = supportNodes.map(node => {
        const target = new THREE.Box3().setFromObject(node).getCenter(new THREE.Vector3());
        ray.set(camera.position, target.sub(camera.position).normalize());
        const hit = ray.intersectObjects(meshes, false).find(h => effectiveVisible(h.object));
        return { node: asset.support.surface_node, firstHit: hit?.object.name ?? null, supportHit: hit ? supportNodes.some(s => { let n: THREE.Object3D | null = hit.object; while (n) { if (n === s) return true; n = n.parent; } return false; }) : false };
      });
      views.push({ direction, imageSha256, changedFromLod0Pixels, lodPixelComparison: 'independently framed; includes framing changes, not a fixed-camera similarity score', changedPixels, totalPixels: 320 * 216, cameraMatrixWorld: camera.matrixWorld.toArray(), projectionMatrix: camera.projectionMatrix.toArray(), inFrustumMeshCount: meshes.filter(m => frustum.intersectsObject(m) && effectiveVisible(m)).length, supportCenterRayProbes: probes });
      context.fillStyle = '#192330'; context.font = '13px system-ui';
      context.fillText(`${asset.owner} L${lod.level} ${direction} / ${triangles} tri`, column * 320 + 6, lod.level * 248 + 21);
    }
    const legacy = await originalLegacyContract(asset, lod);
    const motionSheets = new Map<string, string>(), posePixels = new Map<string, ImageData>();
    const motionCanvas = document.createElement('canvas'); motionCanvas.width = 320 * posePhases.length; motionCanvas.height = 744;
    const motionContext = context2d(motionCanvas);
    let authoredMotion;
    try {
      authoredMotion = legacy ? await inspectAuthoredClips(root, gltf.animations, legacy.contract, async frame => {
        if (frame.column === 0) { posePixels.clear(); motionContext.fillStyle = '#eef1f4'; motionContext.fillRect(0, 0, motionCanvas.width, motionCanvas.height); }
        const target = frame.envelope.getCenter(new THREE.Vector3()), radius = frame.envelope.getSize(new THREE.Vector3()).length() / 2;
        const distance = radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 1.12;
        const poseViews = [];
        for (const [row, [direction, x, y, z]] of directions.entries()) {
          camera.position.copy(target).add(new THREE.Vector3(x, y, z).normalize().multiplyScalar(distance));
          camera.near = Math.max(.001, distance / 1000); camera.far = distance * 4 + radius;
          camera.lookAt(target); camera.updateProjectionMatrix(); camera.updateMatrixWorld(true); renderer.render(scene, camera);
          motionContext.drawImage(renderCanvas, frame.column * 320, row * 248 + 32);
          pixelContext.drawImage(renderCanvas, 0, 0); const actualPixels = pixelContext.getImageData(0, 0, 320, 216);
          const first = posePixels.get(direction) ?? actualPixels; if (frame.column === 0) posePixels.set(direction, actualPixels);
          let changedFromSourceStartPixels = 0;
          for (let i = 0; i < actualPixels.data.length; i += 4) if (Math.abs((actualPixels.data[i] ?? 0) - (first.data[i] ?? 0)) + Math.abs((actualPixels.data[i + 1] ?? 0) - (first.data[i + 1] ?? 0)) + Math.abs((actualPixels.data[i + 2] ?? 0) - (first.data[i + 2] ?? 0)) > 24) changedFromSourceStartPixels++;
          const priorVisible = root.visible; root.visible = false;
          try { renderer.render(scene, camera); pixelContext.drawImage(renderCanvas, 0, 0); } finally { root.visible = priorVisible; }
          const emptyPixels = pixelContext.getImageData(0, 0, 320, 216); let visiblePixels = 0;
          for (let i = 0; i < actualPixels.data.length; i += 4) if (Math.abs((actualPixels.data[i] ?? 0) - (emptyPixels.data[i] ?? 0)) + Math.abs((actualPixels.data[i + 1] ?? 0) - (emptyPixels.data[i + 1] ?? 0)) + Math.abs((actualPixels.data[i + 2] ?? 0) - (emptyPixels.data[i + 2] ?? 0)) > 24) visiblePixels++;
          renderer.render(scene, camera);
          const imageSha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', actualPixels.data)), b => b.toString(16).padStart(2, '0')).join('');
          poseViews.push({ direction, imageSha256, changedFromSourceStartPixels, visiblePixels, cameraMatrixWorld: camera.matrixWorld.toArray(), projectionMatrix: camera.projectionMatrix.toArray() });
          motionContext.fillStyle = '#192330'; motionContext.font = '10px system-ui';
          motionContext.fillText(`${frame.clip} / L${lod.level} / ${direction}`, frame.column * 320 + 4, row * 248 + 12);
          motionContext.fillText(`${frame.phase} @ ${frame.timeS.toFixed(4)}s`, frame.column * 320 + 4, row * 248 + 26);
        }
        if (frame.column === posePhases.length - 1) motionSheets.set(frame.clip, motionCanvas.toDataURL('image/jpeg', .86));
        return { views: poseViews };
      }) : null;
    } finally { posePixels.clear(); motionCanvas.width = 0; motionCanvas.height = 0; }
    const motionObservation = authoredMotion ? { ...authoredMotion, manifest: legacy?.manifest ?? null,
      clips: authoredMotion.clips.map(clip => ({ ...clip, image: motionSheets.get(clip.name) ?? null })) } : null;
    const motionObserved = motionObservation?.authoredMotionObserved ?? false;
    let sectionInspection = null;
    if (inspectionOwners.includes(asset.owner)) {
      ensure(asset.cutaway, 'missing authored cutaway: ' + asset.owner);
      try { sectionInspection = await inspectFamilySection({ owner: asset.owner, support: asset.support, cutaway: asset.cutaway }, root, nodeId, createInspectionCapture(renderer, scene)); }
      finally { renderer.render(scene, camera); }
    }
    return { level: lod.level, path: lod.path, sha256: lod.sha256, meshCount: meshes.length, triangles, bounds: bounds(box), nodes, missingNodeIds, views, sectionInspection,
      parts: asset.parts.map(p => ({ ...p, matchedNodes: nodes.filter(n => n.id === p.node_id), motionObserved: motionObservation?.clips.some(c => c.authoredMotionObserved && c.part.node_id === p.node_id) ?? false })),
      support: { ...asset.support, matchedNodes: supportNodes.length, declaredPointWorld: point.toArray(), nearestTriangleDistanceM: Number.isFinite(nearest) ? nearest : null, materialContact: null, operationalAcceptance: false, scope: 'static_support_mesh_only', pointConvention: 'point_m interpreted in loaded GLTF scene-local coordinates; no independent source-frame assertion' }, animationsInFile: gltf.animations.map(a => a.name), motionObserved, authoredMotion: motionObservation, fullCycleObserved: false, hardwareStateActivationObserved: false, heldPose: motionObserved ? 'decoded_rest_after_independent_source_clips' : 'unchanged_last_supported_decoded_pose' };
  } finally { for (const loadedScene of gltf.scenes) dispose(loadedScene); gltf.parser.associations.clear(); gltf.scenes.length = 0; gltf.animations.length = 0; }
}

async function inspectVariant(input: unknown) {
  ensure(!busy, 'inspection already active'); busy = true;
  const baseline = new Map<string, ImageData>();
  try {
    const asset = assetSchema.parse(input);
    ensure(new Set(asset.lods.map(l => l.level)).size === 3, 'three distinct LODs required');
    context.fillStyle = '#eef1f4'; context.fillRect(0, 0, sheet.width, sheet.height);
    const lods = [];
    for (const lod of [...asset.lods].sort((a, b) => a.level - b.level)) lods.push(await inspectLod(asset, lod, baseline));
    const materialInspection = nativeForOwner(asset, lods);
    const image = sheet.toDataURL('image/jpeg', .86);
    const result = { materialInspection, owner: asset.owner, variant: asset.variant, source: asset.source, scope: 'candidate_authoring_only', operationalAcceptance: false, visualApproval: 'pending_independent_review', limits, lods, image };
    const selection = document.getElementById('authored-selection'), motionImage = document.getElementById('authored-sheet'), motionScope = document.getElementById('motion-scope');
    ensure(selection instanceof HTMLSelectElement && motionImage instanceof HTMLImageElement && motionScope, 'authored clip display missing');
    const options = lods.flatMap(l => (l.authoredMotion?.clips ?? []).map(c => ({ label: `LOD ${l.level} / ${c.name}`, image: c.image })));
    selection.replaceChildren(...options.map((o, i) => { const option = document.createElement('option'); option.value = String(i); option.textContent = o.label; return option; }));
    selection.disabled = options.length === 0; motionImage.hidden = options.length === 0;
    const show = () => { const current = options[Number(selection.value)]; if (current?.image) motionImage.src = current.image; else motionImage.removeAttribute('src'); };
    selection.onchange = show; show();
    motionScope.textContent = options.length ? '실제 원본 클립의 독립 관측입니다. 제작 범위·유지·복귀만 확인하며 장입·가스 활성화·전체 사이클은 미확인입니다.' : '정적 후보는 마지막 지원 자세를 유지합니다. 독립 클립·작동 거리·장입 상태는 생성하지 않습니다.';
    const status = document.getElementById('status'), summary = document.getElementById('summary');
    if (status) status.textContent = `${asset.owner}: 실제 후보 표시`;
    if (summary) summary.textContent = JSON.stringify({ owner: asset.owner, native: nativeView(materialInspection), socket: { semanticNode: asset.support.surface_node, declaredPointM: asset.support.point_m, convention: 'loaded scene local; placement and material world pose unknown', nearestRestTriangleM: lods.map(l => l.support.nearestTriangleDistanceM), materialContact: null }, source: asset.source, triangles: lods.map(l => l.triangles), operationalAcceptance: false }, null, 2);
    return result;
  } finally { baseline.clear(); busy = false; pixels.width = 320; }
}
export type CandidateInspection = Awaited<ReturnType<typeof inspectVariant>>;
declare global { interface Window { alloyCandidate: { inspectVariant: typeof inspectVariant; setMaterialSources: typeof setMaterialSources; dispose: () => void } } }
window.alloyCandidate = { inspectVariant, setMaterialSources, dispose: () => { ensure(!busy, 'inspection active'); const select = document.getElementById('authored-selection'); if (select instanceof HTMLSelectElement) select.onchange = null; document.getElementById('authored-sheet')?.removeAttribute('src'); renderer.dispose(); renderer.forceContextLoss(); sheet.width = 0; sheet.height = 0; pixels.width = 0; pixels.height = 0; } };
const status = document.getElementById('status'); if (status) status.textContent = '검사기 준비 완료';
