import { CAST_STRAND_RECEIVER_GUIDE_PHASES } from './castStrandReceiverGuideState';
import { sampleCastStrand } from './castStrandState';
import type { CastStrandState } from './castStrandState';
import { castStrandG08MountIdentity, castStrandG08MountMatches, castStrandG08PrefixObservationMatches, castStrandG08ReadyObservation, readCastStrandG08MountSupport, readCastStrandG08PrefixReceipt } from './castStrandG08State';
import type { CastStrandG08MountSupport, CastStrandG08Observation } from './castStrandG08State';

// Shared UI projection contains actual acknowledged support and mount evidence; no caption-authored physical schema.
export type CastStrandCaptionObservation = CastStrandG08Observation;
export type CastStrandCaptionMountDisplay = CastStrandG08MountSupport;
export type CastStrandCaptionState = CastStrandState;
function mountPresentation(state: CastStrandCaptionState, actual: CastStrandCaptionObservation | null) {
  const mount = readCastStrandG08MountSupport(actual?.mount_support);
  const oldRows = mount?.anchors.filter(row => row.recipient === 'old-guide-frame') ?? [];
  const newRows = mount?.anchors.filter(row => row.recipient === 'receiver-frame') ?? [];
  const qualified = Boolean(actual && mount && castStrandG08MountMatches(state, { ...actual, mount_support: mount })
    && oldRows.length > 0 && newRows.length > 0);
  if (!mount) return { qualified: false, description: '최신 원본 양의 배면 지지·장착 관측 누락 또는 검증 실패 · 활성 분기 잠정 · 건물 기초·산업 정격 대기' };
  const trusted = Boolean(actual && state.g08_receiver.mount_identity === castStrandG08MountIdentity(mount)
    && mount.program_revision === actual.program.revision && mount.program_digest_sha256 === actual.program.digest_sha256
    && mount.physical_sha256 === actual.program.physical_sha256 && mount.source_preserved && mount.mount_preserved
    && mount.geometry_verified && mount.source_native_verified);
  const status = (flag: boolean) => flag === true ? '확인' : '미확정';
  const names = (rows: CastStrandG08MountSupport['anchors']) => [...new Set(rows.map(row => row.source_semantic))].join(', ') || '접점 미제공';
  const bodyNames = (role: CastStrandG08MountSupport['anchors'][number]['source_role']) => names(mount.anchors.filter(row => row.source_role === role));
  // Roles are authored from authenticated source bodies; names never classify housings as specimen/roll contact.
  const sourceBodies = trusted ? `원본 압력체 ${bodyNames('pressure-body')} · 상부 프레임 경계 ${bodyNames('upper-frame')} · 원본 베어링 하우징 ${bodyNames('bearing-housing')} · 원본 구조 보스 ${bodyNames('structural-boss')}` : '실제 원본 압력체·상부 프레임 경계 확인 대기';
  const qualification = `원본 양의 배면 지지 ${status(trusted && mount.positive_backing_verified)} · 기존 가이드 양의 지지 경로 ${status(trusted && mount.old_guide_path_verified && oldRows.length > 0 && oldRows.every(row => row.verified))}${trusted ? ` (${names(oldRows)})` : ''} · 신규 carrier 양의 지지 경로 ${status(trusted && mount.new_carrier_path_verified && newRows.length > 0 && newRows.every(row => row.verified))}${trusted ? ` (${names(newRows)})` : ''} · 국소 중력 ${status(trusted && mount.gravity_verified)} / wrench ${status(trusted && mount.wrench_verified)} / 강체 모델 ${status(trusted && mount.rigid_model_verified)}`;
  return { qualified, description: `${sourceBodies} · ${qualification} · ${qualified ? '실제 원본 프레임 접점 기반 국소 미니어처 인수 · 선언된 모델 조건 범위' : '최신 장착 검증 실패 · 활성 분기 잠정'} · 건물 기초·산업 정격 대기` };
}
const fraction = (value: number | null | undefined) => value != null && Number.isFinite(value) && value >= 0 && value <= 1 ? `${(value * 100).toFixed(2)}%` : '미확정';
const validRange = (value: readonly number[] | null | undefined): value is readonly [number, number] => Boolean(value && value.length === 2 && value.every(Number.isFinite) && value[0]! >= 0 && value[1]! <= 1 && value[0]! <= value[1]!);
const variableRange = (value: readonly number[] | null | undefined) => validRange(value) && value[0] < value[1];
const rangeLabel = (value: readonly number[] | null | undefined) => validRange(value) && value[0] < value[1] ? `${fraction(value[0])}–${fraction(value[1])}` : '범위 미확정';

function observedG08(state: CastStrandCaptionState): CastStrandCaptionObservation | null {
  const actual = state.g08_display, next = state.g08_receiver;
  if (!actual || actual.physical_support_verified !== true || !next.program || next.duration_s !== next.program.duration_s || !Number.isFinite(next.elapsed_s)
    || !Number.isFinite(actual.elapsed_s) || actual.elapsed_s < 0 || actual.elapsed_s > next.elapsed_s || actual.elapsed_s > actual.program.duration_s) return null;
  // A queued next pose is not yet physical. Validate the last acknowledged pose against the same identity/program.
  const applied = { ...state, g08_receiver: { ...next, elapsed_s: actual.elapsed_s } };
  return castStrandG08ReadyObservation(applied, actual) ? actual : null;
}
function originalGuidePresentation(state: CastStrandCaptionState, actual: CastStrandCaptionObservation | null) {
  const paused = state.g08_receiver.status === 'paused' ? '일시정지 · ' : '';
  const applied = actual ? { ...state, g08_receiver: { ...state.g08_receiver, elapsed_s: actual.elapsed_s } } : null;
  if (!actual || !applied || !castStrandG08PrefixObservationMatches(applied, actual) || actual.load_semantics !== 'guide-only')
    return { title: `${paused}원본 가이드 전용 · 실제 지지 관측 확인 대기`, description: '원본 가이드 전용 구성의 실제 지지·기하·동일 시편 확인 대기 · 선행 0..59 영수증은 이력이며 현재 왕복 검증을 대신하지 않습니다.', owner: null };
  const receipt = readCastStrandG08PrefixReceipt(actual.prefix_receipt), keys = ['native-y', 'g08-return-1', 'native-xy', 'g08-return-2'] as const;
  const held = receipt && receipt.binding_key === actual.binding_key && receipt.epoch === actual.epoch
    && receipt.source_sample_uuid === actual.source_sample_uuid && receipt.source_receiver_uuid === actual.source_receiver_uuid && receipt.source_geometry_uuid === actual.source_geometry_uuid
    && receipt.program_revision === actual.program.revision && receipt.program_sha256 === actual.program.digest_sha256
    && receipt.elapsed_s === actual.elapsed_s && receipt.elapsed_s === actual.program.duration_s && receipt.total_elapsed_s === 59 + actual.elapsed_s
    && keys.every(key => receipt.dwell_receipts[key]!.held_s >= 2 - 1e-7);
  const phase = held ? '두 원본 롤 왕복·복귀 dwell 확인' : actual.elapsed_s === actual.program.duration_s ? '종단 dwell 영수증 확인 대기' : '원본 롤 왕복·복귀 관측';
  const dwells = held ? ` · 실제 접촉·복귀 영수증 ${keys.map(key => { const row = receipt.dwell_receipts[key]!; return `${row.roll_name} ${row.held_s.toFixed(2)}초`; }).join(' → ')}` : '';
  return { title: `${paused}원본 가이드 전용 · ${phase} · 적용 ${actual.elapsed_s.toFixed(2)}/${actual.program.duration_s.toFixed(2)}초 · 합계 ${(59 + actual.elapsed_s).toFixed(2)}초 · 기존 가이드 지지 유지`,
    description: `같은 실제 시편·기존 원본 가이드 지지 유지 · 신규 장치 미설치${dwells} · 원본 롤 수직 중량 반력 ${fraction(actual.reactions.native_upward_weight_fraction)} · 국소 강체·중력/관성 지지 모델이며 센서 측정값 아님 · 신규 수신계 인수 영수증 없음 · 원본 롤 단독 하중 인수·6축 구속·건물 기초·산업 정격 승인을 뜻하지 않습니다.`, owner: 'local_receiver_guide' };
}
function g08Presentation(state: CastStrandCaptionState) {
  const next = state.g08_receiver, actual = observedG08(state);
  if (state.installation_profile === 'original-guide-only') return originalGuidePresentation(state, actual);
  const mount = mountPresentation(state, actual);
  const paused = next.status === 'paused' ? '일시정지 · ' : '';
  if (!actual) return { title: `${paused}G08 · 실제 지지 관측 확인 대기`, description: `같은 시편의 현재 지지·하중·적용 시각 확인 대기 · 0..59 영수증은 선행 이력 · ${mount.description} · 활성 분기 잠정`, owner: null };
  const gap = actual.guide_clearance?.min_gap_m;
  const oldSeparated = actual.guide_clearance?.verified === true && gap != null && Number.isFinite(gap) && gap > 0;
  const solo = actual.load_semantics === 'receiver-only' && actual.current_owner === 'g08_receiver' && oldSeparated && actual.native_load_path_clear === true;
  const family = !solo && !oldSeparated && (actual.load_semantics === 'feasible-family' || variableRange(actual.load_family?.old_guide_fraction_range) || variableRange(actual.load_family?.new_receiver_fraction_range));
  const nativeFamily = !solo && oldSeparated && actual.native_load_path_clear === false
    && actual.current_owner === 'g08_receiver_with_native_contact' && actual.load_semantics === 'feasible-family';
  const guideOnly = !solo && !family && !oldSeparated && actual.load_semantics === 'guide-only' && actual.current_owner === 'local_receiver_guide'
    && actual.reactions.old_guide_weight_fraction === 1 && actual.reactions.new_receiver_weight_fraction === 0;
  const owner = !mount.qualified ? null : solo ? 'g08_receiver' : nativeFamily ? 'g08_receiver_with_native_contact' : family ? 'old_guide_and_g08_receiver' : guideOnly ? 'local_receiver_guide' : null;
  const loads = solo ? '기존 가이드 실제 분리·다른 하중 경로 배제 확인 · 신규 수신계 단독 전량 지지'
    : nativeFamily ? '기존 가이드 실제 분리 · 신규 수신계·원본 롤 접촉의 비음수 준정적 평형 해 집합 · 신규계 단독 지지 미확정'
    : family ? `기존·신규 접촉의 비음수 준정적 평형 해 집합 · 기존 ${rangeLabel(actual.load_family?.old_guide_fraction_range)} · 신규 ${rangeLabel(actual.load_family?.new_receiver_fraction_range)} · α=${actual.load_family?.witness_parameter != null && Number.isFinite(actual.load_family.witness_parameter) && actual.load_family.witness_parameter >= 0 && actual.load_family.witness_parameter <= 1 ? actual.load_family.witness_parameter.toFixed(3) : '미확정'}는 가능한 witness 매개변수`
      : guideOnly ? '기존 가이드 제어 전량 지지 유지 · 원본 롤의 가능 반력은 별도' : '현재 하중·지지 소유자 미확정';
  const native = actual.native_support, upward = actual.reactions.native_upward_weight_fraction, lateral = actual.reactions.native_horizontal_reaction_per_unit_weight;
  const positivePartial = native?.feasible && validRange(native.upward_fraction_range) && native.upward_witness_fraction != null
    && Number.isFinite(native.upward_witness_fraction) && native.upward_witness_fraction > 0 && native.upward_witness_fraction < 1
    && native.upward_witness_fraction >= native.upward_fraction_range[0] && native.upward_witness_fraction <= native.upward_fraction_range[1];
  const nativeContact = actual.reactions.additional_native_roll_contact === true ? '별도 원본 롤 접촉 있음' : actual.reactions.additional_native_roll_contact === false ? '별도 원본 롤 접촉 없음' : '별도 원본 롤 접촉 미확정';
  const sequential = actual.reactions.additional_native_roll_contact === true && native?.contact_roll_names.includes('arc_roll_1_1')
    && native.simultaneous_distinct_native_contacts === false && upward === 0;
  const nativeDescription = `${nativeContact}${native?.contact_roll_names.length ? ` (${native.contact_roll_names.join(', ')})` : ''}${sequential ? ' · arc_roll_1_1 순차 무부하 접촉(수직 중량 기준)' : ''} · 서로 다른 원본 롤 동시 접촉 ${native?.simultaneous_distinct_native_contacts === true ? '있음' : native?.simultaneous_distinct_native_contacts === false ? '없음' : '미확정'} · 원본 롤 수직 중량 반력 ${fraction(upward)} · 수평·측방 반력 ${lateral != null && Number.isFinite(lateral) ? `${lateral.toFixed(4)} W/W` : '미확정'}${positivePartial ? ` · 원본 롤 양의 부분 지지 가능해 ${fraction(native.upward_witness_fraction)} (허용 범위 ${rangeLabel(native.upward_fraction_range)})` : ''}`;
  const receipt = actual.receipt;
  const finalVerified = mount.qualified && solo && actual.receipt_verified && receipt && receipt.binding_key === actual.binding_key && receipt.epoch === actual.epoch
    && receipt.source_sample_uuid === actual.source_sample_uuid && receipt.source_receiver_uuid === actual.source_receiver_uuid && receipt.source_geometry_uuid === actual.source_geometry_uuid
    && receipt.program_revision === actual.program.revision && receipt.elapsed_s === actual.elapsed_s && receipt.elapsed_s === actual.program.duration_s && receipt.total_elapsed_s === 59 + actual.elapsed_s;
  // Program labels may describe a commanded load handoff before actual separation: keep the proven support wording authoritative.
  const phaseLabels: Readonly<Record<string, string>> = {
    'native-approach': '기존 가이드로 원본 롤 접근', 'native-contact-hold': '원본 롤 접촉 관측', 'native-return': '기존 가이드로 복귀',
    'return-support-hold': '복귀 접촉 관측', 'receiver-clear-lift': '신규 받침 상승', 'receiver-x-prepare': '신규 받침 수평 준비',
    'receiver-clear-lower': '신규 받침 하강', insert: '신규 포켓 삽입', 'close-axial-stops': '축 스토퍼 접근',
    'transfer-load': '겹침 접촉 평형 관측', 'prove-full-receipt': '겹침 접촉·분리 조건 확인',
    'sender-backoff': '기존 가이드 이격 관측', 'receiver-travel': '신규 받침 이송 관측', 'final-hold': '말단 접촉·지지 관측',
  };
  const phase = actual.phase_label && actual.phase_label !== actual.phase && !/(전량|단독|완료|승인|100\s*%|world|accepted|complete|full)/i.test(actual.phase_label)
    ? actual.phase_label : phaseLabels[actual.phase ?? ''] ?? '현재 접촉·지지 관측';
  return { title: `${paused}G08 · ${phase} · 적용 ${actual.elapsed_s.toFixed(2)}/${actual.program.duration_s.toFixed(2)}초 · 합계 ${(59 + actual.elapsed_s).toFixed(2)}초 · ${finalVerified ? '국소 말단 지지 검증 · 원본 프레임 경계' : mount.qualified ? '원본 프레임 경계의 국소 관측 지지 상태' : '활성 분기 잠정'}`,
    description: `${mount.qualified ? loads : '마지막 확인 자세의 지지 이력 유지 · 현재 활성 지지 인수 잠정'} · ${mount.description} · ${nativeDescription} · 하중은 준정적 모델 가능해이며 측정·유일한 적용 분담률 아님`, owner };
}

const labels = { 'waiting-receipt': '현재 몰드 실제 8mL 수신 대기', ready: '같은 8mL 판의 국소 고화·지지 인출 대기', solidify: '같은 판 제자리 · 설명용 국소 고화', grip: '신규 진공 픽업 접촉 · 원본 타워 연결 지지', lift: '같은 강체 판 상승 · collector 벽 위로', tip: '형상 보존 · 원본 실제 롤 면에 맞춰 기울임', 'open-slot': 'collector tray 옆으로 인출 · 신규 실제 슬롯 개방', lower: '연결된 carrier로 실제 슬롯 하강', contact: '원본 지지 롤의 실제 한쪽 면 접촉', withdraw: '같은 원본 면 접촉 유지 · 신규 국소 -Z 인출', settle: '같은 8mL·지지·실제 접촉 인출 검증', supported: '같은 8mL 고화 시편의 첫 원본 지지 롤 접촉·국소 인출 완료' } as const;
export function castStrandPresentation(state: CastStrandCaptionState) {
  const frame = sampleCastStrand(state), ml = (volume: number) => (volume * 1e6).toFixed(3), q = frame.volumes, guide = state.receiver_guide, guideActive = guide.status !== 'idle', guideLoaded = guideActive && guide.elapsed_s >= 4;
  if (state.g08_receiver?.status !== undefined && state.g08_receiver.status !== 'idle') {
    const current = g08Presentation(state);
    return { frame, title: current.title,
      postFinish: '첫31초·추가34초·기존 가이드59초 영수증은 선행 이력 · 현재 G08 지지는 마지막 실제 관측으로 확인합니다.',
      quantities: `몰드 액체 ${ml(q.mold_liquid)}mL · 고화 중 ${ml(q.solidifying)}mL · carrier 고체 ${ml(q.carried_solid)}mL · 같은 지지 시편 ${ml(q.supported_strand)}mL · 합계 ${ml(Object.values(q).reduce((sum, v) => sum + v, 0))}mL · ${current.description}`,
      owner: current.owner };
  }
  return { frame, title: guideActive ? `신규 국소 수신 가이드 · ${CAST_STRAND_RECEIVER_GUIDE_PHASES.find(phase => phase.id === guide.phase)?.label ?? guide.phase} · ${guide.status}` : `${state.status === 'paused' ? '일시정지 · ' : ''}${labels[state.stage]}${state.status === 'verifying' ? ' · 실제 기하 검증 중' : ''}`,
    postFinish: guideActive ? '첫31초·추가34초 영수증은 당시 완료 자세의 이력입니다. 현재 지지는 신규 수신 가이드 상태에서 확인합니다.' : state.post_finish.status === 'idle' ? '첫 31초·7.6mm 인출 완료 후 별도 요청 가능 · 추가 국소 인출 대기'
      : `첫 인출 31초·7.6mm 완료 기록 보존 · 추가 ${state.post_finish.elapsed_s.toFixed(2)} / 3초 · 추가 명목 이동 ${(Math.abs(state.post_finish.additional_angle_rad) * 190).toFixed(2)} / 5.70mm · 합계 ${state.post_finish.total_elapsed_s.toFixed(2)}초 · 총 롤 ${frame.roll_angle_rad.toFixed(3)}rad · ${state.post_finish.status === 'finished' ? '현재 추가 자세 실제 기하 검증 완료' : state.post_finish.status === 'paused' ? '일시정지' : state.post_finish.status === 'verifying' ? '현재 추가 자세 실제 기하 검증 중' : '추가 국소 인출 중'} · 기하 모델 범위이며 제조 공차·산업 여유가 아닙니다.`,
    quantities: `몰드 액체 ${ml(q.mold_liquid)}mL · 고화 중 ${ml(q.solidifying)}mL · carrier 고체 ${ml(q.carried_solid)}mL · ${guideLoaded ? '신규 국소 가이드 지지' : '원본 롤 지지'} ${ml(q.supported_strand)}mL · 합계 ${ml(Object.values(q).reduce((sum, v) => sum + v, 0))}mL`,
    owner: guideLoaded ? 'local_receiver_guide' : frame.owned ? frame.contact_expected ? 'native_supported_strand_sample' : frame.carrier_engaged ? 'cast_strand_carrier' : 'cast_strand_mold_sample' : state.bindingKey ? 'original_mold_local_sample' : null };
}
