import { useCallback, useEffect, useState } from 'react';
import { loadOreLoaderArtifact } from './oreLoaderArtifact';
import { oreLoaderRecord } from './oreLoaderRecord';
import { TransferSourceError } from './chargeTransferSource';
import { compileFullOreMotion, sampleFullOreMotion } from './fullOreMotion';
import type { FullOreMotion, FullOreSection } from './fullOreMotion';
import { advanceFullOreJourney, initialFullOreState, pauseFullOreJourney, setFullOreGate, startFullOreJourney } from './fullOreJourney';
import type { OreLoaderRecord } from './oreLoaderVisual';
import type { FactoryRoute, RouteTopology, RouteTransition } from './routeTopology';
import { OreJourneyViewport } from './OreJourneyViewport';
import { loadOreHandoffRecord } from './oreHandoffRecord';
import type { OreHandoffRecord } from './oreHandoffRecord';
import { OreHandoffInspection } from './OreHandoffInspection';
import type { OreJourneyView } from './OreHandoffInspection';
import { advanceBFTransfer, initialBFTransferState, openBFTransferGate, pauseBFTransfer, startBFTransfer } from './bfTransferPlayback';
import { sampleBFTransfer } from './bfTransferMotion';
import { BFTransferControls, bfTransferPhaseLabel, bfTransferStatusLabels } from './BFTransferControls';
import { PostBFInspection } from './PostBFInspection';
import { usePostBFPlayer } from './usePostBFPlayer';
import { initialPostBFState } from './postBFPlayback';
import { useBFTapping } from './useBFTapping';
import { BFTappingControls, BFTappingViewportControls } from './BFTappingControls';
import type { BFTappingView } from './bfTappingState';
import { sampleBFTapping } from './bfTappingState';
import { useTorpedoBof } from './useTorpedoBof';
import { TorpedoBofControls } from './TorpedoBofControls';
import type { TorpedoBofView } from './torpedoBofState';
import type { TorpedoBofDetail } from './torpedoBofCamera';
import { useBofProcess } from './useBofProcess';
import { BofProcessControls } from './BofProcessControls';
import type { BofProcessView } from './bofProcessState';
import { useFirstLadleLf } from './useFirstLadleLf';
import { FirstLadleLfControls } from './FirstLadleLfControls';
import { useLfRefining } from './useLfRefining';
import { LfRefiningControls } from './LfRefiningControls';
import { useLfTundish } from './useLfTundish';
import { LfTundishControls } from './LfTundishControls';
import { useCastMold } from './useCastMold';
import { CastMoldControls } from './CastMoldControls';
import { useCastStrand } from './useCastStrand';
import { CastStrandControls } from './CastStrandControls';

const sectionLabels: Record<FullOreSection['id'], string> = { source: '야적장 집기 → 첫 벨트 투입', deck0: '첫 벨트 이동', corner0: '첫 모서리 인계 · 12 → 14 m', deck1: '둘째 벨트 이동', corner1: '둘째 모서리 인계 · 14 → 12 m', deck2: '마지막 벨트 이동', terminal: '장입 운반대 → CHARGE 원본 호퍼' };
const statuses = { ready: '출발 준비', running: '원료 이동 중', paused: '일시정지', gate_wait: '게이트 닫힘 · 투입 대기', finished: 'CHARGE 원본 슈트 도착', cancelled: '이송 중단' };
type Receipt = { plan: FullOreMotion; record: OreLoaderRecord; handoff: OreHandoffRecord };
type Props = { data: RouteTopology; route: FactoryRoute; leg?: RouteTransition };

export function OreJourneyPreview({ data, route, leg }: Props) {
  const [receipt, setReceipt] = useState<Receipt | null>(null), [error, setError] = useState(''), [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true; setReceipt(null); setError('');
    void loadOreLoaderArtifact().then(async artifact => {
      const plan = await compileFullOreMotion(artifact), record = oreLoaderRecord(artifact);
      const occurrence = record.occurrences.find(row => row.id === leg?.id && row.product_id === route.product_id && row.branch_id === leg.branch_id);
      if (!occurrence || plan.topology.world_sha256 !== data.world_sha256) throw new TransferSourceError('invalid', '선택한 원료 연결·공장 원본');
      const handoff = await loadOreHandoffRecord(plan.topology, route.product_id);
      if (active) setReceipt({ plan, record, handoff });
    }).catch((reason: unknown) => { if (active) setError(reason instanceof TransferSourceError ? reason.message : '연속 이송 자료를 확인하지 못했습니다. 연결과 원본을 확인한 뒤 다시 읽어 주세요.'); });
    return () => { active = false; };
  }, [data, route.product_id, leg, attempt]);
  return <section className="route-transfer-preview ore-journey" aria-label="원료 야적장부터 CHARGE 연속 이송">
    <h2>원료 야적장 → CHARGE 연속 이송</h2>
    <p>같은 20mm 원료 한 개가 야적장 집기, 세 벨트와 두 모서리를 거쳐 원본 호퍼에 도착합니다. 실제 크기의 원료를 가까이 따라보며, 닫힌 게이트 앞에서 멈춘 뒤 열면 이어갑니다.</p>
    {error ? <div role="alert"><p>{error}</p><button onClick={() => setAttempt(value => value + 1)}>연속 이송 자료 다시 읽기</button></div> : receipt ? <OreJourneyPlayer {...receipt} /> : <p role="status">야적장·실제 벨트·장입기 원본을 SHA-256으로 대조하는 중입니다.</p>}
  </section>;
}

export function OreJourneyPlayer({ plan, record, handoff }: Receipt) {
  const [state, setState] = useState(initialFullOreState), [speed, setSpeed] = useState(60), [view, setView] = useState<OreJourneyView>('follow'), [ready, setReady] = useState(false);
  const [bfState, setBFState] = useState(initialBFTransferState), [bfReady, setBFReady] = useState(false);
  const [torpedoDetail, setTorpedoDetail] = useState<TorpedoBofDetail>('context');
  const postBF = usePostBFPlayer(plan.topology, handoff.product_id, bfState.status === 'finished', ready && bfReady);
  const tapping = useBFTapping(bfState.status === 'finished', ready && bfReady && postBF.ready, `${handoff.product_id}:${handoff.route_id}:${handoff.branch_id}:${handoff.bf.sha256}`);
  const torpedo = useTorpedoBof(tapping.state, tapping.binding, { key: `${handoff.product_id}:${postBF.record?.route_id ?? ''}:${postBF.record?.branch_id ?? ''}:${handoff.bf.sha256}:${postBF.record?.bof.sha256 ?? ''}`, viewportReady: ready && bfReady && postBF.ready });
  const bofProcess = useBofProcess({ tapping: tapping.state, torpedo: torpedo.state, binding: torpedo.binding, viewportReady: ready && bfReady && postBF.ready, contextKey: `${handoff.product_id}:${postBF.record?.route_id ?? ''}:${postBF.record?.branch_id ?? ''}:${handoff.bf.sha256}:${postBF.record?.bof.sha256 ?? ''}` });
  const firstLadleLf = useFirstLadleLf({ bofState: bofProcess.state, bofReceipt: bofProcess.receipt, viewportReady: ready && bfReady && bofProcess.ready, onActivate: () => { tapping.selectView('overview'); torpedo.selectView('discharge'); bofProcess.selectView('design'); postBF.setState(initialPostBFState()); setView('follow'); } });
  const lfRefining = useLfRefining({ bofState: bofProcess.state, bofReceipt: bofProcess.receipt, lfState: firstLadleLf.state, lfReceipt: firstLadleLf.receipt, viewportReady: ready && bfReady && bofProcess.ready && firstLadleLf.ready, onActivate: () => firstLadleLf.selectView('dock') });
  const lfTundish = useLfTundish({ refiningState: lfRefining.state, refiningReceipt: lfRefining.receipt, viewportReady: ready && bfReady && lfRefining.ready, onActivate: () => { lfRefining.selectView('sample'); lfRefining.leave(); firstLadleLf.selectView('dock'); } });
  const castMold = useCastMold({ tundishState: lfTundish.state, tundishReceipt: lfTundish.receipt, viewportReady: ready && bfReady && lfTundish.ready, onActivate: () => { lfTundish.selectView('receiver'); lfTundish.leave(); } });
  const castStrand = useCastStrand({ moldState: castMold.state, moldReceipt: castMold.receipt, viewportReady: ready && bfReady && castMold.ready, onActivate: () => { castMold.selectView('receiver'); castMold.leave(); } });
  const strandSnapshot = { state: castStrand.state, installationProfile: castStrand.installationProfile, view: castStrand.view, focused: castStrand.focused, sourceTime_s: castStrand.sourceTime_s, onApplied: castStrand.onApplied };
  const moldSnapshot = { state: castMold.state, view: castMold.view, focused: castMold.focused, castStrand: strandSnapshot };
  const tundishSnapshot = { state: lfTundish.state, view: lfTundish.view, focused: lfTundish.focused, castMold: moldSnapshot };
  const refiningSnapshot = { state: lfRefining.state, view: lfRefining.view, focused: lfRefining.focused, tundish: tundishSnapshot };
  const lfSnapshot = { state: firstLadleLf.state, view: firstLadleLf.view, focused: firstLadleLf.focused, refining: refiningSnapshot };
  const priorHistory = bofProcess.state.stage === 'received';
  const selectView = (next: OreJourneyView) => { castStrand.leave(); castMold.leave(); lfTundish.leave(); lfRefining.leave(); firstLadleLf.leave(); bofProcess.selectView('source'); torpedo.pause(); torpedo.selectView('source'); tapping.pause(); tapping.selectView('source'); postBF.setState(initialPostBFState()); setView(next); };
  const selectTappingView = (next: BFTappingView) => {
    castStrand.leave(); castMold.leave(); lfTundish.leave(); lfRefining.leave(); firstLadleLf.leave();
    bofProcess.selectView('source');
    torpedo.pause(); torpedo.selectView('source');
    tapping.selectView(next); postBF.setState(next === 'source' && postBF.ready ? { ...initialPostBFState(), status: 'paused' } : initialPostBFState()); setView('follow');
  };
  const selectTorpedoView = (next: TorpedoBofView) => { castStrand.leave(); castMold.leave(); lfTundish.leave(); lfRefining.leave(); firstLadleLf.leave(); bofProcess.selectView('source'); if (next === 'source') { selectTappingView('source'); return; } torpedo.selectView(next); tapping.selectView('overview'); postBF.setState(initialPostBFState()); setView('follow'); };
  const selectBofProcessView = (next: BofProcessView) => { castStrand.leave(); castMold.leave(); lfTundish.leave(); lfRefining.leave(); firstLadleLf.leave(); if (next === 'source') { selectTappingView('source'); return; } tapping.selectView('overview'); torpedo.selectView('discharge'); postBF.setState(initialPostBFState()); setView('follow'); bofProcess.selectView(next); };
  const startBofProcess = () => { selectBofProcessView(bofProcess.view === 'source' ? 'outlet' : bofProcess.view); bofProcess.start(); };
  const startTorpedo = () => { selectTorpedoView(torpedo.view === 'source' ? 'follow' : torpedo.view); torpedo.start(); };
  const resetTorpedo = () => { selectTorpedoView('follow'); torpedo.reset(); };
  const startTapping = () => { selectTappingView(tapping.view === 'source' ? 'overview' : tapping.view); tapping.start(); };
  const resetTapping = () => { tapping.reset(); selectTappingView('overview'); };
  const onReady = useCallback((value: boolean) => { setReady(value); if (!value) { setState(pauseFullOreJourney); setBFState(pauseBFTransfer); } }, []);
  const onBFReady = useCallback((value: boolean) => { setBFReady(value); if (!value) setBFState(pauseBFTransfer); }, []);
  const pose = sampleFullOreMotion(plan, state.time_s), total = plan.motion.frames.at(-1)?.time_s ?? 0;
  const bfActive = bfState.status !== 'ready', bfPose = sampleBFTransfer(bfState.time_s, bfState.gate);
  const cumulative = state.time_s + (bfActive ? bfState.time_s : 0), statusLabel = bfActive ? bfTransferStatusLabels[bfState.status] : statuses[state.status];
  const stageLabel = bfActive ? `CHARGE → BF-A 신규 설계 · ${bfTransferPhaseLabel(bfPose.phase)}` : sectionLabels[pose.section_id];
  useEffect(() => {
    const hide = () => { if (document.hidden) { setState(pauseFullOreJourney); setBFState(pauseBFTransfer); } };
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, []);
  useEffect(() => {
    if ((state.status !== 'running' && bfState.status !== 'running') || !ready || (bfActive && !bfReady)) return;
    let frame = 0, previous: number | null = null;
    const tick = (now: number) => {
      const delta = previous === null ? 0 : Math.min(.1, Math.max(0, now - previous) / 1000); previous = now;
      if (bfActive) setBFState(current => advanceBFTransfer(current, delta * (current.gate === 'cycle' ? 1 : Math.min(speed, 5))));
      else setState(current => {
        const section = plan.sections.find(row => row.end_s > current.time_s + 1e-8);
        const releasing = current.time_s >= (plan.motion.closed_stop_s ?? Infinity);
        const rate = releasing ? Math.min(speed, 1) : section?.id.startsWith('deck') ? speed : Math.min(speed, section?.id.startsWith('corner') ? 2 : 5);
        const step = section ? Math.min(delta, Math.max(0, section.end_s - current.time_s) / rate) : delta;
        return advanceFullOreJourney(plan, current, step, rate);
      });
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [plan, ready, speed, state.status, bfActive, bfReady, bfState.status]);
  const stop = plan.motion.closed_stop_s ?? Infinity;
  const canOpen = state.status === 'gate_wait' && state.wait_observed && state.time_s >= stop && state.gate === 'closed';
  return <>
    <div className="route-trace-controls" role="group" aria-label="주조 장면 생성 전 설치 프로필">
      <label>주조 설치 선택 <select data-testid="cast-strand-installation-profile" value={castStrand.installationProfile} disabled={castStrand.installationLocked} onChange={event => {
        const next = event.target.value; if (next === 'native-v5' || next === 'original-guide-only') castStrand.selectInstallationProfile(next);
      }}><option value="native-v5">전체 원본 프레임 수신 v5 · 기본</option><option value="original-guide-only">원본 가이드 전용 · 두 원본 롤 궤도 확인 후 지지 유지</option></select></label>
      <p>설치는 실제 주조 장면 생성 전에 선택합니다. 원본 가이드 전용은 새 수신 장치를 설치하지 않으며, 실제 궤도 검증 후 기존 가이드 지지를 유지합니다. 전량 인계 완료가 아닙니다.{castStrand.installationLocked ? ' 현재 설치는 고정되어 있으며 Pause/Reset으로 바뀌지 않습니다.' : ''}</p>
    </div>
    <div className="ore-journey-toolbar" role="group" aria-label="원료 연속 이송 제어">
      <button data-ore-journey-action="play" disabled={!ready || state.status === 'running' || state.status === 'gate_wait' || state.status === 'finished'} onClick={() => setState(current => startFullOreJourney(plan, current))}>{state.status === 'paused' ? '이어서 재생' : '연속 재생'}</button>
      <button data-ore-journey-action="pause" disabled={state.status !== 'running'} onClick={() => setState(pauseFullOreJourney)}>일시정지</button>
      <label>벨트 재생 속도 <select aria-label="벨트 재생 속도" value={speed} onChange={event => setSpeed(Number(event.target.value))}>{[1, 10, 60].map(value => <option key={value} value={value}>{value}배</option>)}</select></label>
      <button data-ore-journey-view="follow" aria-pressed={view === 'follow' && postBF.state.status === 'ready'} onClick={() => selectView('follow')}>원료 따라보기</button>
      <button data-ore-journey-view="overview" aria-pressed={view === 'overview' && postBF.state.status === 'ready'} onClick={() => selectView('overview')}>전체 경로 보기</button>
      <button data-ore-journey-gate="closed" aria-pressed={state.gate === 'closed'} disabled={state.time_s > stop} onClick={() => setState(current => setFullOreGate(plan, current, 'closed'))}>게이트 닫기</button>
      <button data-ore-journey-gate="open" aria-pressed={state.gate === 'open'} disabled={!canOpen} onClick={() => setState(current => setFullOreGate(plan, current, 'open'))}>게이트 열기</button>
    </div>
    <OreJourneyViewport plan={plan} record={record} handoff={handoff} state={state} bfState={bfState} postBFState={postBF.state} postBFRecord={postBF.record} onPostBFReady={postBF.onReady} tappingState={tapping.state} tappingView={tapping.view} torpedo={{ state: torpedo.state, view: torpedo.view, detail: torpedoDetail, process: { state: bofProcess.state, view: bofProcess.view, firstLadleLf: lfSnapshot } }} onBofReceipt={bofProcess.onReceipt} firstLadleLfCallbacks={{ onReceipt: firstLadleLf.onReceipt, onDocked: firstLadleLf.onDocked, refining: { onReceipt: lfRefining.onReceipt, onComplete: lfRefining.onComplete, tundish: { onReceipt: lfTundish.onReceipt, onComplete: lfTundish.onComplete, castMold: { onReceipt: castMold.onReceipt, onComplete: castMold.onComplete, castStrand: { onReceipt: castStrand.onReceipt, onComplete: castStrand.onComplete } } } } }} onTorpedoReady={torpedo.onReady} onTorpedoBinding={torpedo.onBinding} onTappingReady={tapping.onReady} onTappingBinding={tapping.onBinding} tappingControls={<>
      <BFTappingViewportControls history={priorHistory} state={tapping.state} view={tapping.view} ready={tapping.ready} onStart={startTapping} onPause={tapping.pause} onReset={resetTapping} onTap={tapping.toggleTap} onView={selectTappingView} />
      <TorpedoBofControls history={priorHistory} player={{ ...torpedo, start: startTorpedo, reset: resetTorpedo, selectView: selectTorpedoView }} receipt={sampleBFTapping(tapping.state).received} detail={torpedoDetail} onDetail={setTorpedoDetail} />
      <BofProcessControls firstLadleLf={lfSnapshot} player={{ ...bofProcess, start: startBofProcess, selectView: selectBofProcessView, reset: () => { selectBofProcessView('design'); bofProcess.reset(); } }} />
      <FirstLadleLfControls tundish={tundishSnapshot} player={{ ...firstLadleLf, selectView: next => { castStrand.leave(); castMold.leave(); lfTundish.leave(); lfRefining.leave(); firstLadleLf.selectView(next); }, start: () => { castStrand.leave(); castMold.leave(); lfTundish.leave(); lfRefining.leave(); return firstLadleLf.start(); }, step: () => { castStrand.leave(); castMold.leave(); lfTundish.leave(); lfRefining.leave(); return firstLadleLf.step(); } }} />
      <LfRefiningControls tundish={tundishSnapshot} player={{ ...lfRefining, start: () => { castStrand.leave(); castMold.leave(); lfTundish.leave(); return lfRefining.start(); }, step: () => { castStrand.leave(); castMold.leave(); lfTundish.leave(); return lfRefining.step(); }, reset: () => { castStrand.leave(); castMold.leave(); lfTundish.leave(); lfRefining.reset(); }, selectView: next => { castStrand.leave(); castMold.leave(); lfTundish.leave(); lfRefining.selectView(next); } }} />
      <LfTundishControls castMold={moldSnapshot} player={{ ...lfTundish, start: () => { castStrand.leave(); castMold.leave(); return lfTundish.start(); }, step: () => { castStrand.leave(); castMold.leave(); return lfTundish.step(); }, reset: () => { castStrand.leave(); castMold.leave(); lfTundish.reset(); }, selectView: next => { castStrand.leave(); castMold.leave(); lfTundish.selectView(next); } }} />
      <CastMoldControls castStrand={strandSnapshot} player={{ ...castMold, start: () => { castStrand.leave(); return castMold.start(); }, step: () => { castStrand.leave(); return castMold.step(); }, reset: () => { castStrand.leave(); castMold.reset(); }, selectView: next => { castStrand.leave(); castMold.selectView(next); } }} />
      <CastStrandControls player={castStrand} />
    </>} speed={speed} view={view} stageLabel={stageLabel} statusLabel={statusLabel} onReady={onReady} onBFReady={onBFReady} onTrack={() => selectView('follow')} />
    <output className="ore-journey-status" aria-label="원료 연속 이송 상태" data-ore-journey-status={bfActive ? bfState.status : state.status} data-ore-journey-time-s={cumulative} data-ore-journey-stage={bfActive ? 'bf-transfer' : pose.section_id} data-ore-journey-gate={state.gate} data-ore-journey-position={JSON.stringify(bfActive ? bfPose.position_m : pose.position_m)}>
      <strong>{priorHistory ? '원료 → BF 선행 이력' : statusLabel}</strong> · {stageLabel}{!bfActive && <> · {pose.phase}</>}<br />누적 설계 시각 {cumulative.toFixed(2)}초 · 기존 여정 {state.time_s.toFixed(2)} / {total.toFixed(2)}초 · 같은 20 × 20 × 20 mm 원료
    </output>
    {state.status === 'gate_wait' && <p role="status">닫힌 게이트 신호로 분할 운반대에서 안전하게 대기합니다. ‘게이트 열기’를 누르면 같은 원료·같은 시각에서 원본 호퍼로 이어갑니다.</p>}
    {!ready && <p role="status">실제 설비 자산을 확인하는 중입니다. 확인이 끝나면 연속 재생을 시작할 수 있습니다.</p>}
    <BFTransferControls state={bfState} upstreamFinished={state.status === 'finished'} ready={ready && bfReady} upstreamDurationS={total} onStart={() => { setBFState(startBFTransfer); selectView('follow'); }} onPause={() => setBFState(pauseBFTransfer)} onOpen={() => setBFState(openBFTransferGate)} view={view} onView={selectView} />
    <BFTappingControls history={priorHistory} state={tapping.state} view={tapping.view} ready={tapping.ready} upstreamFinished={bfState.status === 'finished'} error={tapping.error} binding={tapping.binding} onStart={startTapping} onPause={tapping.pause} onReset={resetTapping} onTap={tapping.toggleTap} onView={selectTappingView} />
    <PostBFInspection state={postBF.state} record={postBF.record} ready={postBF.ready} upstreamFinished={bfState.status === 'finished'} error={postBF.error} onRetry={postBF.retry} onActivate={() => { castStrand.leave(); castMold.leave(); lfTundish.leave(); lfRefining.leave(); firstLadleLf.leave(); bofProcess.selectView('source'); torpedo.selectView('source'); tapping.selectView('source'); setView('follow'); }} onState={postBF.setState} />
    <OreHandoffInspection record={handoff} finished={state.status === 'finished'} continued={bfActive} view={view} onInspect={() => { if (state.status === 'finished') { setBFState(pauseBFTransfer); selectView('handoff'); } }} />
    <p className="route-scene-help">벨트는 선택한 배율, 집기·장입 기구는 최대 5배, 모서리는 최대 2배, 최종 투입은 1배로 보여줍니다. 파란 고리는 원료 위치 표시이며 크기 확대가 아닙니다. 드래그 회전 · 휠 확대. 화면을 벗어나면 일시정지합니다.</p>
    <details className="route-provenance"><summary>원본·설계 표본의 범위</summary><p>인증한 원본 야적장과 실제 벨트, 제출된 신규 기구, 원본 CHARGE GLB를 함께 표시합니다. 게이트는 닫힘 원본 0초 / 열림 원본 1.5초 자세를 유지합니다. 원료 준비면·구동·허용 하중·처리량·현장 운전 승인은 대기 중입니다. 운영 승인 0 · 발행 0.</p><dl>{Object.entries(plan.sourcePins).map(([name, hash]) => <div key={name}><dt>{name}</dt><dd>{hash}</dd></div>)}</dl><p>{record.sourceContact}</p></details>
  </>;
}
