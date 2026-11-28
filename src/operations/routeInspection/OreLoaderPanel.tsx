import { useEffect, useMemo, useState } from 'react';
import { RouteViewport } from './RouteViewport';
import { ChargeTransferControls } from './ChargeTransferControls';
import type { TransferPlaybackSnapshot } from './ChargeTransferControls';
import type { FactoryRoute, InspectionView, RouteTopology, RouteTransition } from './routeTopology';
import type { OreLoaderRecord, OreLoaderSceneInput, OreLoaderView } from './oreLoaderVisual';
import { ORE_BASELINES } from './oreLoaderSource';

type Props = { readonly data: RouteTopology; readonly route: FactoryRoute; readonly leg?: RouteTransition; readonly view: InspectionView; readonly record: OreLoaderRecord | null; readonly error: string; readonly onRetry: () => void; readonly onSelectStage: (id: string) => void };
const views = [
  { id: 'mechanism', label: '로더·첫 벨트 투입부' }, { id: 'stockpile', label: '원료 더미 주변' },
  { id: 'pickup', label: '집기 기구 확대' }, { id: 'handoff', label: '첫 벨트 인계 확대' }, { id: 'sample', label: '20mm 표본 따라보기' },
] as const;

export function OreLoaderPanel({ data, route, leg, view, record, error, onRetry, onSelectStage }: Props) {
  const [mode, setMode] = useState<'original' | 'design'>('design'), [focus, setFocus] = useState<OreLoaderView>('mechanism');
  const [localScope, setLocalScope] = useState<InspectionView | null>(null), [snapshot, setSnapshot] = useState<TransferPlaybackSnapshot | null>(null);
  useEffect(() => { setLocalScope(null); }, [view]);
  const occurrence = record?.occurrences.find(row => row.id === leg?.id && row.product_id === route.product_id && row.branch_id === leg.branch_id);
  const key = `${record?.model.sha256 ?? ''}|${route.id}|${leg?.id ?? ''}`;
  const active = snapshot?.selectionKey === key ? snapshot : null;
  const input = useMemo<OreLoaderSceneInput | undefined>(() => record && occurrence && !error ? { model: record.model, mode, focus } : undefined, [record, occurrence, error, mode, focus]);
  const model = record?.model;
  const position = active?.sample.position_m;
  const beltDistance = model && position && active && active.state.time_s >= model.handoff_time_s
    ? Math.max(0, (position[0] - model.handoff_m[0]) * (model.belt_end_m[0] < model.handoff_m[0] ? -1 : 1)) : 0;
  const changeMode = (value: 'original' | 'design') => { if (value !== mode) { setSnapshot(null); setMode(value); } };
  return <section className="route-transfer-preview" aria-label="원료 야적장 투입 표본" data-ore-loader-source-sha256={model?.sha256}>
    <h2>원료 야적장 → 첫 벨트 투입 표본</h2>
    <p>원본 원료 더미에서 같은 20mm 표본을 집어 첫 벨트로 인계하고, 벨트 위에서 실제 거리를 이동하는 설계 검사입니다. 모든 형상은 실제 미터 크기로 표시합니다. 신규 로더·지지·구동·허용 하중·처리량·실제 운전 승인은 대기 중입니다.</p>
    {error ? <div role="alert"><p>{error}</p><p>검증되지 않은 자료로 표본을 움직이지 않습니다. 기존 원료 경로와 누락 구간 검사는 계속 사용할 수 있습니다.</p><button onClick={onRetry}>야적장 투입 자료 다시 읽기</button></div> : !record ? <p role="status">원본 더미·첫 벨트·신규 로더 자료를 대조하는 중입니다.</p> : !occurrence ? <p role="alert">선택한 구간이 실제 원료 연결에 포함되지 않아 표본 재생을 거부했습니다.</p> : <>
      <div role="group" aria-label="야적장 원본과 신규 로더 비교" className="route-view-buttons">
        <button data-ore-loader-mode="original" aria-pressed={mode === 'original'} onClick={() => changeMode('original')}>원본 더미·첫 벨트</button>
        <button data-ore-loader-mode="design" aria-pressed={mode === 'design'} onClick={() => changeMode('design')}>신규 로더 설계</button>
      </div>
      <p>{mode === 'original' ? '원본 더미와 실제 첫 벨트만 비교합니다. 원래 미확정이던 투입 인계는 연결하지 않습니다.' : '제출된 새 로더와 조건부 기하 검증 경로입니다. 집기점의 더미2는 새로 제안한 준비 재료 2개로 바꾸어 표시하며, 현장 준비 작업 승인은 대기 중입니다. 초기 원료 접촉 → 기구의 집기·지지 → 벨트 투입을 구분합니다.'} 원본/설계 전환은 표본을 처음 위치로 되돌립니다.</p>
      <div role="group" aria-label="야적장 투입 검사 시점" className="route-view-buttons">{views.map(row => <button key={row.id} data-ore-loader-view={row.id} aria-pressed={(localScope ?? view) === 'focus' && focus === row.id} onClick={() => { setFocus(row.id); setLocalScope('focus'); }}>{row.label}</button>)}<button data-ore-loader-view="factory" onClick={() => setLocalScope('factory')}>공장 맥락 보기</button></div>
    </>}
    <RouteViewport data={data} route={route} leg={leg} edgeId="" eastLegId="" traceCursor={null} oreLoader={input} transferSample={active} view={localScope ?? view} onSelectStage={onSelectStage} />
    {input && mode === 'design' && <ChargeTransferControls key={key} selectionKey={key} plan={input.model.motion} onSample={setSnapshot} />}
    {input && <p><output aria-label="첫 벨트 하류 이동 거리" data-ore-loader-belt-distance-m={beltDistance}>첫 벨트 인계 후 이동 {beltDistance.toFixed(3)} m</output> · 실제 표본 크기는 20 × 20 × 20 mm입니다. 파란 고리는 위치 표시이며 원료의 물리 크기를 키우지 않습니다. 가까운 표면은 ‘20mm 표본 따라보기’로 확인하세요.</p>}
    {record && <details className="route-provenance"><summary>원료·로더·등급 수치의 원본과 검사 범위</summary>
      <p>{record.sourceRegistration}</p><p>{record.sourceContact}</p>
      <p>대표 표본 질량 미정 · 신규 로더 허용 하중·처리량 미정 · 운영 승인 0 · 발행 0. 기존 설비·소켓의 명목 값과 계획 금속량은 각각 해당 원본 역할의 수치이며 새 로더의 정격·실제 광석 총중량·일괄 투입 승인을 뜻하지 않습니다.</p>
      <dl><dt>설계 파일</dt><dd>shared/miniature-ore-loader.json</dd><dt>설계 SHA-256</dt><dd>{model?.sha256}</dd><dt>기준 경로</dt><dd>{ORE_BASELINES.topology}</dd><dt>기존 장입 설계</dt><dd>{ORE_BASELINES.bypass}</dd><dt>원본 연결</dt><dd>{occurrence?.source_connection_id ?? '적용 범위 밖'} · {record.occurrences.length}개 공정/해상 구간</dd><dt>집기 표본 시작</dt><dd>[{model?.pickup_m.join(', ')}] m</dd><dt>첫 벨트 인계</dt><dd>[{model?.handoff_m.join(', ')}] m</dd><dt>벨트 하류 도착</dt><dd>[{model?.belt_end_m.join(', ')}] m</dd></dl>
      <h3>명목·계획 수치의 실제 출처</h3><ul>{record.ratings.map(row => <li key={`${row.owner}:${row.role}`}><strong>{row.owner} · {row.role}</strong><p>{row.value}</p><small>{row.reference}</small></li>)}</ul>
      <h3>남은 승인</h3><ul>{record.pending.map(row => <li key={row}>{row}</li>)}</ul>
      <h3>원본 파일</h3><ul>{record.sources.map(row => <li key={row.path}>{row.path}<small>{row.sha256}</small></li>)}</ul>
      <details><summary>설치된 기존 프리미티브 원본 근거</summary><ul>{record.externalSources.map(row => <li key={row.source_path}>{row.source_path}<small>확인한 원본 위치: {row.resolved_path}</small><small>{row.sha256}</small></li>)}</ul><p>기존 형상 생성기의 실제 설치 원본 근거이며, 새 자산으로 복사·발행하지 않습니다.</p></details>
    </details>}
  </section>;
}
