import { AmbientLight, Box3, BoxGeometry, Color, DirectionalLight, Matrix4, Mesh, MeshStandardMaterial, PerspectiveCamera, Quaternion, Scene, Vector3, WebGLRenderer } from 'three';
import type { Object3D } from 'three';
import { AssetRegistry } from '../../../src/operations/scene/assets/registry';
import { parseSceneFrame } from '../../../src/operations/sceneFrame';
import { evaluateMotion, parseMotionContext, parseMotionRegistryValue } from '../../../src/operations/scene/motion/contracts';
import recipes from '../../../shared/motion-recipes.json';
import proof from './scene-proof.json';
class PreviewRenderError extends Error {
    readonly name = 'PreviewRenderError';
}
function required<T>(value: T | null | undefined, label: string): T { if (value == null)
    throw new PreviewRenderError(label); return value; }
const hex = async (bytes: Uint8Array) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes).buffer))).map(b => b.toString(16).padStart(2, '0')).join('');
async function getBytes(url: string): Promise<Uint8Array> { const response = await fetch(url); if (!response.ok)
    throw new PreviewRenderError(`HTTP ${response.status}: ${url}`); return new Uint8Array(await response.arrayBuffer()); }
function effectivelyVisible(node: Object3D): boolean { let current: Object3D | null = node; while (current) {
    if (!current.visible)
        return false;
    current = current.parent;
} return true; }
async function start(): Promise<void> {
    const style = document.createElement('style');
    style.textContent = ':root{--paper:#f7f5ef;--ink:#25313d;--canvas:#e8e4d9}*{box-sizing:border-box}body{margin:0;padding:24px;background:var(--paper);color:var(--ink);font:16px/1.5 system-ui}h1{font-size:24px;margin:0}button{font:inherit;min-height:44px;padding:8px 16px;margin:8px 0}button:focus-visible{outline:3px solid #b86b00}button:hover{background:#e2dfd4}button[aria-pressed=true]{background:#d4d8da}#viewport{position:relative;width:960px;height:600px}#fingerprint{position:absolute;z-index:1;left:12px;top:8px;background:var(--paper);padding:4px 8px;font-size:12px;pointer-events:none}pre{white-space:pre-wrap}';
    document.head.append(style);
    const frameBytes = await getBytes('/api/v1/scene-frame'), frame = parseSceneFrame(frameBytes), frameSha256 = await hex(frameBytes);
    const manifestBytes = await getBytes('/assets/steelworks/manifest.json');
    if (await hex(manifestBytes) !== proof.source_files['public/assets/steelworks/manifest.json'])
        throw new PreviewRenderError('Manifest digest differs');
    const registry = new AssetRegistry(new TextDecoder().decode(manifestBytes), { origin: location.origin });
    const run = frame.world.run;
    registry.beginRun(run.id, run.bundle_hash);
    const authorization = required(frame.authorizations[0], 'server authorization'), binding = required(frame.asset_bindings[0], 'server binding');
    const { kpis: _kpis, ...snapshot } = frame.world;
    const context = parseMotionContext({ snapshot, world: frame.layout, authorizations: frame.authorizations, asset_bindings: frame.asset_bindings.map(a => a.binding) });
    const pose = evaluateMotion(authorization, context, parseMotionRegistryValue(recipes));
    const entity = registry.entity({ run_id: run.id, entity_type: 'equipment', entity_id: binding.entity_id, bundle_hash: run.bundle_hash }, proof.asset_id);
    entity.applyPose(pose);
    await entity.show(0);
    const scene = new Scene();
    scene.background = new Color('#e8e4d9');
    scene.add(entity.root);
    scene.add(new AmbientLight('#ffffff', 2));
    const light = new DirectionalLight('#ffffff', 3);
    light.position.set(-6, 12, 8);
    scene.add(light);
    const dimensions = pose.material.dimensions, material = new Mesh(new BoxGeometry(required(dimensions.length_mm, 'length') / 1000, required(dimensions.thickness_mm, 'thickness') / 1000, required(dimensions.width_mm, 'width') / 1000), new MeshStandardMaterial({ color: '#c6cdd0', metalness: .8, roughness: .38 }));
    material.position.fromArray(pose.position_m);
    material.quaternion.fromArray(pose.orientation_xyzw);
    scene.add(material);
    const camera = new PerspectiveCamera(42, 960 / 600, .1, 100);
    camera.position.set(7, 4.5, 8);
    camera.lookAt(0, 1.3, 0);
    camera.updateMatrixWorld(true);
    const renderer = new WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.setSize(960, 600);
    renderer.domElement.setAttribute('aria-label', 'schema3 실제 GLB 관측');
    required(document.getElementById('viewport'), 'viewport').append(renderer.domElement);
    const params = new URLSearchParams(location.search), captureId = required(params.get('capture'), 'capture'), attemptId = required(params.get('qa-attempt'), 'attempt');
    const fingerprint = required(document.getElementById('fingerprint'), 'fingerprint');
    fingerprint.textContent = `Step 0 · ${attemptId} · ${captureId} · ${frameSha256.slice(0, 16)}`;
    let sequence = 0;
    const draw = () => requestAnimationFrame(() => {
        scene.updateMatrixWorld(true);
        renderer.render(scene, camera);
        sequence += 1;
        const nodes = [...entity.nodes].map(([id, node]) => ({ id, matrixWorld: node.matrixWorld.toArray(), visible: effectivelyVisible(node), mesh: node instanceof Mesh }));
        const socket = required(entity.asset.sockets.find(s => s.id === 'work'), 'work socket'), parent = required(entity.nodes.get(socket.node_id), 'socket parent');
        const socketMatrix = parent.matrixWorld.clone().multiply(new Matrix4().compose(new Vector3(...socket.transform.position_m), new Quaternion(...socket.transform.rotation_xyzw), new Vector3(1, 1, 1)));
        const bounds = new Box3().setFromObject(entity.root, true);
        const sample = { captureId, attemptId, frameSha256, runId: run.id, revision: run.revision, confirmedSimMs: run.elapsed_ms, bundleHash: run.bundle_hash, entityId: binding.entity_id, lod: entity.level, drawSequence: sequence, sampledAtMs: Date.now(), nodes,
            root: entity.root.matrixWorld.toArray(), part: required(entity.nodes.get('cutting_tool'), 'moving part').matrixWorld.toArray(), socket: socketMatrix.toArray(), effectiveVisible: effectivelyVisible(entity.root), camera: { matrixWorld: camera.matrixWorld.toArray(), projectionMatrix: camera.projectionMatrix.toArray() }, material: { id: pose.material.material_id, versionId: pose.material.material_version_id, attachmentId: authorization.attachment_id, matrixWorld: material.matrixWorld.toArray(), bounds: new Box3().setFromObject(material, true).getSize(new Vector3()).toArray() }, bodyBounds: { min: bounds.min.toArray(), max: bounds.max.toArray() }, viewport: { width: 960, height: 600 } };
        renderer.domElement.dataset.miniatureSample = JSON.stringify(sample);
        requestAnimationFrame(() => { renderer.domElement.dataset.drawSequence = String(sequence); });
    });
    required(document.getElementById('target-toggle'), 'toggle').addEventListener('click', () => { entity.root.visible = !entity.root.visible; required(document.getElementById('target-toggle'), 'toggle').setAttribute('aria-pressed', String(!entity.root.visible)); draw(); });
    required(document.getElementById('status'), 'status').textContent = '실제 모델 표시';
    draw();
    addEventListener('pagehide', () => { registry.dispose(); material.geometry.dispose(); material.material.dispose(); renderer.dispose(); }, { once: true });
}
void start().catch((error: unknown) => { if (!(error instanceof Error))
    throw error; required(document.getElementById('error'), 'error').textContent = error.message; throw error; });
