import type { Dispatch, SetStateAction } from 'react';
import type { PostBFRecord } from './postBFRecord';
import { initialPostBFState, inspectPostBFPhase, pausePostBF, postBFDuration, postBFPhases, samplePostBF, startPostBF } from './postBFPlayback';
import type { PostBFState } from './postBFPlayback';
import { PostBFReplayDetails } from './PostBFReplayDetails';

type Props = {
  readonly state: PostBFState; readonly record: PostBFRecord | null; readonly ready: boolean; readonly upstreamFinished: boolean;
  readonly error: string; readonly onRetry: () => void; readonly onActivate: () => void;
  readonly onState: Dispatch<SetStateAction<PostBFState>>;
};
const descriptions = {
  landed: '같은 20mm 시료의 마지막 확인 위치는 BF-A 노저입니다. 이 단면은 같은 원본 고로의 카메라 절단면입니다.',
  gate: 'BF-A의 실제 charge_gate와 top_charge_seal입니다. 장입을 마친 원본 닫힘 자세이며 출선 드릴과 별개의 기구입니다.',
  conversion: '원본 공정 규칙은 BF-A에서 ORE를 HOT_METAL로 바꿉니다. 아래 논리 상태는 시료의 용융 관측이나 실행 서버의 원장 반영을 뜻하지 않습니다.',
  drill: 'BF-A.tap_control 원본 클립이 tap_drill_hub와 tap_drill_arm을 움직입니다. 고로벽의 출선구 개방이나 액체 이동은 이 클립으로 입증되지 않습니다.',
  runner: '원본 tap_race와 양쪽 출선 홈 벽을 가까이 검사합니다. 정적 러너 형상이며 용탕 흐름·배출량 애니메이션은 없습니다.',
  exit: 'BF-A 실제 exit 접촉 위치를 검사합니다. 노저 → 출구의 열린 물리 통로가 확인되지 않아 입자는 노저에서 유지됩니다.',
  'vehicle-reference': '계획은 TORPEDO-A와 두 크레인을 지정합니다. 현재 공개 자산에 배치가 확인된 토피도는 없어 차량을 임의로 놓거나 충전하지 않습니다.',
  'bof-boundary': 'BOF-A는 다음 논리 공정 설비입니다. 실제 원본 노와 입구를 검사하며, BF에서 여기까지의 물리 이동·물리 인수는 미확정입니다.',
  WAITING: '원본 운반 상태 기계의 BF 버퍼 대기입니다. 물질은 BF-A 측 논리 위치에 있고 적재가 시작되지 않았습니다.',
  LOADING: '원본 운반 상태 기계에서 출발 크레인이 적재를 담당합니다. 이 도식은 액체 주입이나 물리적 크레인 동작을 재현하지 않습니다.',
  IN_TRANSIT: '원본 운반 상태 기계에서 TORPEDO-A가 보관 주체입니다. 물질 도식의 보관 상태만 바뀌며 20mm 시료와 차량 메시는 이동하지 않습니다.',
  UNLOADING: '원본 운반 상태 기계에서 도착 크레인이 하역을 담당합니다. BF → BOF 물리 궤적은 여전히 미확정입니다.',
  ARRIVED: '원본 운반 상태 기계의 ARRIVED는 BOF 입력 위치의 모의 인수입니다. 실제 서버 인수 이벤트나 원래 20mm 입자의 물리 인수를 뜻하지 않습니다.',
} as const;
export function PostBFInspection({ state, record, ready, upstreamFinished, error, onRetry, onActivate, onState }: Props) {
  const phase = samplePostBF(state.time_s, record), active = state.status !== 'ready';
  const form = state.time_s >= 4 + (record?.conversion.erp_duration_s ?? 6) ? 'HOT_METAL' : 'ORE';
  const custody = record?.custody.phases.find(row => row.status === phase.id);
  const guard = { upstreamFinished, sourceReady: ready && record !== null };
  return <section className="ore-handoff-inspection" aria-label="BF 착지 이후 공정·출선·인계 검사">
    <h3>BF 착지 이후 · 공정과 출선·인계 검사</h3>
    <div className="ore-journey-toolbar" role="group" aria-label="고로 후속 검사 제어">
      <button data-post-bf-action="start" disabled={!guard.upstreamFinished || !guard.sourceReady || active} onClick={() => { onActivate(); onState(current => startPostBF(current, guard)); }}>BF 이후 공정·출선 검사</button>
      <button data-post-bf-action="pause" disabled={state.status !== 'running'} onClick={() => onState(pausePostBF)}>후속 검사 일시정지</button>
      <button data-post-bf-action="resume" disabled={state.status !== 'paused' || !guard.sourceReady} onClick={() => { onActivate(); onState(current => startPostBF(current, guard)); }}>후속 검사 이어서 재생</button>
      <button data-post-bf-action="reset" disabled={!active} onClick={() => onState(initialPostBFState())}>BF 착지 상태로 돌아가기</button>
    </div>
    {!upstreamFinished && <p>같은 원료의 ‘BF-A 실제 노내 착지 완료’ 이후에 이어집니다.</p>}
    {upstreamFinished && !ready && !error && <p role="status">고로 후속 공정 출처와 BOF 원본 자산을 확인하는 중입니다.</p>}
    {error && <div role="alert"><p>{error}</p><button data-post-bf-action="retry" onClick={onRetry}>고로 후속 원본 다시 확인</button></div>}
    {record && <>
      <output className="ore-journey-status" aria-label="고로 후속 검사 상태" data-post-bf-status={state.status} data-post-bf-phase={phase.id} data-post-bf-time-s={state.time_s} data-post-bf-material={form} data-post-bf-operation={phase.id} data-post-bf-physical-boundary="unproven" data-post-bf-physical-receipt="false">
        <strong>{state.status === 'boundary' ? '원본 모의 인수 완료 · 물리 인계 미확정' : active ? phase.label : 'BF 완료 후 검사 준비'}</strong><br />검사 재생 {state.time_s.toFixed(2)} / {postBFDuration(record)}초 · {state.status === 'running' ? '1배 재생' : '정지'}
      </output>
      {active && <>
        <div className="ore-journey-toolbar" role="group" aria-label="고로 후속 단계·근접 카메라">{postBFPhases(record).map(row => <button key={row.id} data-post-bf-phase-select={row.id} aria-pressed={phase.id === row.id} onClick={() => onState(current => inspectPostBFPhase(current, row.id, record))}>{row.label}</button>)}</div>
        <p>{descriptions[phase.id]}</p>
        <p aria-label="물질 논리 상태" data-post-bf-logical-form={form}><strong>논리 공정 도식</strong> · BF-A: ORE → <strong>{form}</strong> → 다음 BOF-A: HOT_METAL → LIQUID_STEEL<br />원본 ERP 변환 시간 {record.conversion.erp_duration_s}초 · 검사 재생 시계와 공정 시계는 독립입니다. 같은 고체 시료가 HOT_METAL 덩어리가 되어 이동하는 표현이 아닙니다.</p>
        <p>물리 경계: 입자 이동 0m · 물리 인수 미확정 · 경로 승인 {record.handoff.physical_admission}. 원본 접촉 물질명 LIQUID_IRON과 공정 물질명 HOT_METAL을 구분합니다.</p>
        {custody && <output className="ore-journey-status" aria-label="출처 기반 모의 운반 상태" data-post-bf-custody={custody.status} data-post-bf-custodian={custody.custodian_id} data-post-bf-location={custody.location_id} data-post-bf-live-execution="false">
          <strong>출처 기반 모의 인계 · {custody.status}</strong><br />보관 주체 {custody.custodian_id} · 논리 위치 {custody.location_id}<br />원본 이벤트 {custody.event_type ?? '대기 행 · 이벤트 없음'} · 원본 단계 시간 {custody.duration_ms === null ? custody.status === 'ARRIVED' ? '종료 · 후속 일정 별도' : '자원 일정에 따라 결정' : `${custody.duration_ms}ms`}<br />실행 서버 전송·원장 반영 없음 · 물질 버전 ID {record.custody.material_version_id ?? '미발급'} · 전송 ID {record.custody.transfer_id ?? '미발급'}
        </output>}
        <PostBFReplayDetails replay={record.replay} />
      </>}
      <details className="route-provenance"><summary>후속 공정 출처·확인 범위</summary><p>{record.product_id} · {record.branch_id} · {record.handoff.transition_id}</p><p>공정 변환, 원본 드릴 동작, 정적 러너, 논리적 다음 설비를 각각 확인합니다. 원본 소켓만으로 액체 유동이나 물리 인수를 주장하지 않습니다.</p><dl>{record.sources.map(source => <div key={source.path}><dt>{source.path}</dt><dd>{source.sha256}</dd></div>)}</dl></details>
    </>}
  </section>;
}
