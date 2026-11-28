import { castStrandG08PrefixObservationMatches, CAST_STRAND_G08_MOUNT_BOUNDARY, readCastStrandG08MountSupport, castStrandG08MountMatches, canStartCastStrandG08, validCastStrandG08Fit } from './castStrandG08State';
import { memo } from 'react';
import type { CastStrandController } from './useCastStrand';
import { CAST_STRAND_DURATION_S } from './castStrandState';
import { CAST_STRAND_RECEIVER_GUIDE_PHASES, sampleCastStrandReceiverGuide } from './castStrandReceiverGuideState';
import { castStrandPresentation } from './castStrandPresentation';

export const CastStrandControls = memo(function CastStrandControls({ player }: { readonly player: CastStrandController }) {
  const { state, ready } = player, presentation = castStrandPresentation(state), frame = presentation.frame, done = state.status === 'finished';
  const canStart = ready && player.view !== 'source' && (player.focused || state.stage === 'ready') && state.status !== 'running' && state.status !== 'verifying' && !done;
  const extra = state.post_finish, canPostFinish = ready && player.focused && player.view !== 'source' && done && Boolean(state.first_withdrawal_receipt) && (extra.status === 'idle' || extra.status === 'paused');
  const guide = state.receiver_guide, canGuide = ready && player.focused && player.view !== 'source' && done && extra.status === 'finished' && extra.receipt_verified && guide.duration_s > 0 && (guide.status === 'idle' || guide.status === 'paused');
  const g08State = state.g08_receiver, g08 = player.g08Observation ?? state.g08_display ?? null, g08Active = g08State.status !== 'idle';
  const canG08 = ready && player.focused && player.view !== 'source' && canStartCastStrandG08(state, g08);
  const fraction = (value: number | null | undefined) => value == null || !Number.isFinite(value) ? '확인 대기' : `${(value * 100).toFixed(2)}%`;
  const reaction = g08?.reactions.native_horizontal_reaction_per_unit_weight;
  const phaseLabels: Readonly<Record<string, string>> = {
    'remote-out': '기존 가이드 전량 지지·별도 원본 롤 접근', 'remote-hold': '별도 원본 롤 실제 접촉 유지·기존 가이드 지지',
    'remote-return': '기존 가이드 지지로 G08 복귀', insert: '신규 수신 포켓 삽입', 'close-axial-stops': '축방향 스토퍼 접근',
    'transfer-load': '기존·신규 접촉의 가능한 준정적 평형 해', 'prove-full-receipt': '겹침 접촉 평형 유지·분리 전 검증',
    'sender-backoff': '기존 가이드 실제 이격', 'receiver-travel': '신규 받침 실제 지지 이송', 'final-hold': '말단 지지 유지·검증',
  };
  const phaseLabel = (g08?.phase_label && g08.phase_label !== g08.phase ? g08.phase_label : null) ?? (g08?.phase ? phaseLabels[g08.phase] : null) ?? '실제 단계 확인 대기';
  const sourceRoles = { 'structural-boss': '원본 구조 보스', 'bearing-housing': '원본 베어링 하우징', 'pressure-body': '원본 압하 본체', 'upper-frame': '원본 상부 프레임' } as const;
  const prefix = state.installation_profile === 'original-guide-only';
  const prefixSupported = Boolean(prefix && g08 && g08.elapsed_s <= g08State.elapsed_s && castStrandG08PrefixObservationMatches({ ...state, g08_receiver: { ...g08State, elapsed_s: g08.elapsed_s } }, g08));
  const mountVerified = castStrandG08MountMatches(state, g08), mount = mountVerified ? readCastStrandG08MountSupport(g08?.mount_support) : null;
  const displayStatus = g08State.status === 'held' && !prefixSupported || g08State.status === 'finished' && !mountVerified ? 'verification-invalid' : g08State.status;
  const clearance = g08?.guide_clearance, gap = clearance?.min_gap_m;
  const solo = mountVerified && g08?.load_semantics === 'receiver-only' && clearance?.verified && gap != null && Number.isFinite(gap) && gap > 0 && g08.native_load_path_clear;
  const familyRange = (value: readonly number[] | undefined) => Boolean(value && value.length === 2 && value.every(Number.isFinite) && value[0]! >= 0 && value[1]! <= 1 && value[0]! < value[1]!);
  const family = !solo && (g08?.load_semantics === 'feasible-family' || familyRange(g08?.load_family?.old_guide_fraction_range) || familyRange(g08?.load_family?.new_receiver_fraction_range));
  const guideOnly = (prefixSupported || mountVerified) && !family && g08?.load_semantics === 'guide-only' && g08.reactions.old_guide_weight_fraction === 1;
  const range = (value: readonly number[] | undefined) => !value || value.length !== 2 || !value.every(Number.isFinite) || value[0]! < 0 || value[1]! > 1 || value[0]! > value[1]!
    ? '확인 대기' : value[0] === value[1] ? '범위 미확정·단일 witness만 제공됨' : `${fraction(value[0])}–${fraction(value[1])}`;
  const loadDescription = solo ? '기존 가이드 실제 분리·다른 하중 경로 배제 확인 후 신규계 단독 전량 지지'
    : guideOnly ? '기존 가이드100% 지지 유지 · 원본 롤 반력 가능해는 적용 하중과 별도'
      : family ? '겹침 접촉의 비음수 준정적 평형 해 집합 · 표시된 해는 가능한 witness이며 유일한 측정·적용 분담률이 아닙니다.'
        : '실제 하중 모델 확인 대기 · 분리 전 신규계 단독 전량 지지를 주장하지 않습니다.';
  const g08Owner = solo || guideOnly ? g08?.current_owner ?? '실제 장면 확인 대기'
    : family ? '겹침 접촉·유일한 적용 분담 미정' : '실제 지지 소유권 확인 대기';
  return <section className="route-trace-controls" data-testid="cast-strand-controls" aria-label="같은 8mL 고화 시편의 첫 원본 롤 지지·국소 인출">
    <h3>같은 8mL · 주형 수신 판 → 첫 원본 지지 롤 접촉·국소 인출</h3>
    <p>신규 국소 설계: 같은 0.1 × 0.0008 × 0.1m 판을 그 자리에서 설명용으로 고화합니다. 원본 냉각 배관은 문맥이며 온도·잠열·수축·산업 정격은 검증하지 않습니다. 형상·체적을 보존한 진공 픽업과 원본 타워 연결 암·레일이 상승·회전·하강을 지지합니다.</p>
    <div role="group" aria-label="주형 시편 첫 지지 인출 제어">
      <button data-testid="cast-strand-start" disabled={!canStart} onClick={player.start}>{state.stage === 'ready' ? '같은 시편 고화·첫 지지 인출 요청' : '같은 시편 인출 이어서'}</button>
      <button data-testid="cast-strand-step" disabled={!canStart} onClick={player.step}>다음 고화·지지 단계까지</button>
      <button data-testid="cast-strand-post-finish-start" disabled={!canPostFinish} onClick={player.startPostFinish}>{extra.status === 'finished' ? '추가 국소 인출 완료' : extra.status === 'paused' ? '추가 국소 인출 이어서' : '같은 롤에서 3초 추가 국소 인출'}</button>
      <button data-testid="cast-strand-receiver-guide-start" disabled={!canGuide} onClick={player.startReceiverGuide}>{guide.status === 'finished' ? '국소 수신 가이드 완료' : guide.status === 'paused' ? '국소 수신 가이드 이어서' : '34초 완료 후 신규 국소 수신 가이드 요청'}</button>
      <button data-testid="cast-strand-view-guide" disabled={!ready} onClick={() => player.selectView('guide')}>신규 가이드·두 원본 롤 전체 보기</button>
      <button data-testid="cast-strand-view-guide-contact" disabled={!ready} onClick={() => player.selectView('guide-contact')}>실제 시편·받침·패드 근접 보기</button>
      <button data-testid="cast-strand-g08-receiver-start" disabled={!canG08} onClick={player.startG08Receiver}>{g08State.status === 'held' && prefixSupported ? '궤도 확인 후 기존 가이드 지지 유지' : g08State.status === 'finished' ? mountVerified ? 'G08 수신 지지 검증 완료' : 'G08 수신 지지 재검증 필요' : g08State.status === 'paused' ? 'G08 실제 수신 이어서' : prefix ? '59초 검증 후 원본 가이드 궤도 확인 요청' : '59초 검증 후 G08 실제 수신 요청'}</button>
      <button data-testid="cast-strand-view-g08-mounted" disabled={!ready || !validCastStrandG08Fit(g08?.camera_fit.mounted)} onClick={() => player.selectView('g08-mounted')}>{prefix ? '원본 가이드·실제 원본 롤 전체 보기' : 'G08 실제 장착부 전체 보기'}</button>
      <button data-testid="cast-strand-view-g08-close" disabled={!ready || !validCastStrandG08Fit(g08?.camera_fit.close)} onClick={() => player.selectView('g08-close')}>{prefix ? '원본 가이드의 같은 시편·원본 접촉 근접 보기' : 'G08 실제 시편·접촉 근접 보기'}</button>
      <button data-testid="cast-strand-pause" disabled={state.status !== 'running' && extra.status !== 'running' && extra.status !== 'verifying' && guide.status !== 'running' && guide.status !== 'verifying' && g08State.status !== 'running' && g08State.status !== 'verifying'} onClick={player.pause}>시편 인출 멈춤</button>
      <button data-testid="cast-strand-reset" disabled={!player.resetReady} onClick={player.reset}>같은 8mL 몰드 수신부터 다시 보기</button>
      <label>시편 인출 보기 <select data-testid="cast-strand-view" value={player.view} onChange={event => { const next = event.target.value; if (next === 'follow' || next === 'mold' || next === 'contact' || next === 'section' || next === 'slot' || next === 'source' || next === 'guide' || next === 'guide-contact' || next === 'g08-mounted' && validCastStrandG08Fit(g08?.camera_fit.mounted) || next === 'g08-close' && validCastStrandG08Fit(g08?.camera_fit.close)) player.selectView(next); }}><option value="g08-mounted" disabled={!validCastStrandG08Fit(g08?.camera_fit.mounted)}>{prefix ? '원본 가이드·원본 롤' : 'G08 실제 원본 장착부'}</option><option value="g08-close" disabled={!validCastStrandG08Fit(g08?.camera_fit.close)}>{prefix ? '원본 가이드·시편 접촉' : 'G08 실제 수신 접촉'}</option><option value="guide-contact">신규 받침·실제 시편 접촉 근접 보기</option><option value="guide">신규 국소 수신 가이드·전체 경로</option><option value="follow">원본 타워·실제 연결·전체 지지</option><option value="mold">같은 수신 판·픽업·신규 슬롯</option><option value="slot">슬롯 통과 종단면</option><option value="contact">원본 지지 롤·시편 접촉 단면 Z=10m</option><option value="section">수신 판·liner·슬롯 근접 보기</option><option value="source">원본 몰드 진동 비교 · 국소 인출 자동 멈춤</option></select></label>
    </div>
    <output data-testid="cast-strand-status" data-cast-strand-stage={state.stage} data-cast-strand-status={state.status} data-cast-strand-epoch={state.epoch} data-cast-strand-elapsed-s={state.elapsed_s}>{g08Active ? 'G08 수신 진행 · 첫 31초 완료 이력' : presentation.title} · {state.elapsed_s.toFixed(2)} / {CAST_STRAND_DURATION_S}초</output>
    <output data-testid="cast-strand-post-finish-status" data-cast-strand-post-finish-status={extra.status} data-cast-strand-post-finish-elapsed-s={extra.elapsed_s} data-cast-strand-post-finish={JSON.stringify(extra)}>{presentation.postFinish}</output>
    <output data-testid="cast-strand-receiver-guide-status" data-cast-strand-receiver-guide-status={guide.status} data-cast-strand-receiver-guide-elapsed-s={guide.elapsed_s} data-cast-strand-receiver-guide={JSON.stringify(guide)}>{g08Active ? '기존 가이드 25/25초·총59초 완료 이력 · 현재 하중 배분은 G08 실제 관측 참조' : `신규 국소 설계 가이드 · ${CAST_STRAND_RECEIVER_GUIDE_PHASES.find(phase => phase.id === guide.phase)?.label ?? '34초 실제 완료 대기'} · ${guide.elapsed_s.toFixed(2)} / ${guide.duration_s}초 · ${guide.status} · 신규 가이드 하중 배분 모형 ${(sampleCastStrandReceiverGuide(guide.elapsed_s).load_fraction * 100).toFixed(0)}% (실측 하중 아님)` }</output>
    <output data-testid="cast-strand-g08-receiver-status" data-cast-strand-g08-receiver-status={displayStatus} data-cast-strand-installation-profile={state.installation_profile ?? 'native-v5'} data-cast-strand-selected-capability={g08?.selected_capability ?? g08State.selected_capability ?? ''} data-cast-strand-g08-phase={g08?.phase ?? ''} data-cast-strand-g08-load-semantics={g08?.load_semantics ?? ''} data-cast-strand-g08-receiver-elapsed-s={g08State.elapsed_s} data-cast-strand-g08-receiver={JSON.stringify(g08State)}>
      {prefix ? '원본 가이드 전용 궤도 확인' : 'G08 실제 수신'} · 요청 {g08State.elapsed_s.toFixed(2)} / {g08State.duration_s ?? g08?.program.duration_s ?? '실제 사전검증 대기'}초 · 실제 적용 {g08 ? `${g08.elapsed_s.toFixed(2)}초 / 합계 ${(59 + g08.elapsed_s).toFixed(2)}초` : '미확인'} · {displayStatus === 'held' ? '궤도 확인 후 기존 가이드 지지 유지' : displayStatus} · {g08Active ? phaseLabel : '시작 대기'} · {g08Active ? `현재 지지 소유자 ${g08Owner}` : canG08 ? '같은 시편·59초 완료·실제 사전검증 확인, 별도 요청 가능' : '기존 가이드 25/25초·총59초 실제 완료와 접촉·지지·분리 사전검증 대기'}
    </output>
    <output data-testid="cast-strand-g08-receiver-reactions">
      별도 원본 롤 현재 접촉 {g08?.reactions.additional_native_roll_contact == null ? '확인 대기' : g08.reactions.additional_native_roll_contact ? '확인' : '없음'} · 원본 롤 상향 반력/W {fraction(g08?.reactions.native_upward_weight_fraction)} · 원본 롤 수평 반력 {reaction == null || !Number.isFinite(reaction) ? '확인 대기' : `${reaction.toFixed(6)} W`} · {loadDescription}
      {family && <> · 기존 가이드 가능한 분담 범위 {range(g08?.load_family?.old_guide_fraction_range)} · 신규계 가능한 분담 범위 {range(g08?.load_family?.new_receiver_fraction_range)} · 평형 witness: 기존 가이드 {fraction(g08?.reactions.old_guide_weight_fraction)} / 신규계 {fraction(g08?.reactions.new_receiver_weight_fraction)}</>}
      {' '}· W는 준정적 단위 중량 기준이며 원본 롤 수직·수평 반력도 모형 해입니다. 실측 하중·산업 정격이 아닙니다.
    </output>
    {prefix ? <p data-testid="cast-strand-guide-only-boundary">원본 가이드 전용 설치 · 신규 receiver/원본 프레임 수신 장치 미설치 · 기존 가이드 장착·구동의 선행 모델 범위 · 새로운 native 접지·전체 구조 강성·건물 정격 승인이 아닙니다.</p> : <>
    <output data-testid="cast-strand-g08-mount-status" data-cast-strand-g08-native-mount-qualified={mountVerified}>v5 원본 CAST 프레임 지지 {mountVerified ? '마지막 적용 자세 자격 확인' : '미확인'} · {CAST_STRAND_G08_MOUNT_BOUNDARY}</output>
    <p>프레임·구조 보스·베어링 하우징의 장착 지지는 같은 시편이 원본 ROLL 표면에 닿는 접촉·반력과 별도입니다. 자격 없는 교체판 지지를 v5로 표시하지 않습니다.</p>
    {mount && <details data-testid="cast-strand-g08-mount-forces"><summary>실제 source 앵커 → 프레임별 국소 모델 하중</summary>
      <p>source {mount.source_root_uuid} · 설치 {mount.installation_epoch} · 모형 해, 센서값 아님 · 모멘트는 각 행의 기준점 기준</p>
      <ul>{mount.anchors.map(row => <li key={`${row.source_mesh_uuid}:${row.fixture_mesh_uuid}:${row.recipient}`}>
        {sourceRoles[row.source_role]} · {row.source_semantic} ({row.source_mesh_uuid}{row.source_instance_index == null ? '' : ` · instance ${row.source_instance_index}`}) → {row.recipient === 'receiver-frame' ? '신규 수신 프레임' : '기존 가이드 프레임'} ({row.fixture_mesh_uuid}) · 힘(x,y,z) [{row.force_N.map(value => value.toFixed(4)).join(', ')}] N · 모멘트 [{row.moment_Nm.map(value => value.toFixed(5)).join(', ')}] Nm · 세계 기준점 [{row.reference_m.map(value => value.toFixed(5)).join(', ')}] m
      </li>)}</ul>
    </details>}
    </>}
    {prefix && <output data-testid="cast-strand-g08-prefix-receipt" data-cast-strand-g08-prefix-receipt={JSON.stringify(g08?.prefix_receipt ?? null)}>{g08State.status === 'held' && prefixSupported && g08State.prefix_receipt_verified ? '궤도 확인 후 기존 가이드 지지 유지 · 실제 네 접촉/복귀 dwell 기록 확인 · 전량 수신 영수증 없음' : '실제 네 접촉/복귀 dwell 및 지지 유지 기록 확인 대기 · 전량 인계 완료 아님'}</output>}
    <output data-testid="cast-strand-g08-receiver-clearance">기존 가이드 실제 분리 {clearance?.verified ? '확인' : '미확인'} · 최소 실제 간극 {gap == null || !Number.isFinite(gap) ? '확인 대기' : `${(gap * 1000).toFixed(3)}mm`} · 원본 롤 하중 경로 배제 {g08?.native_load_path_clear ? '확인' : '미확인'}</output>
    {player.g08PreparationError && <p role="status" data-testid="cast-strand-g08-preparation-error">G08 사전검증: {player.g08PreparationError} · 마지막 지지 자세를 유지합니다. 다시 보기는 기존 수신부터 초기화합니다.</p>}
    <p>G08의 시간표·접촉·하중 배분은 실제 기하 검증 결과를 표시합니다. 수평 반력은 수직 중량 분담과 별도입니다. 완료는 같은 시편·같은 epoch의 실제 수신 영수증으로 확인합니다.</p>
    <p>신규 수신 가이드는 별도 요청하는 local_design입니다. 실제 받침 접촉·중력 지지의 기하 검증과 하중 인계 유지 후 진공을 해제하고 패드를 분리합니다. 산업용 운전·정격·온도·실측 하중 승인을 뜻하지 않습니다. 첫 31초와 추가 인출 34초 영수증은 당시 자세의 이력으로 보존합니다.</p>
    <output data-testid="cast-strand-quantities" data-cast-strand-quantities={JSON.stringify(frame.volumes)}>{g08Active ? `같은 고화 시편 ${(frame.volumes.supported_strand * 1e6).toFixed(3)}mL · 현재 지지 배분은 G08 수신 상태 참조 · ${g08Owner}` : presentation.quantities}</output>
    <p data-testid="cast-strand-handoff" data-cast-strand-physical-handoff={prefix && g08Active ? g08State.status === 'held' && prefixSupported ? 'ORIGINAL_GUIDE_NATIVE_ROUNDTRIPS_HELD' : 'ORIGINAL_GUIDE_NATIVE_ROUNDTRIPS_IN_PROGRESS' : g08Active ? g08State.receipt_verified && mountVerified ? 'G08_RECEIVER_RECEIPT_VERIFIED' : 'G08_RECEIVER_IN_PROGRESS' : frame.handoff}>{g08Active ? `첫31초·추가34초·가이드59초 영수증은 이전 자세의 이력입니다. 현재 지지는 G08 실제 관측으로 확인합니다. 현재 소유자: ${g08Owner}.` : guide.status !== 'idle' ? guide.elapsed_s < 4 ? '기존 진공 픽업과 첫 원본 롤의 같은 시편 지지를 유지하며 신규 받침을 삽입하고 모형 하중을 점진적으로 인계합니다. 전량 수락 전이며 파지를 유지합니다.' : '같은 시편은 신규 국소 받침에 보유됩니다. 첫31초와 추가34초 자세는 완료 이력이며, 대상 원본 롤 첫 접촉 이후에도 신규 가이드가 하중을 보유합니다. 대상 롤 단독 하중 인계를 주장하지 않습니다.' : done ? extra.status === 'idle' ? '같은 고화 시편이 원본 지지 롤의 한쪽 면에 접촉한 채 약 7.6mm 국소 인출되었습니다.' : '첫 31초·약 7.6mm 인출 영수증은 이전 자세의 완료 기록입니다. 현재 추가 인출 시각·롤 각도·실제 기하 검증은 추가 국소 인출 상태에 표시합니다.' : '실제 수신·파지·열린 슬롯·원본 지지 롤 접촉과 접촉 중 비영 이동을 확인한 뒤 완료합니다.'} 반대편 원본 롤과의 두 면 nip이나 완제품 SLAB·전체 연주·검사·재고·출하 승인을 뜻하지 않습니다.</p>
    <p>국소 이송은 원본 몰드의 정지 자세를 사용합니다. 원본 solid slide frame은 이 모드에서만 실제 30 × 120mm 열린 슬롯을 가진 새 지지판으로 대체합니다. 기존 collector tray는 시편을 파지·상승·회전한 뒤 옆으로 240mm 이동합니다. 기본 인출에서는 선택 원본 롤만 -Z 0.04rad의 새 느린 구동을 받으며 원본 전체 withdrawal clip 재생과 구분합니다. 완료 후 별도로 요청하면 같은 롤·같은 국소 구동으로 3초 동안 -0.030rad를 추가해 총 -0.070rad까지 인출합니다.</p>
    {player.view === 'source' && <div role="group" aria-label="별도 원본 몰드 애니메이션 비교">
      <p>실제 원본 GLB 몰드 진동 60mm · 3초 clip의 별도 비교 사본입니다. 국소 시편·소유권·인출 시각은 멈춘 상태로 보존합니다. 복귀 후 ‘이어서’를 직접 요청합니다.</p>
      <button data-testid="cast-strand-source-play" disabled={!ready || player.sourcePlaying} onClick={player.sourcePlay}>원본 몰드 진동 재생</button>
      <button data-testid="cast-strand-source-pause" disabled={!player.sourcePlaying} onClick={player.sourcePause}>원본 비교 멈춤</button>
      <label>원본 clip 시각 <input data-testid="cast-strand-source-time" aria-label="원본 몰드 진동 clip 시각" type="range" min="0" max="3" step=".01" value={player.sourceTime_s} onChange={event => player.sourceSeek(Number(event.target.value))} />{player.sourceTime_s.toFixed(2)} / 3초</label>
    </div>}
    {!ready && !player.error && <p role="status">현재 몰드의 실제 전량 수신·같은 receiver·원본 지지 롤과 새 연결 기하를 확인하면 요청할 수 있습니다.</p>}
    {player.error && <p role="alert" data-testid="cast-strand-error">{player.error}</p>}
    <details><summary>같은 시편·국소 고화·현재 소유권 계보</summary><output data-testid="cast-strand-lineage" data-cast-strand-lineage={JSON.stringify({ receipt: player.receipt, epoch: state.epoch, source_sample_uuid: player.receipt?.source_sample_uuid ?? null, source_receiver_uuid: player.receipt?.source_receiver_uuid ?? null, current_owner: g08Active ? solo || guideOnly ? g08?.current_owner ?? null : null : presentation.owner, geometry_owner: g08Active ? g08?.current_owner ?? null : null, form: frame.form, solid_fraction: frame.solid_fraction, volumes_m3: frame.volumes, authority: 'local_design', live_execution: false })}>같은 표본 {player.receipt?.source_sample_uuid ?? '대기'} · 같은 receiver {player.receipt?.source_receiver_uuid ?? '대기'} · 한 물체의 액체·고체 체적 배분이며 새 물질 복제가 아닙니다.</output></details>
  </section>;
});
