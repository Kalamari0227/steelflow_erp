import { useEffect, useMemo, useState } from 'react';
import type { ComponentProps } from 'react';
import { productLabel, formLabel } from '../presentation';
import { RouteViewport } from './RouteViewport';
import { nominalLoadSummary, RouteLoadDetail } from './RouteLoadDetail';
import { EastRouteDetail } from './EastRouteDetail';
import { LadleCorridorDetail } from './LadleCorridorDetail';
import { eastEdges, eastRoute } from './routeEast';
import { RouteTraceControls } from './RouteTraceControls';
import type { TraceCursor, TracePathInput } from './routeTrace';
import { inspectionGeometryPaths } from './routeGeometry';
import { RawCorridorDetail } from './RawCorridorDetail';
import { ChargeIntakeDetail } from './ChargeIntakeDetail';
import { ChargeTransferPreview } from './ChargeTransferPreview';
import { chargeTransferLegs, chargeTransferSelection } from './chargeTransferSelection';
import { OreLoaderPreview } from './OreLoaderPreview';
import { OreJourneyPreview } from './OreJourneyPreview';
import { oreLoaderSelection } from './oreLoaderSelection';
import { resolveInspectionPreset } from './inspectionPreset';
import { SourceBindings } from './StationClearanceDetail';
import { connectedMovement, edgeBlocked, inspectionSearch, modeLabel, ownerLabel, parseInspectionSearch, parseRouteTopology, pendingLabel, stageLabel, traceablePaths, transitionPaths } from './routeTopology';
import type { InspectionSelection, RouteTopology, RouteTransition } from './routeTopology';
import './routeInspection.css';

const sources = import.meta.glob('../../../shared/miniature-route-topology.json', { import: 'default' });
const distance = (value: number) => `${value.toLocaleString('ko-KR', { maximumFractionDigits: 1 })} m`;

export function RouteInspection() {
  const [data, setData] = useState<RouteTopology | null>(null), [error, setError] = useState(''), [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setError('');
    const load = sources['../../../shared/miniature-route-topology.json'];
    if (!load) { setError('전체 공장 경로 원본이 아직 준비되지 않았습니다. 생성된 공유 좌표를 확인한 뒤 다시 열어 주세요.'); return; }
    void load().then(raw => { const parsed = parseRouteTopology(raw); if (active) setData(parsed); }).catch((reason: unknown) => {
      if (active) setError(`공유 경로 자료를 읽지 못했습니다. ${reason instanceof Error ? reason.message : String(reason)}`);
    });
    return () => { active = false; };
  }, [attempt]);
  return <main className="route-inspection">
    <header className="route-header"><div><a href="/">SteelFlow 운영 홈</a><h1>전체 공장 경로 기하 검사</h1></div><nav aria-label="검사 화면 이동"><a href="?inspect=CAST-SLAB">CAST-SLAB 스테이션 검사</a></nav></header>
    {error ? <section role="alert"><p>{error}</p><button onClick={() => setAttempt(value => value + 1)}>경로 자료 다시 읽기</button></section> : data ? <InspectionContent data={data} /> : <p role="status">공유 공장 좌표와 20개 제품 경로를 읽는 중입니다.</p>}
  </main>;
}

function InspectionContent({ data }: { data: RouteTopology }) {
  const [selection, setSelection] = useState(() => {
    const initial = parseInspectionSearch(window.location.search);
    return resolveInspectionPreset(data, initial);
  });
  const [edgeId, setEdgeId] = useState(''), [gapsOnly, setGapsOnly] = useState(false);
  const route = data.routes.find(row => row.id === selection.routeId || row.product_id === selection.routeId) ?? data.routes[0];
  if (!route) throw new Error('검사할 제품 경로가 없습니다.');
  const branch = route.branches.find(row => row.id === selection.branchId);
  const shownRoute = useMemo(() => branch ? { ...route, stages: branch.stage_ids.flatMap(id => route.stages.find(row => row.id === id) ?? []), transitions: route.transitions.filter(row => branch.transition_ids.includes(row.id)) } : route, [route, branch]);
  const stage = route.stages.find(row => row.id === selection.stageId);
  const leg = route.transitions.find(row => row.id === selection.transitionId);
  const edges = useMemo(() => new Map(data.edges.map(row => [row.id, row])), [data]);
  const nodes = useMemo(() => new Map(data.nodes.map(row => [row.id, row])), [data]);
  const connectedCount = route.transitions.filter(row => connectedMovement(row, edges)).length;
  const totalConnectedCount = useMemo(() => data.routes.flatMap(row => row.transitions).filter(row => connectedMovement(row, edges)).length, [data, edges]);
  const loadSummary = useMemo(() => nominalLoadSummary(data), [data]);
  const east = useMemo(() => eastRoute(data), [data]), eastLeg = east?.legs.find(row => row.id === selection.eastLegId);
  const selectedPaths = useMemo(() => inspectionGeometryPaths(data, eastLeg ? [{ id: eastLeg.id, mode: eastLeg.mode, edges: eastEdges(eastLeg) }] : leg ? transitionPaths(leg, edges) : []), [data, eastLeg, leg, edges]);
  const traceKey = [route.id, branch?.id ?? '', stage?.id ?? '', leg?.id ?? '', edgeId, eastLeg?.id ?? '', selection.view, selection.blueprintId ?? '', selection.chargeView ?? ''].join('|');
  const tracePaths = useMemo(() => traceablePaths(edgeId ? selectedPaths.flatMap(path => {
    const edge = path.edges.find(row => row.id === edgeId);
    return edge ? [{ id: `${path.id}:edge:${edge.id}`, edges: [edge] }] : [];
  }) : selectedPaths), [edgeId, selectedPaths]);
  const change = (next: Partial<InspectionSelection>) => {
    const value = { ...selection, preset: undefined, eastLegId: undefined, blueprintId: undefined, chargeView: undefined, routeId: route.id, ...next };
    setSelection(value); setEdgeId('');
    window.history.pushState(null, '', inspectionSearch(value));
  };
  useEffect(() => {
    const restore = () => { setSelection(resolveInspectionPreset(data, parseInspectionSearch(window.location.search))); setEdgeId(''); };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, [data]);
  const transferSelection = selection.preset === 'charge-transfer' ? chargeTransferSelection(data, selection) : null;
  const loaderSelection = selection.preset === 'ore-loader' ? oreLoaderSelection(data, selection) : null;
  const journeySelection = selection.preset === 'ore-journey' ? oreLoaderSelection(data, selection) : null;
  const eligibleTransfer = chargeTransferLegs(data, route).length > 0;
  const openTransfer = () => {
    const next = chargeTransferSelection(data, selection) ?? chargeTransferSelection(data, { routeId: route.id, stageId: '', transitionId: '', view: 'focus' });
    if (next) change(next);
  };
  const openLoader = () => {
    const next = oreLoaderSelection(data, selection) ?? oreLoaderSelection(data, { routeId: route.id, stageId: '', transitionId: '', view: 'focus' });
    if (next) change(next);
  };
  const openJourney = () => {
    const next = oreLoaderSelection(data, selection) ?? oreLoaderSelection(data, { routeId: route.id, stageId: '', transitionId: '', view: 'focus' });
    if (next) change({ ...next, preset: 'ore-journey' });
  };
  const chooseLeg = (row: RouteTransition) => change({ transitionId: row.id, stageId: '', view: 'focus' });
  const legIndex = leg ? shownRoute.transitions.indexOf(leg) : -1;
  const visibleLegs = shownRoute.transitions.filter(row => (!gapsOnly || row.status === 'gap') && (!stage || row.from_stage_id === stage.id || row.to_stage_id === stage.id));
  const endpoint = (id: string | null) => {
    const port = data.ports.find(row => row.id === id), node = nodes.get(port?.node_id ?? '');
    return port ? `${ownerLabel(port.owner_id)} / ${port.socket_id}${node ? ` · [${node.position_m.map(value => value.toFixed(2)).join(', ')}] m` : ' · 좌표 없음'}` : '접속 포트 미확정';
  };
  const stageName = (id: string) => { const row = route.stages.find(item => item.id === id); return row ? stageLabel(row) : ownerLabel(id); };
  return <>
    <p className="route-admission" role="status">{selection.preset ? '신규 기구 설계 표본 · 제출된 형상과 작은 원료의 조건부 기하 검토입니다. 기존 위상 연결·물리 승인·산업 운전 승인은 변경하지 않습니다.' : '설계 초안 · 경로 연결은 위상 검사 결과입니다. 하드웨어 접점·하중·간섭의 물리 승인은 대기 중이며, 소재 이동은 재생하지 않습니다.'}</p>
    <section className="route-toolbar" aria-label="공장 경로 선택">
      <label>제품 경로 <select aria-label="제품 경로" value={route.id} onChange={event => change({ routeId: event.target.value, stageId: '', transitionId: '', branchId: '', view: 'route' })}>{data.routes.map(row => <option key={row.id} value={row.id}>{productLabel(row.product_id)} · 누락 {row.gap_count}</option>)}</select></label>
      <div className="route-view-buttons" role="group" aria-label="검사 범위">
        {([{ id: 'factory', title: '공장 전체' }, { id: 'world', title: '외부 운송 포함' }, { id: 'route', title: '선택 경로' }, { id: 'focus', title: '선택 지점 확대' }] as const).map(row => <button key={row.id} aria-pressed={selection.view === row.id} disabled={row.id === 'focus' && !stage && !leg} onClick={() => change({ view: row.id, preset: selection.preset })}>{row.title}</button>)}
      </div>
      <a href={inspectionSearch({ ...selection, routeId: route.id })} aria-label="현재 검사 주소">현재 검사 주소</a>
      <button data-route-preset="charge-transfer" disabled={!eligibleTransfer} aria-pressed={selection.preset === 'charge-transfer'} onClick={openTransfer}>원료 이송 설계 표본</button>
      <button data-route-preset="ore-loader" disabled={!eligibleTransfer} aria-pressed={selection.preset === 'ore-loader'} onClick={openLoader}>원료 야적장 투입 표본</button>
      <button data-route-preset="ore-journey" disabled={!eligibleTransfer} aria-pressed={selection.preset === 'ore-journey'} onClick={openJourney}>야적장 → CHARGE 연속 이송</button>
      {selection.preset && <button onClick={() => change({ preset: undefined })}>기존 경로 검사로 돌아가기</button>}
    </section>
    <label className="route-branch-picker">입고·생산·출하 경로 <select aria-label="입고·생산·출하 경로" value={branch?.id ?? ''} onChange={event => change({ branchId: event.target.value, stageId: '', transitionId: '', view: 'route' })}><option value="">모든 경로 가지</option>{route.branches.map(row => <option key={row.id} value={row.id}>{branchTitle(row)} · 누락 {row.gap_count}</option>)}</select></label>
    {selection.preset && !transferSelection && !loaderSelection && !journeySelection && <p role="alert">선택 주소가 원료 이송 설계의 원본 13개 제품·26개 연결과 일치하지 않습니다. 해당 제품의 원료 구간을 선택한 뒤 설계 표본을 여세요.</p>}
    {journeySelection ? <OreJourneyPreview key={`${route.id}|${leg?.id ?? ''}`} data={data} route={shownRoute} leg={leg} /> : loaderSelection ? <OreLoaderPreview key={`${route.id}|${leg?.id ?? ''}`} data={data} route={shownRoute} leg={leg} view={selection.view} onSelectStage={id => change({ stageId: id, transitionId: '', view: 'focus' })} /> : transferSelection ? <ChargeTransferPreview key={`${route.id}|${leg?.id ?? ''}`} data={data} route={shownRoute} leg={leg} view={selection.view} onSelectStage={id => change({ stageId: id, transitionId: '', view: 'focus' })} /> : <InspectionScene data={data} route={shownRoute} stage={stage} leg={leg} edgeId={edgeId} eastLegId={eastLeg?.id ?? ''} chargeView={selection.chargeView} traceKey={traceKey} paths={tracePaths} view={selection.view} onSelectStage={id => change({ stageId: id, transitionId: '', view: 'focus' })} />}
    <div className="route-summary"><p aria-label="기하 연결 집계" data-connected-movement-count={connectedCount}><strong>{productLabel(route.product_id)}</strong> · {route.stages.length}단계 · 이동 기하 연결 {connectedCount}구간 · 운영 승인 0 · 누락 사유 {route.gap_count}</p><span>정지 작업·부분 경로·차단 진단은 연결 수에서 제외</span></div>
    <nav className="route-stages" aria-label="제품 경로 단계"><button aria-pressed={!stage && !leg} onClick={() => change({ stageId: '', transitionId: '', view: 'route' })}>경로 전체</button>{shownRoute.stages.map((row, index) => <button key={row.id} data-stage-id={row.id} aria-pressed={stage?.id === row.id} onClick={() => change({ stageId: row.id, transitionId: '', view: 'focus' })}><span>{index + 1}</span>{stageLabel(row)}<small>{row.equipment_id}</small></button>)}</nav>
    <div className="route-details-grid">
      <section className="route-leg-list" aria-labelledby="route-legs-title"><div className="route-section-heading"><h2 id="route-legs-title">{stage ? `${stageLabel(stage)} · 연결 구간` : '순서별 운송·인계 구간'}</h2><label><input type="checkbox" checked={gapsOnly} onChange={event => setGapsOnly(event.target.checked)} />누락 구간만</label></div>
        {visibleLegs.length ? <ol>{visibleLegs.map(row => <li key={row.id}><button data-leg-id={row.id} aria-pressed={leg?.id === row.id} onClick={() => chooseLeg(row)}><span>{route.transitions.indexOf(row) + 1}. {stageName(row.from_stage_id)} → {stageName(row.to_stage_id)}</span><small>{modeLabel(row.mode)} · {connectedMovement(row, edges) ? `기하 연결 · ${distance(row.length_m)} · 운영 승인 대기` : row.status === 'connected' ? '정지 작업·진단 · 이동 연결 수 제외' : `연결 누락 · ${row.gaps.length}개 사유`}</small></button></li>)}</ol> : <p>이 조건에 해당하는 구간이 없습니다.</p>}
      </section>
      <section className="route-selection-detail" aria-label="선택 지점 상세">
        <h2>{leg ? '선택 구간 상세' : stage ? `${stageLabel(stage)} · 위치` : '경로 읽는 방법'}</h2>
        {leg ? <>
          <p><strong>{stageName(leg.from_stage_id)} → {stageName(leg.to_stage_id)}</strong></p><p>{modeLabel(leg.mode)} · {connectedMovement(leg, edges) ? '기하 연결 / 물리 승인 대기' : leg.status === 'connected' ? '정지 작업·진단 / 이동 연결 수 제외' : '연결 누락 / 부분 경로만 검토'}</p>
          <div className="route-step-controls"><button disabled={legIndex <= 0} onClick={() => { const previous = shownRoute.transitions[legIndex - 1]; if (previous) chooseLeg(previous); }}>이전 구간</button><button disabled={legIndex < 0 || legIndex >= shownRoute.transitions.length - 1} onClick={() => { const next = shownRoute.transitions[legIndex + 1]; if (next) chooseLeg(next); }}>다음 구간</button></div>
          <dl><dt>시작 위치</dt><dd>{endpoint(leg.from_port_id)}</dd><dt>도착 위치</dt><dd>{endpoint(leg.to_port_id)}</dd>{leg.transport_from_port_id && <><dt>운송 부분 시작</dt><dd>{endpoint(leg.transport_from_port_id)}</dd></>}{leg.transport_to_port_id && <><dt>운송 부분 끝</dt><dd>{endpoint(leg.transport_to_port_id)}</dd></>}<dt>원본 구간 ID</dt><dd>{leg.id}</dd></dl>
          {!!leg.gaps.length && <div className="route-gap-reasons"><h3>연결·물리 대기 사유</h3><ul>{leg.gaps.map((row, index) => <li key={index}><strong>{pendingLabel(row.code)}</strong><p>{row.detail}</p><small>{row.code} · 근거: {row.reference}</small></li>)}</ul></div>}
          {selectedPaths.length > 0 && <><h3>{leg.status === 'gap' ? '연결된 부분 경로 · 인계 누락에서 중단' : '실제 경로 간선 · 진행 순서'}</h3><p>간선을 선택하면 해당 선분과 양 끝점을 확대합니다. 부분 경로 사이의 누락은 연결하지 않습니다.</p>{selectedPaths.map((path, pathIndex) => <div key={path.id}><p>{pathIndex + 1}. {modeLabel(path.mode)} · {path.edges.length}개 간선</p><ol className="route-edge-list">{path.edges.map((row, index) => <li key={`${index}:${row.id}`}><button data-edge-id={row.id} aria-pressed={edgeId === row.id} onClick={() => setEdgeId(row.id)}>{index + 1}. {row.id}<small>{modeLabel(row.mode)} · {distance(row.length_m)}{edgeBlocked(row) && ' · 현장 차단 / 커서 중단'}</small>{!!row.obstruction_ids?.length && <small>차단 근거: {row.obstruction_ids.join(', ')}</small>}</button></li>)}</ol></div>)}</>}
          {leg.pending_checks.length > 0 && <details><summary>남은 물리 검사</summary><ul>{leg.pending_checks.map((row, index) => <li key={index}>{typeof row === 'string' ? pendingLabel(row) : JSON.stringify(row)}</li>)}</ul></details>}
          <RouteLoadDetail data={data} leg={leg} />
          <RawCorridorDetail data={data} paths={selectedPaths} onLoadingPreview={eligibleTransfer ? openLoader : undefined} onJourneyPreview={eligibleTransfer ? openJourney : undefined} />
          {!transferSelection && !loaderSelection && !journeySelection && <ChargeIntakeDetail data={data} leg={leg} view={selection.chargeView} onFocus={chargeView => change({ chargeView, view: 'focus' })} />}
          <LadleCorridorDetail data={data} leg={leg} blueprintId={selection.blueprintId} onBlueprint={id => change({ blueprintId: id, view: 'focus' })} onFocusRoute={() => change({ view: 'focus' })} />
          {east && <EastRouteDetail east={east} leg={leg} selectedId={eastLeg?.id ?? ''} onSelect={id => change({ eastLegId: id, view: 'focus' })} />}
          <details><summary>원본 정책 식별자</summary><ul>{leg.source_ids.map(id => <li key={id}>{id}</li>)}</ul></details>
        </> : stage ? <><p>{ownerLabel(stage.equipment_id)} · {stage.equipment_id}</p><p>{formLabel(stage.input_form ?? '') || '입력 형태 미지정'} → {formLabel(stage.output_form ?? '') || '출력 형태 미지정'}</p><dl>{stage.port_ids.map(id => <div key={id}><dt>{id}</dt><dd>{endpoint(id)}</dd></div>)}</dl>{!stage.port_ids.length && <p>공유 원본에 연결 포트가 없습니다. 임의의 설비 중심으로 연결하지 않습니다.</p>}</> : <><p>단계를 선택해 실제 설비 위치와 인접 구간을 확인하세요. 운송 구간을 선택하면 원본 간선 순서와 접속 포트를 볼 수 있습니다.</p><p>황갈색은 선택 경로, 청록색은 선택 구간입니다. 누락 구간은 선을 연결하지 않고 확인 가능한 양쪽 위치만 표시합니다.</p></>}
      </section>
    </div>
    <SourceBindings data={data} />
    <details className="route-provenance"><summary>공유 좌표 출처·승인 상태</summary><p>설계 원본의 설비 외곽·구역 경계와 유향 경로입니다. 상세 기구 GLB 및 물리 승인을 대신하지 않습니다.</p><dl><dt>월드 SHA-256</dt><dd>{data.world_sha256}</dd><dt>상태 / 발행 수</dt><dd>{data.status} / {data.world_publications}</dd><dt>전체 경로</dt><dd>{data.summary.route_count}개 · 이동 기하 연결 {totalConnectedCount}구간 · 운영 승인 0 · 누락 사유 {data.summary.gap_count}</dd>{loadSummary && <><dt>현재 소스 명목 소켓 선언</dt><dd data-nominal-socket-count={loadSummary.count}>{loadSummary.count}개 · 원문 {loadSummary.literal} / 정규 계열 {loadSummary.canonical} / 메서드 미기록 {loadSummary.unrecorded} · 런타임 미검증</dd></>}</dl><p>위 명목 집계는 현재 공유 파일에 결합된 소스 기준이며, 과거 감사 집계와 분리합니다.</p>{data.admission !== undefined && <pre>{JSON.stringify(data.admission, null, 2)}</pre>}<ul>{data.sources.map(row => <li key={row.path}>{row.path}<small>{row.sha256}</small></li>)}</ul></details>
  </>;
}

function InspectionScene({ traceKey, paths, ...viewportProps }: Omit<ComponentProps<typeof RouteViewport>, 'traceCursor'> & { traceKey: string; paths: readonly TracePathInput[] }) {
  const [cursor, setCursor] = useState<TraceCursor | null>(null);
  return <><RouteViewport {...viewportProps} traceCursor={cursor?.selectionKey === traceKey ? cursor : null} /><RouteTraceControls selectionKey={traceKey} paths={paths} onCursor={setCursor} /></>;
}

function branchTitle(branch: RouteTopology['routes'][number]['branches'][number]): string {
  const parts = branch.id.split(':'), kind = ({ process: '생산·검사·창고·고객', receipt: '입고', dispatch: '출하·품질', raw_receipt: '원료 해상 입고', optional_exit: '선택 출측' })[branch.kind] ?? branch.kind;
  if (branch.kind === 'process') return kind;
  if (branch.kind === 'receipt') return `${kind} · ${ownerLabel(`receipt:${parts[2] ?? ''}`)} · ${parts.at(-1) === 'direct_sale' ? '직접 판매' : parts.at(-1) === 'processing' ? '가공 투입' : '원본 적용 범위'}`;
  return `${kind} · ${modeLabel(branch.mode ?? (parts.at(-1) === 'quality' ? 'quality' : parts.at(-1) ?? ''))}`;
}
