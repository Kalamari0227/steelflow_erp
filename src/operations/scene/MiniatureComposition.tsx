import { useEffect, useRef, useState } from 'react';
import {
  AmbientLight, Box3, BufferGeometry, Color, DirectionalLight, DoubleSide, Group,
  Mesh, MeshBasicMaterial, MeshStandardMaterial, OrthographicCamera, PlaneGeometry, Raycaster, Scene,
  Vector3, WebGLRenderer,
} from 'three';
import type { FactorySceneFrame } from '../sceneFrame';
import { AssetRegistry } from './assets/registry';
import type { AssetEntity } from './assets/registry';
import { validateMiniatureFraming, visualTokens } from './visualTokens';
import coverage from '../../../shared/coverage-registry.json';
import { fitMiniatureCamera, projectMiniatureBox, rectanglesOverlap } from './miniatureCompositionMath';
import type { MiniatureView, SceneTarget } from './miniatureCompositionMath';

const views = [{ id: 'overview', label: '공장 전경' }, { id: 'stage', label: '열연 작업부' }, { id: 'detail', label: '소재·접점 상세' }] as const;
const required = <T,>(value: T | undefined | null, name: string): T => {
  if (value == null) throw new Error('Missing storyboard ' + name);
  return value;
};
export type StoryboardAssets = readonly { entity_id: string; asset_id: string }[];
export type StoryboardController = {
  scene: Scene;
  material: Mesh<BufferGeometry, MeshStandardMaterial>;
  capture: () => ReturnType<typeof createObservation>;
  redraw: () => void;
};
type Props = {
  frame: FactorySceneFrame;
  frameHash: string;
  sourceHash: string;
  manifest: string;
  assets: StoryboardAssets;
  geometry: BufferGeometry;
  materialPosition: readonly number[];
  onReady: (controller: StoryboardController) => void;
};

function createObservation(frame: FactorySceneFrame, frameHash: string, sourceHash: string,
  entities: ReadonlyMap<string, AssetEntity>, material: Mesh, camera: OrthographicCamera,
  targets: SceneTarget[], viewport: HTMLElement, view: MiniatureView, contact: Vector3, visiblePixels: Record<string, number>) {
  const width = viewport.clientWidth, height = viewport.clientHeight, origin = viewport.getBoundingClientRect();
  const occluders = [...document.querySelectorAll<HTMLElement>('[data-storyboard-occluder]')].map(element => {
    const rect = element.getBoundingClientRect();
    return { x: rect.x - origin.x, y: rect.y - origin.y, width: rect.width, height: rect.height };
  }).filter(rect => rect.width > 0 && rect.height > 0);
  if (!material.visible || !material.parent || material.userData.materialId !== frame.world.materials[0]?.id ||
    material.userData.versionId !== frame.world.materials[0]?.current_version_id || material.userData.attachmentId !== frame.world.attachments[0]?.id ||
    material.userData.frameHash !== frameHash || material.userData.sourceHash !== sourceHash) throw new Error('actual_material_identity_changed');
  for (const [id, entity] of entities) if (entity.identity.run_id !== frame.world.run.id || entity.identity.bundle_hash !== frame.world.run.bundle_hash || entity.identity.entity_id !== id || !entity.root.visible || !entity.root.parent) throw new Error('actual_asset_identity_changed');
  const stamp = { run: frame.world.run.id, revision: frame.world.run.revision,
    sim_ms: frame.world.run.elapsed_ms, bundle: frame.world.run.bundle_hash, source: sourceHash };
  const scale = material.getWorldScale(new Vector3()).toArray();
  if (scale.some(value => Math.abs(value - 1) > 1e-10)) throw new Error('physical_scale_changed');
  const observedTargets = targets.map(target => {
    let bounds = projectMiniatureBox(target.box, camera, width, height);
    if (target.role === 'selected_marker') {
      const marker = required(viewport.querySelector<HTMLElement>('.miniature-selected-marker'), 'selected marker').getBoundingClientRect();
      const point = required(viewport.querySelector<HTMLElement>('.miniature-selected-point'), 'selected point').getBoundingClientRect();
      bounds = { x: Math.min(marker.x, point.x) - origin.x, y: Math.min(marker.y, point.y) - origin.y,
        width: Math.max(marker.right, point.right) - Math.min(marker.x, point.x), height: Math.max(marker.bottom, point.bottom) - Math.min(marker.y, point.y) };
    }
    let domOccluded = false;
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) {
      const px = origin.x + bounds.x + bounds.width * (x + .5) / 5, py = origin.y + bounds.y + bounds.height * (y + .5) / 5;
      const top = document.elementFromPoint(px, py);
      if (top && top !== viewport.querySelector('canvas')) domOccluded = true;
    }
    if (target.object && (visiblePixels[target.id] ?? 0) < 3) throw new Error('actual_target_pixels_missing:' + target.id);
    return { role: target.role, id: target.id, bounds, occluded: domOccluded || occluders.some(rect => rectanglesOverlap(rect, bounds)) };
  });
  const framing = { view, viewport: { width, height }, safeRect: { x: 12, y: 12, width: width - 24, height: height - 24 },
    occluders, physicalScale: 1, materialDimensionConversion: 'mm_divided_by_1000', confirmed: stamp, observed: stamp, targets: observedTargets };
  validateMiniatureFraming(framing);
  let selectionMarker: { actual: number[]; projected: number[]; errorPx: number } | null = null;
  if (view === 'overview') {
    const point = required(viewport.querySelector<HTMLElement>('.miniature-selected-point'), 'selected point').getBoundingClientRect();
    const actual = [point.x + point.width / 2 - origin.x, point.y + point.height / 2 - origin.y];
    const center = new Box3().setFromObject(material, true).getCenter(new Vector3()).project(camera);
    const projected = [(center.x + 1) * width / 2, (1 - center.y) * height / 2];
    const errorPx = Math.hypot((actual[0] ?? 0) - (projected[0] ?? 0), (actual[1] ?? 0) - (projected[1] ?? 0));
    if (errorPx > .5) throw new Error('selection_marker_misaligned');
    for (const label of viewport.querySelectorAll<HTMLElement>('.miniature-zone-label:not([hidden])')) {
      const rect = label.getBoundingClientRect();
      if (rectanglesOverlap(rect, point)) throw new Error('selection_marker_label_overlap');
    }
    selectionMarker = { actual, projected, errorPx };
  }
  const coiler = required(entities.get('CS-HR-06'), 'coiler');
  const roller = required(coiler.nodes.get('feed_roller_idler_0'), 'feed roller');
  const ray = new Raycaster(new Vector3(contact.x, contact.y + 3, contact.z), new Vector3(0, -1, 0));
  const rollerHits = ray.intersectObject(roller, true);
  if (!rollerHits.length) throw new Error('roller_contact_not_observed');
  const rollerTop = Math.max(...rollerHits.map(hit => hit.point.y));
  const hits = ray.intersectObject(material);
  if (!hits.length) throw new Error('material_contact_not_observed');
  const materialBottom = Math.min(...hits.map(hit => hit.point.y));
  const distance = Math.abs(materialBottom - rollerTop);
  if (distance > 0.01) throw new Error('material_contact_gap');
  return { frameHash, framing, selectionMarker, contact: { rollerTop, materialBottom, distance, point: contact.toArray() },
    materialId: material.userData.materialId, versionId: material.userData.versionId,
    attachmentId: material.userData.attachmentId, materialMatrix: material.matrixWorld.toArray(), visiblePixels,
    materialVertices: Array.from(material.geometry.getAttribute('position').array),
    geometry: material.geometry.userData, cameraMatrix: camera.matrixWorld.toArray(), projectionMatrix: camera.projectionMatrix.toArray(),
    entities: [...entities].map(([id, entity]) => ({ id, identity: entity.identity, matrix: entity.root.matrixWorld.toArray(),
      nodes: [...entity.nodes].map(([nodeId, node]) => ({ id: nodeId, matrix: node.matrixWorld.toArray() })) })) };
}

export function MiniatureComposition(props: Props) {
  const viewport = useRef<HTMLDivElement>(null);
  const selectView = useRef<(view: MiniatureView) => void>(() => {});
  const [view, setView] = useState<MiniatureView>('overview');
  const [status, setStatus] = useState('실제 열연 모델을 읽는 중');
  const stock = required(props.frame.world.materials[0], 'selected stock');
  useEffect(() => {
    const host = required(viewport.current, 'viewport');
    const registry = new AssetRegistry(props.manifest, { origin: location.origin });
    const scene = new Scene();
    scene.background = new Color(visualTokens.palette.background);
    const entities = new Map<string, AssetEntity>(), context = new Group();
    scene.add(context);
    registry.beginRun(props.frame.world.run.id, props.frame.world.run.bundle_hash);
    const camera = new OrthographicCamera(-10, 10, 10, -10, 0.01, 20000);
    const renderer = new WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.setClearColor(visualTokens.palette.background);
    renderer.domElement.setAttribute('aria-label', '열연 미니어처 정적 검증 장면');
    host.append(renderer.domElement);
    scene.add(new AmbientLight(visualTokens.lighting.fillColor, 1.8));
    const light = new DirectionalLight(visualTokens.lighting.keyColor, visualTokens.lighting.keyIntensity);
    light.position.set(-6, 12, 8);
    scene.add(light);
    const material = new Mesh(props.geometry, new MeshStandardMaterial({
      color: visualTokens.palette.hotMetal, metalness: 0.35, roughness: 0.55, side: DoubleSide,
    }));
    material.userData = { materialId: stock.id, versionId: stock.current_version_id, attachmentId: props.frame.world.attachments[0]?.id, frameHash: props.frameHash, sourceHash: props.sourceHash };
    const owner = required(props.frame.layout.owners.find(value => value.id === 'CS-HR-06'), 'material owner');
    material.position.set(required(props.materialPosition[0], 'material x'), required(props.materialPosition[1], 'material y'), required(props.materialPosition[2], 'material z'));
    material.position.applyAxisAngle(new Vector3(0, 1, 0), owner.pose.yaw_rad).add(new Vector3(...owner.pose.position));
    material.rotation.y = owner.pose.yaw_rad;
    scene.add(material);
    const zones: SceneTarget[] = [];
    for (const zone of coverage.observed_inventory.stages) {
      const spatial = required(props.frame.layout.spatial?.zones.find(value => value.id === zone.native_id), zone.id);
      const box = new Box3();
      for (const footprint of props.frame.layout.footprints.filter(value => spatial.owner_ids.includes(value.owner_id))) {
        const center = new Vector3(...footprint.pose.position);
        box.union(new Box3().setFromCenterAndSize(center, new Vector3(...footprint.size_m)));
      }
      box.min.y = 0;
      box.max.y = 0.01;
      zones.push({ role: 'zone', id: zone.id, box });
      const size = box.getSize(new Vector3()), center = box.getCenter(new Vector3());
      const ground = new Mesh(new PlaneGeometry(Math.max(.1, size.x - 1), Math.max(.1, size.z - 1)), new MeshBasicMaterial({
        color: zone.native_id === 'hr' ? visualTokens.palette.shedBlue : visualTokens.palette.ground,
      }));
      ground.rotation.x = -Math.PI / 2;
      ground.position.set(center.x, -0.03, center.z);
      context.add(ground);
    }
    let disposed = false, active: MiniatureView = 'overview';
    const start = async () => {
      for (const asset of props.assets) {
        const pose = required(props.frame.layout.owners.find(value => value.id === asset.entity_id), asset.entity_id).pose;
        const entity = registry.entity({ run_id: props.frame.world.run.id, entity_type: 'equipment', entity_id: asset.entity_id, bundle_hash: props.frame.world.run.bundle_hash }, asset.asset_id);
        await entity.show(0);
        if (disposed) return;
        entity.root.position.fromArray(pose.position);
        entity.root.rotation.y = pose.yaw_rad;
        entities.set(asset.entity_id, entity);
        scene.add(entity.root);
      }
      scene.updateMatrixWorld(true);
      const coiler = required(entities.get('CS-HR-06'), 'coiler');
      const contact = new Vector3(0.3, 1.32, 0).applyAxisAngle(new Vector3(0, 1, 0), owner.pose.yaw_rad).add(new Vector3(...owner.pose.position));
      const marker = document.createElement('span');
      marker.className = 'miniature-selected-marker';
      marker.textContent = '열연 · hr-strip-01';
      host.append(marker);
      const selectedPoint = document.createElement('span'); selectedPoint.className = 'miniature-selected-point'; host.append(selectedPoint);
      const leaders = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); leaders.classList.add('miniature-leaders'); host.append(leaders);
      const zoneLabels = new Map<string, HTMLSpanElement>();
      for (const [id, title] of [['carbon-upstream', '제선·제강'], ['casting-slab', '슬래브 연주'], ['cr', '냉연'], ['gi', '도금'], ['sts-hr', '스테인리스'], ['ti-hr', '티타늄'], ['logistics', '물류']]) {
        const label = document.createElement('span'); label.className = 'miniature-zone-label'; label.textContent = title ?? '';
        host.append(label); zoneLabels.set('stage:' + id, label);
      }
      let targets: SceneTarget[] = [];
      const redraw = () => {
        const width = host.clientWidth, height = host.clientHeight;
        renderer.setSize(width, height, false);
        context.visible = active === 'overview';
        scene.updateMatrixWorld(true);
        const materialBox = new Box3().setFromObject(material, true);
        const mandrel = new Box3().setFromObject(required(coiler.nodes.get('mandrel_core'), 'mandrel'), true);
        const actor = required(coiler.nodes.get('feed_roller_idler_0'), 'feed roller');
        targets = active === 'overview' ? [...zones] : [
          { role: 'actor', id: 'CS-HR-06/feed_roller_idler_0', box: new Box3().setFromObject(actor, true), object: actor },
          { role: 'material', id: 'hr-strip-01', box: materialBox, object: material },
          { role: 'next_target', id: 'CS-HR-06/mandrel_core', box: mandrel, object: required(coiler.nodes.get('mandrel_core'), 'mandrel') },
        ];
        if (active === 'detail') targets.push({ role: 'contact', id: 'CS-HR-06/work', box: new Box3().setFromCenterAndSize(contact, new Vector3(0.12, 0.03, 0.15)) });
        const cameraBoxes = targets.map(target => target.box);
        if (active === 'stage') cameraBoxes.push(new Box3().setFromObject(coiler.root, true));
        const bounds = cameraBoxes.reduce((value, box) => value.union(box), new Box3());
        fitMiniatureCamera(camera, bounds, width, height, active, cameraBoxes);
        renderer.render(scene, camera);
        const anchor = materialBox.getCenter(new Vector3()).project(camera);
        marker.style.left = ((anchor.x + 1) * width / 2) + 'px';
        marker.style.top = ((1 - anchor.y) * height / 2 - 16) + 'px';
        selectedPoint.style.left = ((anchor.x + 1) * width / 2) + 'px';
        selectedPoint.style.top = ((1 - anchor.y) * height / 2) + 'px';
        marker.hidden = active !== 'overview';
        selectedPoint.hidden = active !== 'overview';
        leaders.replaceChildren(); leaders.setAttribute('viewBox', `0 0 ${width} ${height}`);
        leaders.style.display = active === 'overview' ? 'none' : '';
        if (active !== 'overview') {
          for (const [index, target] of targets.slice(0, 3).entries()) {
            const anchor = target.box.getCenter(new Vector3()).project(camera);
            const line = document.createElementNS(leaders.namespaceURI, 'line');
            line.setAttribute('x1', String((index + .5) * width / 3)); line.setAttribute('y1', '0');
            line.setAttribute('x2', String((anchor.x + 1) * width / 2)); line.setAttribute('y2', String((1 - anchor.y) * height / 2));
            leaders.append(line);
          }
          if (active === 'detail') {
            const point = contact.clone().project(camera), circle = document.createElementNS(leaders.namespaceURI, 'circle');
            circle.setAttribute('cx', String((point.x + 1) * width / 2)); circle.setAttribute('cy', String((1 - point.y) * height / 2)); circle.setAttribute('r', '9');
            leaders.append(circle);
          }
        }
        const labelRects = [marker.getBoundingClientRect(), selectedPoint.getBoundingClientRect()];
        for (const [id, label] of zoneLabels) {
          label.hidden = active !== 'overview';
          if (label.hidden) continue;
          const zone = required(zones.find(value => value.id === id), id), point = zone.box.getCenter(new Vector3()).project(camera);
          label.style.left = ((point.x + 1) * width / 2) + 'px'; label.style.top = ((1 - point.y) * height / 2 - 12) + 'px';
          const rect = label.getBoundingClientRect();
          label.hidden = labelRects.some(other => rectanglesOverlap({ x: rect.x - 8, y: rect.y - 8, width: rect.width + 16, height: rect.height + 16 }, other));
          if (!label.hidden) labelRects.push(rect);
        }
        if (active === 'overview') {
          const center = materialBox.getCenter(new Vector3());
          const markerBox = new Box3().setFromCenterAndSize(center, new Vector3(0.1, 0.1, 0.1));
          targets.push({ role: 'selected_marker', id: 'hr-strip-01', box: markerBox });
        }
        host.dataset.storyboardView = active;
      };
      const capture = () => {
        redraw();
        const gl = renderer.getContext(), width = renderer.domElement.width, height = renderer.domElement.height;
        const pixels = () => { const data = new Uint8Array(width * height * 4); gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data); return data; };
        const baseline = pixels(), visiblePixels: Record<string, number> = {};
        for (const target of targets) if (target.object) {
          const object = target.object, prior = object.visible;
          try {
            object.visible = false; renderer.render(scene, camera);
            const hidden = pixels(); let count = 0;
            for (let i = 0; i < baseline.length; i += 4) if (Math.abs((baseline[i] ?? 0) - (hidden[i] ?? 0)) + Math.abs((baseline[i + 1] ?? 0) - (hidden[i + 1] ?? 0)) + Math.abs((baseline[i + 2] ?? 0) - (hidden[i + 2] ?? 0)) > 12) count++;
            visiblePixels[target.id] = count;
          } finally { object.visible = prior; renderer.render(scene, camera); }
        }
        return createObservation(props.frame, props.frameHash, props.sourceHash, entities, material, camera, targets, host, active, contact, visiblePixels);
      };
      selectView.current = next => { active = next; redraw(); };
      const resize = new ResizeObserver(redraw);
      resize.observe(host);
      redraw();
      props.onReady({ scene, material, capture, redraw });
      setStatus('정적 열연 장면 준비 완료');
      host.dataset.ready = 'true';
      host.addEventListener('storyboard-dispose', () => resize.disconnect(), { once: true });
    };
    void start().catch((error: unknown) => setStatus(error instanceof Error ? error.message : '장면을 불러오지 못했습니다'));
    return () => {
      disposed = true;
      host.dispatchEvent(new Event('storyboard-dispose'));
      registry.dispose();
      context.traverse(node => { if (node instanceof Mesh) { node.geometry.dispose(); for (const surface of Array.isArray(node.material) ? node.material : [node.material]) surface.dispose(); } });
      material.material.dispose();
      material.geometry.dispose();
      renderer.dispose();
      host.replaceChildren();
    };
  }, [props.frame, props.frameHash, props.sourceHash, props.manifest, props.assets, props.geometry, props.materialPosition, props.onReady]);
  return <section className="miniature-composition">
    <nav className="miniature-view-controls" aria-label="장면 보기">
      {views.map(item => <button type="button" key={item.id} aria-pressed={view === item.id} onClick={() => { selectView.current(item.id); setView(item.id); }}>{item.label}</button>)}
    </nav>
    <div className="miniature-workspace">
      <div className="miniature-stage"><div className="miniature-role-key" hidden={view === 'overview'} aria-label="작업부 대상"><span>1 · 공급 롤</span><span>2 · 같은 스트립</span><span>3 · 다음 맨드릴</span></div><div ref={viewport} className="miniature-canvas" /><p role="status" className="miniature-status">{status}</p></div>
      <aside className="miniature-passport" aria-label="선택 소재">
        <h2>열연 스트립</h2><p className="miniature-id">{stock.id}</p>
        <dl><dt>현재 설비</dt><dd>권취기 · CS-HR-06</dd><dt>규격</dt><dd>{stock.dimensions.length_mm?.toLocaleString('ko-KR')} × {stock.dimensions.width_mm?.toLocaleString('ko-KR')} × {stock.dimensions.thickness_mm} mm</dd>
          <dt>질량</dt><dd>{stock.weight_kg} kg · 합성</dd><dt>소재 버전</dt><dd>{stock.current_version_id}</dd>
          <dt>상태</dt><dd>정지 프레임 · 기초 재고</dd></dl>
        <p className="miniature-story">{view === 'overview' ? '등록 구역 24곳의 배치와 검증용 열연 자산 3개를 표시합니다.' : view === 'stage' ? '권취기의 공급 롤, 같은 스트립, 다음 맨드릴을 함께 봅니다.' : '원은 12 mm 스트립과 공급 롤의 실제 접점입니다.'}</p>
        {props.frame.qualification.blocked.map(block => <p className="miniature-blocked" key={block.owner_id}>{block.owner_id} 도금욕 · 자산 미자격으로 정지</p>)}
      </aside>
    </div>
  </section>;
}
