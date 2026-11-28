import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { AmbientLight, Box3, Color, DirectionalLight, Group, LineSegments, Mesh, OrthographicCamera, Scene, Vector3, WebGLRenderer } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { FullOreMotion } from './fullOreMotion';
import type { FullOreState } from './fullOreJourney';
import { fullOreSourceTime } from './fullOreJourney';
import type { OreLoaderRecord } from './oreLoaderVisual';
import { createOreJourneyScene } from './oreJourneyScene';
import { createFactoryContext, disposeRouteGroup, fitRouteCamera, routePalette } from './routeScene';
import { loadRouteEquipment } from './routeAssets';
import { disposeChargeSource, sampleChargeSource } from './routeChargeScene';
import { createOreJourneyInset } from './oreJourneyInset';
import type { OreHandoffRecord } from './oreHandoffRecord';
import type { OreHandoffScene } from './oreHandoffScene';
import { handoffCoordinates } from './OreHandoffInspection';
import type { OreJourneyView } from './OreHandoffInspection';
import type { BFTransferState } from './bfTransferPlayback';
import { sampleBFTransfer } from './bfTransferMotion';
import { createBFTransferScene } from './bfTransferScene';
import { createBFTransferInset } from './bfTransferInset';
import { createPostBFViewport } from './postBFViewport';
import type { PostBFRecord } from './postBFRecord';
import { samplePostBF } from './postBFPlayback';
import type { PostBFState } from './postBFPlayback';
import { createBFTappingViewport } from './bfTappingViewport';
import type { BFTappingState, BFTappingView } from './bfTappingState';
import type { BFTappingBinding } from './useBFTapping';
import type { TorpedoBofBinding } from './torpedoBofScene';
import type { TorpedoBofOwner } from './torpedoBofBinding';
import type { TorpedoBofSnapshot } from './torpedoBofViewport';
import { torpedoBofStageLabels } from './TorpedoBofControls';
import { syncTorpedoBofProxy } from './torpedoBofSource';
import type { BofProcessReceiptCallback } from './bofProcessViewport';
import { syncFirstLadleLfProxy } from './firstLadleLfViewport';
import type { FirstLadleLfCallbacks } from './firstLadleLfViewport';
import { firstLadleLfLabels } from './FirstLadleLfControls';
import { lfRefiningLabels } from './LfRefiningControls';
import { oreJourneyCastingCaption } from './oreJourneyCastingCaption';

type View = OreJourneyView;
type HandoffFocus = 'context' | 'charge' | 'bf';
type Snapshot = { state: FullOreState; bfState: BFTransferState; postBFState: PostBFState; postBFRecord: PostBFRecord | null; tappingState: BFTappingState; tappingView: BFTappingView; torpedo: TorpedoBofSnapshot; speed: number; view: View };
type Props = Snapshot & { plan: FullOreMotion; record: OreLoaderRecord; handoff: OreHandoffRecord; stageLabel: string; statusLabel: string; onReady: (ready: boolean) => void; onBFReady: (ready: boolean) => void; onPostBFReady: (ready: boolean, error?: string) => void; onTappingReady: (ready: boolean, error?: string) => void; onTappingBinding: (binding: BFTappingBinding | null) => void; onTorpedoReady: (ready: boolean, error?: string, owner?: TorpedoBofOwner) => void; onTorpedoBinding: (binding: TorpedoBofBinding | null, owner?: TorpedoBofOwner) => void; onBofReceipt?: BofProcessReceiptCallback; firstLadleLfCallbacks?: FirstLadleLfCallbacks; tappingControls: ReactNode; onTrack: () => void };

export function OreJourneyViewport({ plan, record, handoff, state, bfState, postBFState, postBFRecord, tappingState, tappingView, torpedo, onTappingReady, onTappingBinding, onTorpedoReady, onTorpedoBinding, onBofReceipt, firstLadleLfCallbacks, tappingControls, speed, view, stageLabel, statusLabel, onReady, onBFReady, onPostBFReady, onTrack }: Props) {
  const bfActive = bfState.status !== 'ready';
  const postActive = postBFState.status !== 'ready';
  const tappingActive = tappingState.status !== 'ready' && tappingView !== 'source';
  const torpedoActive = tappingActive && torpedo.view !== 'source' && torpedo.state.stage !== 'waiting-load';
  const bofActive = tappingActive && torpedo.process && torpedo.process.view !== 'source' && torpedo.process.state.stage !== 'waiting-receipt';
  const lf = torpedo.process?.firstLadleLf, lfActive = tappingActive && lf?.focused, lfDone = lf?.state.status === 'finished';
  const refining = lf?.refining, refiningActive = lfActive && refining?.focused;
  const postPhase = samplePostBF(postBFState.time_s, postBFRecord);
  const receiverSection = postActive && (postPhase.id === 'bof-boundary' || postPhase.id === 'UNLOADING' || postPhase.id === 'ARRIVED');
  const tundish = refining?.tundish, mold = tundish?.castMold, strand = mold?.castStrand;
  const priorTitle = refiningActive && refining ? lfRefiningLabels[refining.state.stage] : lfActive && lf ? firstLadleLfLabels[lf.state.stage] : bofActive ? 'BOF 이후 신규 저부배출 설계 · 첫 래들 수신' : torpedoActive ? torpedoBofStageLabels[torpedo.state.stage] : tappingActive ? '신규 설계 · 용해 → 관통 출구 → 유로 → 열린 수신기' : postActive ? postPhase.label : view === 'handoff' ? '후속 인계 검사 · CHARGE-A / BF-A 원본' : stageLabel;
  const priorDetail = refiningActive ? '같은 래들·8mL 제자리 · 원본 전극 운동 / 신규 국소 표현 · 전극 비접촉 · CAST 수신 PENDING' : lfActive ? `동일 래들·8mL LIQUID_STEEL · ${lfDone ? 'LF-A 신규 받침 안착 확인 · 정련 표현 별도 제어' : '신규 운반 지지 · LF 안착 PENDING'}` : bofActive ? `동일 8mL 추적량 · 신규 저부배출 · ${lfDone ? '같은 첫 래들 LF-A 안착 확인' : 'LF-A 물리 이송 PENDING'}` : torpedoActive ? `동일 대차 · 동일 8mL 시료 · ${torpedo.view === 'discharge' ? '출구·낙하·원본 BOF 내부 관찰단면' : '지지 레일·승강·횡이동 신규 설계'}` : tappingActive ? `동일 20mm 시료 · ${tappingState.tapOpen ? '공급게이트 열림' : '공급게이트 닫힘'} · ${tappingState.time_s.toFixed(2)}초 · ${tappingView === 'overview' ? '원본 외형 문맥 유지' : '노체 관찰단면'} · 출선구 실제 절삭` : receiverSection ? 'BOF-A 실제 입구 수평 단면 · 원본 entry_contact 윗면 · 물리 인수 미확정' : postActive ? '원본 설비 검사 · 물리 이송 미확정 · 시료는 BF 노저 유지' : `${statusLabel} · 누적 ${(state.time_s + bfState.time_s).toFixed(2)}초 · 벨트 설정 ${speed}배`;
  const castingCaption = oreJourneyCastingCaption({ active: Boolean(lfActive), tundish, priorTitle, priorDetail });
  const host = useRef<HTMLDivElement>(null), update = useRef<((value: Snapshot) => void) | null>(null);
  const insetSurface = useRef<HTMLDivElement>(null);
  const bfInsetSurface = useRef<HTMLDivElement>(null);
  const closeUp = useRef<(() => void) | null>(null);
  const focusHandoff = useRef<((focus: HandoffFocus) => void) | null>(null), retryHandoff = useRef<(() => void) | null>(null);
  const latest = useRef({ state, bfState, postBFState, postBFRecord, tappingState, tappingView, torpedo, speed, view }); latest.current = { state, bfState, postBFState, postBFRecord, tappingState, tappingView, torpedo, speed, view };
  const torpedoCallbacks = useRef({ onTorpedoReady, onTorpedoBinding, onBofReceipt, firstLadleLfCallbacks }); torpedoCallbacks.current = { onTorpedoReady, onTorpedoBinding, onBofReceipt, firstLadleLfCallbacks };
  const [error, setError] = useState(''), [attempt, setAttempt] = useState(0);
  const [handoffStatus, setHandoffStatus] = useState(''), [handoffError, setHandoffError] = useState(''), [handoffFocus, setHandoffFocus] = useState<HandoffFocus>('context');
  const [handoffReady, setHandoffReady] = useState(false);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    onReady(false); onBFReady(false); onTappingReady(false); setError('');
    const context = createFactoryContext(plan.topology), journey = createOreJourneyScene(plan, record), scene = new Scene();
    const inset = createOreJourneyInset(scene, journey);
    const bfHardware = createBFTransferScene(journey.sample), bfInset = createBFTransferInset(scene, journey.sample);
    scene.background = new Color(routePalette.background);
    context.traverse(object => { if (object instanceof LineSegments) object.visible = false; });
    for (const child of context.children) if (child.userData.footprintId === 'fp:ORE-SOURCE' || child.userData.footprintId === 'fp:facility-ore-source' || Array.isArray(child.userData.ownerIds) && child.userData.ownerIds.length === 1 && child.userData.ownerIds[0] === 'facility-ore-source') child.visible = false;
    scene.add(context, journey.group, bfHardware.group, new AmbientLight(0xffffff, 2));
    const light = new DirectionalLight(0xffffff, 2.5); light.position.set(400, 800, 300); scene.add(light);
    const camera = new OrthographicCamera(-1, 1, 1, -1, .001, 10000);
    let renderer: WebGLRenderer;
    try { renderer = new WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }); }
    catch { setError('3D 장면을 시작할 수 없습니다. 그래픽 연결을 확인하고 다시 시도하세요.'); bfHardware.dispose(); journey.dispose(); disposeRouteGroup(context); return; }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    renderer.localClippingEnabled = true;
    const canvas = renderer.domElement;
    canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', '야적장부터 CHARGE까지 같은 20mm 원료의 연속 3D 장면');
    element.prepend(canvas);
    const controls = new OrbitControls(camera, canvas); controls.enableDamping = false; controls.minZoom = .2; controls.maxZoom = 30;
    let width = 1, height = 1, current: Snapshot = latest.current, previousView: View | null = null, closed = false, applying = false, previousPostActive = false, previousTappingActive = false;
    let successor: OreHandoffScene | null = null, handoffStarted = false, focus: HandoffFocus = 'context';
    const handoffAbort = new AbortController();
    const labels = [...element.querySelectorAll<HTMLElement>('[data-ore-handoff-label]')];
    const fitHandoff = () => {
      if (!successor || current.view !== 'handoff') return;
      const target = focus === 'charge' ? successor.chargePoint : successor.bfPoint;
      const bounds = focus === 'context' ? successor.bounds.clone().expandByScalar(1) : new Box3().setFromCenterAndSize(target, new Vector3(5, 5, 5));
      controls.target.copy(fitRouteCamera(camera, bounds, width, height, false));
      canvas.dataset.oreHandoffFocus = focus;
    };
    let followHeight = .84, followTarget = .84, cameraFrame = 0, lastCameraTime = performance.now();
    canvas.dataset.oreJourneySourcePins = JSON.stringify(plan.sourcePins);
    let sampleCount = 0;
    journey.group.traverse(object => { if (object instanceof Mesh && ['oreLoaderSame20mmSample', 'representativeOreSample', 'oreJourneySame20mmSample'].includes(object.name)) sampleCount++; });
    canvas.dataset.oreJourneySampleCount = String(sampleCount);
    canvas.dataset.oreJourneySceneUuid = scene.uuid;
    const draw = () => {
      if (closed) return;
      const now = performance.now(), delta = Math.min(.1, Math.max(0, now - lastCameraTime) / 1000);
      lastCameraTime = now;
      const designing = current.tappingState.status !== 'ready' && current.tappingView !== 'source';
      if (!designing && current.view === 'follow' && current.postBFState.status === 'ready') {
        followHeight += (followTarget - followHeight) * (1 - Math.exp(-delta / .22));
        if (Math.abs(followTarget - followHeight) < .001) followHeight = followTarget;
        camera.top = followHeight / 2; camera.bottom = -camera.top; camera.left = -camera.top * width / height; camera.right = -camera.left;
        camera.updateProjectionMatrix();
      }
      journey.orientLocator(camera, height); scene.updateMatrixWorld(true);
      renderer.setScissorTest(false); renderer.setViewport(0, 0, width, height); renderer.render(scene, camera);
      const projected = journey.sample.getWorldPosition(new Vector3()).project(camera);
      canvas.dataset.oreJourneySampleScreen = JSON.stringify({ x: (projected.x + 1) * width / 2, y: (1 - projected.y) * height / 2, pixels: .02 * height / ((camera.top - camera.bottom) / camera.zoom) });
      canvas.dataset.oreJourneyCameraPosition = JSON.stringify(camera.position.toArray());
      canvas.dataset.oreJourneyCameraTarget = JSON.stringify(controls.target.toArray());
      canvas.dataset.oreJourneyFollowVerticalM = String((camera.top - camera.bottom) / camera.zoom);
      canvas.dataset.oreJourneyInsetVisible = 'false';
      canvas.dataset.bfTransferInsetVisible = 'false';
      for (const label of labels) {
        const point = label.dataset.oreHandoffLabel === 'charge' ? successor?.chargePoint : successor?.bfPoint;
        const screen = point?.clone().project(camera);
        label.hidden = current.view !== 'handoff' || !screen || Math.abs(screen.x) > 1 || Math.abs(screen.y) > 1;
        if (screen) { const margin = label.offsetWidth / 2 + 12; label.style.left = `${Math.max(margin, Math.min(width - margin, (screen.x + 1) * width / 2))}px`; label.style.top = `${Math.max(100, Math.min(height - 24, (1 - screen.y) * height / 2))}px`; }
      }
      if (!designing && current.postBFState.status === 'ready' && current.view === 'follow' && insetSurface.current) inset.render(renderer, insetSurface.current);
      if (!designing && current.postBFState.status === 'ready' && current.bfState.status !== 'ready' && current.view !== 'handoff' && bfInsetSurface.current) bfInset.render(renderer, bfInsetSurface.current);
      if (!designing && current.view === 'follow' && current.state.status !== 'running' && Math.abs(followTarget - followHeight) >= .001 && !cameraFrame) cameraFrame = requestAnimationFrame(() => { cameraFrame = 0; draw(); });
    };
    const postBF = createPostBFViewport(scene, camera, controls, canvas, journey.sample, draw, onPostBFReady);
    let appliedState: FullOreState | null = null, appliedBFState: BFTransferState | null = null;
    let upstream = journey.apply(current.state.time_s), bfParts: ReturnType<typeof bfHardware.apply> = [], observed = journey.observe();
    const tapping = createBFTappingViewport(scene, camera, controls, canvas, journey.sample, upstream.sample_id, onTappingReady, onTappingBinding, { onReady: (value, reason, owner) => torpedoCallbacks.current.onTorpedoReady(value, reason, owner), onBinding: (value, owner) => torpedoCallbacks.current.onTorpedoBinding(value, owner), onBofReceipt: (receipt, reason, owner) => torpedoCallbacks.current.onBofReceipt?.(receipt, reason, owner), firstLadleLf: { onReceipt: (receipt, reason, owner) => torpedoCallbacks.current.firstLadleLfCallbacks?.onReceipt(receipt, reason, owner), onDocked: (proof, owner) => torpedoCallbacks.current.firstLadleLfCallbacks?.onDocked(proof, owner), refining: { onReceipt: (receipt, reason, owner) => torpedoCallbacks.current.firstLadleLfCallbacks?.refining?.onReceipt(receipt, reason, owner), onComplete: (proof, owner) => torpedoCallbacks.current.firstLadleLfCallbacks?.refining?.onComplete(proof, owner), tundish: { onReceipt: (receipt, reason, owner) => torpedoCallbacks.current.firstLadleLfCallbacks?.refining?.tundish?.onReceipt(receipt, reason, owner), onComplete: (proof, owner) => torpedoCallbacks.current.firstLadleLfCallbacks?.refining?.tundish?.onComplete(proof, owner), castMold: { onReceipt: (receipt, reason, owner) => torpedoCallbacks.current.firstLadleLfCallbacks?.refining?.tundish?.castMold?.onReceipt(receipt, reason, owner), onComplete: (proof, owner) => torpedoCallbacks.current.firstLadleLfCallbacks?.refining?.tundish?.castMold?.onComplete(proof, owner), castStrand: { onReceipt: (receipt, reason, owner) => torpedoCallbacks.current.firstLadleLfCallbacks?.refining?.tundish?.castMold?.castStrand?.onReceipt(receipt, reason, owner), onComplete: (proof, owner) => torpedoCallbacks.current.firstLadleLfCallbacks?.refining?.tundish?.castMold?.castStrand?.onComplete(proof, owner) } } } } }, render: draw });
    let gateSource: OreHandoffScene | null = null, gateTime = -1, chargeTimeApplied = -1;
    const apply = (value: Snapshot) => {
      if (cameraFrame) { cancelAnimationFrame(cameraFrame); cameraFrame = 0; }
      current = value;
      const designing = value.tappingState.status !== 'ready' && value.tappingView !== 'source';
      const motionChanged = appliedState !== value.state || appliedBFState !== value.bfState, bfActive = value.bfState.status !== 'ready';
      if (motionChanged) upstream = journey.apply(value.state.time_s);
      const bfPose = sampleBFTransfer(value.bfState.time_s, value.bfState.gate);
      bfHardware.group.visible = bfActive && value.view !== 'handoff';
      if (motionChanged) {
        bfParts = bfActive ? bfHardware.apply(bfPose) : [];
        if (bfActive) { journey.locator.position.copy(journey.sample.position); journey.group.updateMatrixWorld(true); }
        observed = journey.observe(); appliedState = value.state; appliedBFState = value.bfState;
      }
      const actual = { ...upstream, ...observed, section_id: bfActive ? 'bf-transfer' : upstream.section_id, phase: bfActive ? bfPose.phase : upstream.phase };
      canvas.dataset.bfTransferStatus = value.bfState.status;
      canvas.dataset.bfTransferTimeS = String(value.bfState.time_s);
      canvas.dataset.bfTransferCumulativeS = String(value.state.time_s + value.bfState.time_s);
      canvas.dataset.bfTransferPhase = bfPose.phase;
      if (motionChanged) { canvas.dataset.bfTransferMovingParts = JSON.stringify(bfParts); canvas.dataset.bfTransferHardwareParts = JSON.stringify(bfActive ? bfHardware.observe() : []); }
      canvas.dataset.bfTransferSourcePins = JSON.stringify({ charge: handoff.charge.sha256, bf: handoff.bf.sha256 });
      if (successor) {
        const sourceTime = bfActive ? bfPose.gate_clip_time_s : 0;
        if (successor !== gateSource || gateTime !== sourceTime) {
        const gate = successor.gate.sample(sourceTime); gateSource = successor; gateTime = sourceTime;
        canvas.dataset.bfSourceTimeS = String(gate.time_s); canvas.dataset.bfSourceClip = JSON.stringify(gate);
        canvas.dataset.bfGateWorldPosition = JSON.stringify(gate.position_m); canvas.dataset.bfGateWorldMatrix = JSON.stringify(gate.world_matrix);
        canvas.dataset.bfGateMeshUuid = gate.mesh_uuid; canvas.dataset.bfSourceSha256 = handoff.bf.sha256;
        }
        successor.markers.visible = value.view === 'handoff';
      }
      if (motionChanged) {
      canvas.dataset.oreJourneySampleUuid = actual.mesh_uuid;
      canvas.dataset.oreJourneySampleId = actual.sample_id;
      canvas.dataset.oreJourneySamplePosition = JSON.stringify(actual.position_m);
      canvas.dataset.oreJourneySampleSizeM = JSON.stringify(actual.size_m);
      canvas.dataset.oreJourneySampleQuaternion = JSON.stringify(actual.quaternion_xyzw);
      canvas.dataset.oreJourneySampleWorldMatrix = JSON.stringify(actual.world_matrix);
      canvas.dataset.oreJourneyMovingParts = JSON.stringify([...actual.moving_parts, ...bfParts]);
      }
      canvas.dataset.oreJourneyTimeS = String(value.state.time_s + (bfActive ? value.bfState.time_s : 0));
      canvas.dataset.oreJourneyStage = actual.section_id;
      canvas.dataset.oreJourneyPhase = actual.phase;
      canvas.dataset.oreJourneyStatus = bfActive ? value.bfState.status : value.state.status;
      canvas.dataset.oreJourneySpeed = String(value.speed);
      const chargeTime = bfActive ? bfPose.charge_clip_time_s : fullOreSourceTime(value.state);
      canvas.dataset.chargeSourceTimeS = String(chargeTime);
      if (chargeTimeApplied !== chargeTime || !context.getObjectByName('sourceCHARGE')) { canvas.dataset.chargeGateWorldPosition = JSON.stringify(sampleChargeSource(context, chargeTime)); chargeTimeApplied = chargeTime; }
      canvas.setAttribute('aria-label', bfActive ? '같은 20mm 원료의 CHARGE 슈트부터 BF-A 실제 노내까지 신규 설계 이송 장면' : '야적장부터 CHARGE까지 같은 20mm 원료의 연속 3D 장면');
      canvas.dataset.oreJourneyView = value.view;
      if (successor) successor.group.visible = bfActive || value.view === 'handoff';
      for (const child of context.children) if (child.userData.footprintId && child.userData.ownerIds?.includes('BF-A')) child.visible = !(successor && (bfActive || value.view === 'handoff'));
      if (value.state.status === 'finished') {
        if (previousView !== 'handoff') fitHandoff();
        if (!handoffStarted) {
          handoffStarted = true; setHandoffReady(false); setHandoffStatus('원본 BF-A와 두 실제 소켓을 확인하는 중입니다.'); setHandoffError(''); canvas.dataset.oreHandoffStatus = 'loading';
          const charge = context.getObjectByName('sourceCHARGE');
          void import('./oreHandoffScene').then(module => {
            if (!(charge instanceof Group)) throw new Error('CHARGE 원본 장면이 없습니다.');
            return module.loadOreHandoffScene(handoff, charge, handoffAbort.signal);
          }).then(loaded => {
            if (closed) { loaded.dispose(); return; }
            successor = loaded; scene.add(loaded.group);
            canvas.dataset.oreHandoffStatus = 'verified'; canvas.dataset.oreHandoffAssetSha256 = handoff.bf.sha256;
            canvas.dataset.oreHandoffAssetPosition = JSON.stringify(loaded.bf.position.toArray()); canvas.dataset.oreHandoffAssetScale = JSON.stringify(loaded.bf.scale.toArray());
            canvas.dataset.oreHandoffChargeWorldM = JSON.stringify(loaded.chargePoint.toArray()); canvas.dataset.oreHandoffBfWorldM = JSON.stringify(loaded.bfPoint.toArray());
            setHandoffReady(true); onBFReady(true); setHandoffStatus('원본 BF-A · CHARGE-A와 실제 접촉 소켓 확인 완료'); fitHandoff(); apply(current);
          }).catch((reason: unknown) => {
            if (!closed) { onBFReady(false); canvas.dataset.oreHandoffStatus = 'failed'; setHandoffStatus(''); setHandoffError(`후속 인계 3D 검사를 열지 못했습니다. ${reason instanceof Error ? reason.message : '원본 연결을 확인하세요.'}`); }
          });
        }
      }
      journey.locator.visible = true;
      if (previousPostActive && value.postBFState.status === 'ready' || previousTappingActive && !designing) previousView = null;
      if (!designing && value.postBFState.status === 'ready') {
      if (value.view === 'overview' && previousView !== 'overview') controls.target.copy(fitRouteCamera(camera, journey.bounds, width, height, false));
      if (value.view === 'bf-apparatus' && previousView !== value.view) controls.target.copy(fitRouteCamera(camera, bfHardware.bounds, width, height, false));
      if (value.view === 'follow') {
        const target = new Vector3(...actual.position_m);
        const close = value.state.time_s <= .5 || value.state.time_s >= (plan.motion.closed_stop_s ?? Infinity) || value.state.status === 'finished';
        followTarget = bfActive ? 8 : close ? .84 : actual.section_id.startsWith('deck') ? 5 : 3;
        if (previousView !== 'follow') {
          camera.position.copy(target).add(new Vector3(8, 7, 11)); camera.up.set(0, 1, 0); camera.zoom = 1;
          followHeight = followTarget;
          camera.near = .001; camera.far = 10000; controls.target.copy(target); camera.lookAt(target); camera.updateProjectionMatrix();
        } else { camera.position.add(target.clone().sub(controls.target)); controls.target.copy(target); }
      }
      }
      const sourceTappingVisible = !designing && tapping.apply(value.postBFRecord, successor, value.bfState.status === 'finished', value.tappingState, value.tappingView, width, height, value.torpedo);
      const inspecting = postBF.apply(value.postBFRecord, successor, value.postBFState, width, height);
      previousPostActive = inspecting;
      for (const child of context.children) if (child.userData.footprintId && child.userData.ownerIds?.includes('BOF-A')) child.visible = !inspecting;
      if (inspecting) { journey.locator.visible = false; bfHardware.group.visible = false; canvas.setAttribute('aria-label', 'BF 착지 후 원본 공정·출선·인계 검사 · 물리 이동 없는 근접 장면'); }
      const tappingVisible = designing ? tapping.apply(value.postBFRecord, successor, value.bfState.status === 'finished', value.tappingState, value.tappingView, width, height, value.torpedo) : sourceTappingVisible;
      syncTorpedoBofProxy(context, scene);
      syncFirstLadleLfProxy(context, scene);
      if (tappingVisible) journey.locator.visible = false;
      if (tappingVisible || previousTappingActive) {
        const trace = journey.observe();
        canvas.dataset.oreJourneySamplePosition = JSON.stringify(trace.position_m); canvas.dataset.oreJourneySampleSizeM = JSON.stringify(trace.size_m);
        canvas.dataset.oreJourneySampleQuaternion = JSON.stringify(trace.quaternion_xyzw); canvas.dataset.oreJourneySampleWorldMatrix = JSON.stringify(trace.world_matrix);
      }
      previousTappingActive = tappingVisible;
      previousView = value.view; applying = true; controls.update(); applying = false; draw();
    };
    const resize = () => { width = Math.max(1, element.clientWidth); height = Math.max(1, element.clientHeight); renderer.setSize(width, height, false); if (current.view !== 'follow') previousView = null; apply(current); };
    const lost = (event: Event) => { event.preventDefault(); onReady(false); onTappingReady(false); setError('3D 연결이 중단되어 재생을 멈췄습니다. 장면을 다시 연결하면 같은 시각에서 이어갈 수 있습니다.'); };
    const orbitChanged = () => { if (!applying) draw(); };
    canvas.addEventListener('webglcontextlost', lost); controls.addEventListener('change', orbitChanged);
    const observer = new ResizeObserver(resize); observer.observe(element); update.current = apply; resize();
    closeUp.current = () => {
      if (current.view !== 'follow') return;
      camera.zoom = followHeight / .84; camera.updateProjectionMatrix();
      applying = true; controls.update(); applying = false; draw();
    };
    focusHandoff.current = value => { focus = value; setHandoffFocus(value); fitHandoff(); applying = true; controls.update(); applying = false; draw(); };
    retryHandoff.current = () => { handoffStarted = false; apply(current); };
    const abort = new AbortController();
    void loadRouteEquipment(plan.topology, abort.signal, root => {
      if (closed) { disposeChargeSource(root); disposeRouteGroup(root); return; }
      context.add(root);
      if (root.name === 'sourceCHARGE') { chargeTimeApplied = -1; canvas.dataset.chargeSourceSha256 = String(root.userData.sourceSha256); canvas.dataset.chargeSourcePosition = JSON.stringify(root.position.toArray()); }
      apply(current);
    }).then(count => { if (!closed) { canvas.dataset.sourceAssetCount = String(count); onReady(true); } }).catch((reason: unknown) => {
      if (!closed) { onReady(false); setError(`원본 설비를 확인하지 못해 재생을 멈췄습니다. ${reason instanceof Error ? reason.message : '연결을 확인하세요.'}`); }
    });
    return () => {
      closed = true; abort.abort(); handoffAbort.abort(); observer.disconnect(); update.current = null; closeUp.current = null; focusHandoff.current = null; retryHandoff.current = null;
      if (cameraFrame) cancelAnimationFrame(cameraFrame);
      controls.removeEventListener('change', orbitChanged); controls.dispose(); canvas.removeEventListener('webglcontextlost', lost);
      tapping.dispose(); postBF.dispose(); successor?.dispose(); bfHardware.dispose(); disposeChargeSource(context); journey.dispose(); disposeRouteGroup(context); renderer.dispose(); renderer.forceContextLoss(); canvas.remove();
    };
  }, [plan, record, handoff, attempt, onReady, onBFReady, onPostBFReady, onTappingReady, onTappingBinding]);
  useEffect(() => { update.current?.({ state, bfState, postBFState, postBFRecord, tappingState, tappingView, torpedo, speed, view }); }, [state, bfState, postBFState, postBFRecord, tappingState, tappingView, torpedo, speed, view]);
  useEffect(() => { if (view === 'handoff') host.current?.scrollIntoView({ block: 'center' }); }, [view]);
  useEffect(() => { if (bfActive) host.current?.scrollIntoView({ block: 'center' }); }, [bfActive]);
  useEffect(() => { if (tappingActive && tappingState.status === 'running') host.current?.scrollIntoView({ block: 'center' }); }, [tappingActive, tappingState.status, tappingState.tapOpen]);
  useEffect(() => { if (bfState.status === 'finished') host.current?.scrollIntoView({ block: 'center' }); }, [tappingView, bfState.status]);
  return <section className="route-viewport-section" aria-label="원료 연속 이송 장면">
    <div className="route-canvas ore-journey-canvas" ref={host}>
      <div className="ore-journey-caption" data-testid="ore-journey-caption" data-caption-owner={castingCaption.owner ?? undefined} data-cast-strand-stage={strand?.state.stage} data-cast-strand-volumes={castingCaption.strand_volumes ? JSON.stringify(castingCaption.strand_volumes) : undefined} data-cast-mold-stage={mold?.state.stage} data-cast-mold-volumes={castingCaption.mold_volumes ? JSON.stringify(castingCaption.mold_volumes) : undefined} data-lf-tundish-stage={tundish?.state.stage} data-lf-tundish-volumes={castingCaption.tundish_volumes ? JSON.stringify(castingCaption.tundish_volumes) : undefined}><strong>{castingCaption.title}</strong><span>{castingCaption.detail}</span>{view === 'handoff' && !postActive && <span>{handoff.product_id} · {handoff.transition_id} · 실제 이동 없이 접촉 지점 검사</span>}</div>
      <div className="ore-handoff-label" data-ore-handoff-label="charge" hidden><strong>CHARGE-A 원본 · 배출 소켓</strong><span>exit_contact + 접촉 오프셋</span><span>월드 {handoffCoordinates(handoff.charge.world_m)} m</span></div>
      <div className="ore-handoff-label" data-ore-handoff-label="bf" hidden><strong>BF-A 원본 고로 · 원료 입구</strong><span>entry_contact + 접촉 오프셋</span><span>월드 {handoffCoordinates(handoff.bf.world_m)} m</span></div>
      <div className="ore-journey-inset" data-ore-journey-inset="section" hidden={tappingActive || postActive || view !== 'follow'} aria-label="근접 단면 · 실물 20mm"><span>근접 단면 · 실물 20mm</span><div className="ore-journey-inset-surface" ref={insetSurface} /></div>
      <div className="bf-transfer-inset ore-journey-inset" hidden={tappingActive || postActive || bfState.status === 'ready' || view === 'handoff'} aria-label="BF-A 실제 노내 단면"><span>BF-A 원본 노내 단면</span><div className="bf-transfer-inset-surface" ref={bfInsetSurface} /></div>
    </div>
    {bfState.status === 'finished' && tappingControls}
    <div className="route-viewport-controls"><button data-ore-journey-close-up="sample" disabled={tappingActive || postActive || view !== 'follow'} onClick={() => closeUp.current?.()}>원료 확대</button><span>단계별 범위로 따라보기 · 휠로 확대·축소 · 드래그로 회전</span></div>
    {view === 'handoff' && <div className="ore-handoff-controls" role="group" aria-label="후속 인계 카메라">
      {(['context', 'charge', 'bf'] as const).map(value => <button key={value} data-ore-handoff-focus={value} aria-pressed={handoffFocus === value} disabled={!handoffReady} onClick={() => focusHandoff.current?.(value)}>{value === 'context' ? '두 설비 함께 보기' : value === 'charge' ? 'CHARGE 배출구 근접' : 'BF 원료 입구 근접'}</button>)}
      <button data-ore-handoff-return="follow" onClick={onTrack}>원료 추적으로 돌아가기</button>
      <p role="status">{handoffStatus}</p><p>십자 표식은 실제 소켓의 위치 표시입니다. 연결선·원료 이동을 나타내지 않습니다. ‘원료 따라보기’로 같은 샘플에 돌아갑니다.</p>
      {handoffError && <div role="alert"><p>{handoffError}</p><button onClick={() => retryHandoff.current?.()}>후속 원본 다시 확인</button></div>}
    </div>}
    {error && <div role="alert"><p>{error}</p><button onClick={() => setAttempt(value => value + 1)}>연속 3D 장면 다시 연결</button></div>}
  </section>;
}
