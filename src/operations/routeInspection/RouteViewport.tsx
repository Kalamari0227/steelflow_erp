import { useEffect, useMemo, useRef, useState } from 'react';
import { AmbientLight, Box3, Box3Helper, BufferGeometry, Color, DirectionalLight, Float32BufferAttribute, Group, OrthographicCamera, Points, PointsMaterial, Raycaster, Scene, Vector2, Vector3, WebGLRenderer } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import type { CameraAction } from '../scene/cameraControls';
import { visualTokens } from '../scene/visualTokens';
import { loadRouteEquipment } from './routeAssets';
import { areaBox, createFactoryContext, disposeRouteGroup, edgePositions, factoryBounds, fitRouteCamera, ownerBounds, routeBounds, routePalette } from './routeScene';
import { designPrimitives, edgeBlocked, ownerLabel, stageLabel, transitionPaths } from './routeTopology';
import type { FactoryRoute, InspectionView, RouteEdge, RouteStage, RouteTopology, RouteTransition } from './routeTopology';
import { eastEdges, eastRoute, vesselBounds, vesselFrame } from './routeEast';
import type { TraceCursor } from './routeTrace';
import { inspectionGeometryPaths } from './routeGeometry';
import type { GeometryPath } from './routeGeometry';
import { chargeForLeg, chargeIntake } from './routeCharge';
import type { ChargeView } from './routeCharge';
import { addChargeWitnesses, chargeBounds, disposeChargeSource, sampleChargeSource } from './routeChargeScene';
import { createInspectionLayers } from './inspectionLayers';
import type { TransferSceneInput } from './chargeTransferScene';
import type { OreLoaderSceneInput } from './oreLoaderVisual';
import type { TransferPlaybackSnapshot } from './ChargeTransferControls';
import { placeRouteLabels, sameRouteLabels } from './routeViewportLabels';
import type { RouteSceneLabel } from './routeViewportLabels';
import { RouteViewportSurface } from './RouteViewportSurface';

type Props = { data: RouteTopology; route: FactoryRoute; stage?: RouteStage; leg?: RouteTransition; edgeId: string; eastLegId: string; chargeView?: ChargeView; traceCursor: TraceCursor | null; transfer?: TransferSceneInput; oreLoader?: OreLoaderSceneInput; transferSample?: TransferPlaybackSnapshot | null; view: InspectionView; onSelectStage: (id: string) => void };
type Selection = Omit<Props, 'data' | 'onSelectStage' | 'traceCursor' | 'transferSample'> & { top: boolean };
type ViewportController = { select: (selection: Selection) => void; action: (action: CameraAction) => void; cursor: (cursor: TraceCursor | null) => void; transfer: (snapshot: TransferPlaybackSnapshot | null) => void };

export function RouteViewport(props: Props) {
  const primitiveCount = useMemo(() => designPrimitives(props.data).length, [props.data]);
  const host = useRef<HTMLDivElement>(null), controller = useRef<ViewportController | null>(null), onSelect = useRef(props.onSelectStage);
  onSelect.current = props.onSelectStage;
  const [ready, setReady] = useState(0), [top, setTop] = useState(false), [error, setError] = useState(''), [labels, setLabels] = useState<RouteSceneLabel[]>([]), [attempt, setAttempt] = useState(0), [assetCount, setAssetCount] = useState(0);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    setError('');
    setAssetCount(0);
    const scene = new Scene(), context = createFactoryContext(props.data), selected = new Group();
    scene.background = new Color(routePalette.background);
    scene.add(context, selected, new AmbientLight(visualTokens.lighting.fillColor, 2));
    const light = new DirectionalLight(visualTokens.lighting.keyColor, visualTokens.lighting.keyIntensity);
    light.position.set(-600, 1000, 500); scene.add(light);
    const camera = new OrthographicCamera(-1, 1, 1, -1, .01, 100000);
    const cursorGeometry = new BufferGeometry(); cursorGeometry.setAttribute('position', new Float32BufferAttribute([0, 0, 0], 3));
    const cursorPoint = new Points(cursorGeometry, new PointsMaterial({ color: routePalette.focus, size: 10, sizeAttenuation: false, depthTest: false, depthWrite: false }));
    cursorPoint.visible = false; cursorPoint.renderOrder = 5; scene.add(cursorPoint);
    let renderer: WebGLRenderer;
    try { renderer = new WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }); }
    catch (reason: unknown) { setError(`3D 표시를 시작할 수 없습니다. 아래 단계·구간 표에서 실제 좌표를 확인할 수 있습니다. ${reason instanceof Error ? reason.message : ''}`); disposeRouteGroup(context); cursorGeometry.dispose(); cursorPoint.material.dispose(); return; }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    renderer.domElement.setAttribute('aria-label', '전체 공장 실제 공유 좌표 3D 장면');
    renderer.domElement.setAttribute('role', 'img');
    renderer.domElement.dataset.worldSha256 = props.data.world_sha256;
    renderer.domElement.dataset.designPrimitiveCount = String(primitiveCount);
    element.prepend(renderer.domElement);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = false; controls.minPolarAngle = 0; controls.maxPolarAngle = Math.PI * .48; controls.minZoom = .15; controls.maxZoom = 120;
    let current: Selection | null = null, width = 1, height = 1, activePaths: GeometryPath[] = [], markers: { id: string; text: string; position: Vector3; endpoint: boolean }[] = [];
    const transferViewport = createInspectionLayers(scene, props.data, context, camera, controls, renderer.domElement);
    const sourceTime = () => transferViewport.sourceTime(current?.chargeView);
    const lineMaterials: LineMaterial[] = [];
    const east = eastRoute(props.data);
    const draw = () => {
      transferViewport.marker();
      scene.updateMatrixWorld(true);
      renderer.render(scene, camera);
      const placed = placeRouteLabels(camera, markers, width, height);
      setLabels(previous => sameRouteLabels(previous, placed) ? previous : placed);
    };
    const fit = () => {
      if (!current) return;
      let bounds = current.view === 'world' ? new Box3(new Vector3(...props.data.bounds_m.min), new Vector3(...props.data.bounds_m.max)) : current.view === 'factory' ? factoryBounds(props.data)
        : routeBounds(props.data, current.route, current.view === 'focus' ? current.stage : undefined, current.view === 'focus' ? current.leg : undefined, current.edgeId);
      const inspectedEdge = activePaths.flatMap(path => path.edges).find(edge => edge.id === current?.edgeId);
      if (current.view === 'focus' && inspectedEdge?.coordinate_space === 'physical_deck') {
        bounds = new Box3();
        for (const point of inspectedEdge.points_m) bounds.expandByPoint(new Vector3(...point));
        bounds.expandByScalar(Math.max(2, bounds.getSize(new Vector3()).length() * .08));
      }
      const eastLeg = east?.legs.find(row => row.id === current?.eastLegId);
      if (eastLeg && current.view === 'focus') {
        bounds = new Box3();
        const edges = current.edgeId ? eastLeg.edges.filter(row => row.id === current?.edgeId) : eastLeg.edges;
        for (const edge of edges) for (const point of edge.points_m) bounds.expandByPoint(new Vector3(...point));
        if (east && eastLeg.mode === 'sea') bounds.union(vesselBounds(east, eastLeg.id, current.edgeId));
        bounds.expandByScalar(Math.max(5, bounds.getSize(new Vector3()).length() * .06));
      }
      const charge = chargeForLeg(props.data, current.leg) ?? (current.transfer || current.stage?.equipment_id === 'CHARGE-A' ? chargeIntake(props.data) : null);
      if (charge && current.view === 'focus' && current.chargeView) bounds = chargeBounds(charge, current.chargeView);
      bounds = transferViewport.fit(bounds, charge, current.view);
      controls.target.copy(fitRouteCamera(camera, bounds, width, height, current.top));
      controls.update(); draw();
    };
    const resize = () => {
      width = Math.max(1, element.clientWidth); height = Math.max(1, element.clientHeight);
      renderer.setSize(width, height, false);
      for (const material of lineMaterials) material.resolution.set(width, height);
      transferViewport.resize(width, height);
      fit();
    };
    const addLines = (edges: readonly RouteEdge[], color: string, lineWidth: number) => {
      if (!edges.length) return;
      const material = new LineMaterial({ color, linewidth: lineWidth, depthTest: false, depthWrite: false });
      material.resolution.set(width, height); lineMaterials.push(material);
      const geometry = new LineSegmentsGeometry(); geometry.setPositions(edgePositions(edges));
      const lines = new LineSegments2(geometry, material); lines.renderOrder = 3;
      selected.add(lines);
    };
    const select: ViewportController['select'] = value => {
      current = value;
      transferViewport.select(value.transfer, value.oreLoader);
      disposeRouteGroup(selected); lineMaterials.length = 0;
      const edgeMap = new Map(props.data.edges.map(row => [row.id, row]));
      const routePaths = inspectionGeometryPaths(props.data, value.route.transitions.flatMap(leg => transitionPaths(leg, edgeMap)));
      const routeEdges = new Map(routePaths.flatMap(path => path.edges).map(row => [row.id, row]));
      const eastLeg = east?.legs.find(row => row.id === value.eastLegId);
      const paths = inspectionGeometryPaths(props.data, eastLeg ? [{ id: eastLeg.id, mode: eastLeg.mode, edges: eastEdges(eastLeg) }] : value.leg ? transitionPaths(value.leg, edgeMap) : []);
      activePaths = paths;
      addLines([...routeEdges.values()], routePalette.selectionAmber, 3);
      addLines(paths.flatMap(path => path.edges), routePalette.routeTeal, 5);
      addLines([...routeEdges.values()].filter(edgeBlocked), routePalette.blocked, 5);
      const edge = paths.flatMap(path => path.edges).find(edge => edge.id === value.edgeId) ?? edgeMap.get(value.edgeId);
      if (edge && paths.some(path => path.edges.some(row => row.id === edge.id))) addLines([edge], edgeBlocked(edge) ? routePalette.blocked : routePalette.text, 6);
      const owners = new Set(value.stage ? [value.stage.equipment_id] : value.route.stages.map(row => row.equipment_id));
      for (const owner of owners) {
        const bounds = ownerBounds(props.data, owner);
        if (bounds.isEmpty()) continue;
        const box = new Box3Helper(bounds, new Color(routePalette.selectionAmber));
        box.renderOrder = 2; selected.add(box);
      }
      markers = [];
      const charge = chargeForLeg(props.data, value.leg) ?? (value.stage?.equipment_id === 'CHARGE-A' ? chargeIntake(props.data) : null);
      renderer.domElement.dataset.chargeGateWorldPosition = JSON.stringify(sampleChargeSource(context, sourceTime()));
      renderer.domElement.dataset.chargeSourceTimeS = String(sourceTime());
      renderer.domElement.dataset.chargeView = charge ? value.chargeView ?? '' : '';
      renderer.domElement.dataset.chargeGapRenderLine = charge ? String(charge.final_gap.render_line) : '';
      if (charge) markers.push(...addChargeWitnesses(selected, charge));
      if (east) {
        const frame = vesselFrame(east, value.eastLegId, value.edgeId), envelope = context.getObjectByName('sourceSHIPEnvelope');
        if (frame && envelope) {
          envelope.position.fromArray(frame.root_pose.position); envelope.rotation.y = frame.root_pose.yaw_rad;
          if (eastLeg?.mode === 'sea') markers.push({ id: 'true-ship-hold', text: '측정 선창 · 선체 외곽만 표시', position: new Vector3(...frame.true_hold_position_m), endpoint: true });
        }
      }
      if (edge) {
        const start = edge.points_m[0], end = edge.points_m.at(-1);
        if (start) markers.push({ id: 'edge-start', text: '간선 시작', position: new Vector3(...start), endpoint: true });
        if (end) markers.push({ id: 'edge-end', text: '간선 도착', position: new Vector3(...end), endpoint: true });
      } else if (value.leg) {
        for (const [prefix, id] of [['출발', value.leg.from_port_id], ['도착', value.leg.to_port_id]] as const) {
          const port = props.data.ports.find(row => row.id === id), node = props.data.nodes.find(row => row.id === port?.node_id);
          if (port && node) markers.push({ id: prefix, text: `${prefix} · ${ownerLabel(port.owner_id)}${value.leg.status === 'gap' ? ' · 연결 누락' : ''}`, position: new Vector3(...node.position_m), endpoint: true });
        }
      } else if (value.stage) {
        const bounds = ownerBounds(props.data, value.stage.equipment_id);
        if (!bounds.isEmpty()) markers.push({ id: value.stage.id, text: stageLabel(value.stage), position: bounds.getCenter(new Vector3()), endpoint: true });
      }
      const overviewZones = ['receiving', 'carbon-upstream', 'casting-slab', 'hr', 'cr', 'sts-hr', 'ti-hr', 'logistics'];
      for (const area of overviewZones.flatMap(id => props.data.areas.find(row => row.kind === 'zone' && row.id === id) ?? []).slice(0, visualTokens.labels.maxOverviewLabels)) {
        markers.push({ id: area.id, text: ownerLabel(area.id.replace(/^zone:/, '')), position: areaBox(area).getCenter(new Vector3()), endpoint: false });
      }
      renderer.domElement.dataset.routeId = value.route.id;
      renderer.domElement.dataset.stageId = value.stage?.id ?? '';
      renderer.domElement.dataset.legId = value.leg?.id ?? '';
      renderer.domElement.dataset.selectedEdgeId = value.edgeId;
      renderer.domElement.dataset.eastLegId = value.eastLegId;
      renderer.domElement.dataset.tracedEdgeIds = JSON.stringify(value.leg ? paths.flatMap(path => path.edges.map(row => row.id)) : [...routeEdges.keys()]);
      renderer.domElement.dataset.tracedPaths = JSON.stringify(paths.map(path => ({ id: path.id, edgeIds: path.edges.map(row => row.id) })));
      renderer.domElement.dataset.highlightedPhysicalDeckPaths = JSON.stringify([...routeEdges.values()].filter(edge => edge.coordinate_space === 'physical_deck').map(edge => ({ id: edge.id, sourceEdgeId: edge.source_edge_id, points: edge.points_m })));
      renderer.domElement.dataset.physicalDeckPaths = JSON.stringify(paths.filter(path => path.edges.some(edge => edge.coordinate_space === 'physical_deck')).map(path => ({ id: path.id, sourceEdgeIds: path.edges.map(edge => edge.source_edge_id), points: path.edges.map(edge => edge.points_m) })));
      renderer.domElement.dataset.scope = value.view;
      fit();
    };
    const action: ViewportController['action'] = command => {
      if (command === 'fit') { fit(); return; }
      if (command === 'zoom-in' || command === 'zoom-out') { camera.zoom = Math.min(120, Math.max(.15, camera.zoom * (command === 'zoom-in' ? 1.4 : 1 / 1.4))); camera.updateProjectionMatrix(); }
      else {
        const delta = new Vector3().setFromMatrixColumn(camera.matrixWorld, command === 'left' || command === 'right' ? 0 : 1);
        delta.multiplyScalar((command === 'left' || command === 'down' ? -1 : 1) * (camera.top - camera.bottom) / camera.zoom * visualTokens.camera.pan.stepViewportRatio);
        camera.position.add(delta); controls.target.add(delta);
      }
      controls.update(); draw();
    };
    const selectAtPointer = (event: PointerEvent) => {
      if (!current) return;
      const rect = renderer.domElement.getBoundingClientRect(), ray = new Raycaster();
      ray.setFromCamera(new Vector2((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2), camera);
      for (const hit of ray.intersectObjects(context.children, true)) {
        let owner = hit.object;
        while (!owner.userData.ownerIds && owner.parent && owner.parent !== context) owner = owner.parent;
        const ownerIds: unknown = owner.userData.ownerIds;
        if (!Array.isArray(ownerIds)) continue;
        const stage = current.route.stages.find(row => ownerIds.includes(row.equipment_id));
        if (stage) { onSelect.current(stage.id); return; }
      }
    };
    let pointerStart = new Vector2();
    const pointerDown = (event: PointerEvent) => { pointerStart = new Vector2(event.clientX, event.clientY); };
    const pointerUp = (event: PointerEvent) => { if (pointerStart.distanceTo(new Vector2(event.clientX, event.clientY)) < 4) selectAtPointer(event); };
    const contextLost = (event: Event) => { event.preventDefault(); setError('3D 연결이 중단되었습니다. 장면을 다시 읽거나 아래 단계·구간 표를 확인하세요.'); };
    renderer.domElement.addEventListener('pointerdown', pointerDown); renderer.domElement.addEventListener('pointerup', pointerUp); renderer.domElement.addEventListener('webglcontextlost', contextLost);
    controls.addEventListener('change', draw);
    const observer = new ResizeObserver(resize); observer.observe(element);
    const cursor: ViewportController['cursor'] = value => {
      cursorPoint.visible = value !== null;
      if (value) cursorPoint.position.fromArray(value.position_m);
      renderer.domElement.dataset.tracePosition = value ? JSON.stringify(cursorPoint.position.toArray()) : '';
      renderer.domElement.dataset.traceDistanceM = value ? String(value.distance_m) : '';
      renderer.domElement.dataset.tracePathId = value?.pathId ?? '';
      renderer.domElement.dataset.traceStatus = value?.status ?? 'inactive';
      draw();
    };
    const transfer: ViewportController['transfer'] = snapshot => {
      transferViewport.sample(snapshot, current?.view ?? 'factory', current?.chargeView);
      draw();
    };
    controller.current = { select, action, cursor, transfer }; resize(); setReady(value => value + 1);
    const abort = new AbortController();
    void loadRouteEquipment(props.data, abort.signal, root => {
      if (abort.signal.aborted) { disposeRouteGroup(root); return; }
      context.add(root); draw();
      if (root.name === 'sourceCHARGE') {
        renderer.domElement.dataset.chargeGateWorldPosition = JSON.stringify(sampleChargeSource(context, sourceTime()));
        renderer.domElement.dataset.chargeSourceSha256 = String(root.userData.sourceSha256);
        renderer.domElement.dataset.chargeSourcePosition = JSON.stringify(root.position.toArray());
        draw();
      }
    }).then(count => { if (!abort.signal.aborted) { setAssetCount(count); renderer.domElement.dataset.sourceAssetCount = String(count); } }).catch((reason: unknown) => {
      if (!abort.signal.aborted) setError(`실제 설비 자산을 확인하지 못했습니다. ${reason instanceof Error ? reason.message : String(reason)}`);
    });
    return () => {
      abort.abort();
      observer.disconnect(); controller.current = null;
      disposeChargeSource(context);
      transferViewport.dispose();
      controls.removeEventListener('change', draw); controls.dispose();
      renderer.domElement.removeEventListener('pointerdown', pointerDown); renderer.domElement.removeEventListener('pointerup', pointerUp); renderer.domElement.removeEventListener('webglcontextlost', contextLost);
      disposeRouteGroup(context); disposeRouteGroup(selected); renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove();
      cursorGeometry.dispose(); cursorPoint.material.dispose();
    };
  }, [props.data, attempt]);
  useEffect(() => { controller.current?.select({ route: props.route, stage: props.stage, leg: props.leg, edgeId: props.edgeId, eastLegId: props.eastLegId, chargeView: props.chargeView, transfer: props.transfer, oreLoader: props.oreLoader, view: props.view, top }); }, [ready, props.route, props.stage, props.leg, props.edgeId, props.eastLegId, props.chargeView, props.transfer, props.oreLoader, props.view, top]);
  useEffect(() => { controller.current?.cursor(props.traceCursor); }, [ready, props.traceCursor]);
  useEffect(() => { controller.current?.transfer(props.transferSample ?? null); }, [ready, props.transferSample]);
  return <RouteViewportSurface host={host} labels={labels} error={error} top={top} assetCount={assetCount} primitiveCount={primitiveCount} data={props.data} onRetry={() => setAttempt(value => value + 1)} onAction={action => controller.current?.action(action)} onTopToggle={() => setTop(value => !value)} />;
}
