import type { BFTransferState } from './bfTransferPlayback';
import { BF_TRANSFER_DURATION_S, sampleBFTransfer } from './bfTransferMotion';

export const bfTransferStatusLabels: Record<BFTransferState['status'], string> = { ready: '신규 장치 투입 준비', running: '신규 장치로 고로 투입 중', paused: '고로 투입 일시정지', gate_wait: 'BF 원본 게이트 닫힘 · 삽입 대기', finished: 'BF-A 실제 노내 착지 완료' };
const phaseLabels: Record<string, string> = {
  source_approach: 'CHARGE 슈트 집기 접근', source_lower_to_pick: '시료 양쪽으로 클램프 낮추기', force_close: '양쪽 클램프 체결', clear_work_plate: '돌출 접촉판 위로 들기', source_withdraw: '호퍼 밖으로 빼내기', source_gate_return: 'CHARGE 원본 게이트 닫기', outside_hopper_lift: '네 줄 로프 승강', travel_to_slew_bay: '중간 지점까지 직선 이송', hoist_settle: '매달린 장치 안정 대기', travel_to_bf_wait: 'BF 동쪽 장입 대기점으로 직선 이송', native_gate_open: 'BF 원본 게이트 개방', lower_below_raised_seal: '열린 씰 아래로 낮추기', side_insert: '고로 동쪽에서 측면 삽입', release: '클램프 해제·낙하 시작', inside_furnace_fall: '실제 노내로 낙하', empty_head_withdraw: '빈 장입 헤드 동쪽으로 회수', clear_seal_for_closing: '씰 위로 장치 회피', native_gate_close: 'BF 원본 게이트 닫기', return_to_slew_bay: '빈 장치 중간 지점까지 직선 귀환', return_settle: '빈 장치 안정 대기', return_to_source: '빈 장치 CHARGE로 직선 귀환', park_source_clear: '초기 장치 대기 위치 복귀',
};
export const bfTransferPhaseLabel = (phase: string) => phaseLabels[phase] ?? phase;
type Props = {
  readonly state: BFTransferState; readonly upstreamFinished: boolean; readonly ready: boolean; readonly upstreamDurationS: number;
  readonly onStart: () => void; readonly onPause: () => void; readonly onOpen: () => void;
  readonly view: string; readonly onView: (view: 'follow' | 'bf-apparatus') => void;
};
export function BFTransferControls({ state, upstreamFinished, ready, upstreamDurationS, onStart, onPause, onOpen, view, onView }: Props) {
  const active = state.status !== 'ready', pose = sampleBFTransfer(state.time_s, state.gate);
  return <section className="ore-handoff-inspection" aria-label="신규 장치로 BF-A 투입">
    <h3>신규 장치로 고로 투입 · 조건부 설계</h3>
    <p>CHARGE 슈트에 도착한 같은 20mm 원료를 신규 클램프로 집고 네 줄 로프로 들어 올려 직선 이송합니다. 원료의 방향을 유지하며 BF-A 동쪽에서 원본 게이트 아래로 넣고 실제 노내 바닥에 착지시킵니다. 원본 슈트·고로에 신규 장치를 추가하는 설계이며 산업용 설비 승인이 아닙니다.</p>
    <div className="ore-journey-toolbar" role="group" aria-label="고로 투입 설계 제어">
      <button data-bf-transfer-action="start" disabled={!upstreamFinished || !ready || active} onClick={onStart}>신규 장치로 고로 투입</button>
      <button data-bf-transfer-action="pause" disabled={state.status !== 'running' && state.status !== 'gate_wait'} onClick={onPause}>고로 투입 일시정지</button>
      <button data-bf-transfer-action="resume" disabled={state.status !== 'paused' || !ready} onClick={onStart}>고로 투입 이어서 재생</button>
      <button data-bf-transfer-gate="open" disabled={state.status !== 'gate_wait' || !state.wait_observed || !ready} onClick={onOpen}>BF 원본 게이트 열기</button>
      <button data-bf-transfer-view="apparatus" aria-pressed={view === 'bf-apparatus'} disabled={!active} onClick={() => onView('bf-apparatus')}>신규 장치 전체 보기</button>
      <button data-bf-transfer-view="follow" aria-pressed={active && view === 'follow'} disabled={!active} onClick={() => onView('follow')}>고로 투입 따라보기</button>
    </div>
    <output className="ore-journey-status" aria-label="고로 투입 설계 상태" data-bf-transfer-status={state.status} data-bf-transfer-time-s={state.time_s} data-bf-transfer-cumulative-s={upstreamDurationS + state.time_s} data-bf-transfer-phase={pose.phase} data-bf-transfer-position={JSON.stringify(pose.position_m)}>
      <strong>{bfTransferStatusLabels[state.status]}</strong>{active && <> · {bfTransferPhaseLabel(pose.phase)}<br />누적 설계 시각 {(upstreamDurationS + state.time_s).toFixed(2)}초 · 고로 투입 {state.time_s.toFixed(2)} / {BF_TRANSFER_DURATION_S.toFixed(2)}초</>}
    </output>
    {upstreamFinished && !ready && <p role="status">BF-A 원본·게이트 클립을 확인하는 중입니다. 후속 인계 검사에서 읽기 오류를 확인하고 다시 연결할 수 있습니다.</p>}
    {state.status === 'gate_wait' && <p role="status">닫힌 BF 게이트 앞에서 원료와 장치를 유지합니다. ‘BF 원본 게이트 열기’를 누르면 같은 시각·위치에서 원본 클립을 재생하고 측면 삽입합니다.</p>}
    <p>확인된 원본: CHARGE-A·BF-A GLB와 접촉 소켓. 신규 설계: 클램프, 이송 가대와 장입 핑거. 시료는 20 × 20 × 20 mm 한 개입니다. 집기 마찰·클램프 힘·질량·허용 하중·20t급 운전·처리량은 미확정이며 원래 공정 반입 상태는 PENDING입니다.</p>
    <p>BF 게이트는 원본 클립 0초 닫힘 → 1.5초 열림 → 3초 닫힘입니다. CHARGE 게이트는 집기·인출 동안 1.5초 열림을 유지하고 시료가 빠져나간 뒤 닫습니다. 신규 이송·안정 대기는 최대 5배, BF 게이트 개방 이후 동쪽 삽입·실시간 낙하·빈 장치 직선 귀환은 1배입니다. 두 단면은 같은 장면의 원본 형상을 카메라로 잘라 보여주며 파란 고리는 위치 표시입니다.</p>
  </section>;
}
