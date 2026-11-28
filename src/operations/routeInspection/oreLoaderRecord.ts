import type { OreLoaderArtifact } from './oreLoaderSource';
import { parseOreLoaderPacket } from './oreLoaderPacket';
import { oreLoaderMotion } from './oreLoaderMotion';
import type { OreLoaderPart, OreLoaderRecord } from './oreLoaderVisual';
import { routePalette } from './routeScene';

export function oreLoaderRecord(artifact: OreLoaderArtifact): OreLoaderRecord {
  const packet = parseOreLoaderPacket(artifact), { motion, at, handoffTime } = oreLoaderMotion(packet);
  const parts: OreLoaderPart[] = packet.source.piles.map(part => ({ id: part.id, shape: 'indexed_mesh', role: 'stockpile', position_m: [0, 0, 0], size_m: [1, 1, 1], quaternion_xyzw: [0, 0, 0, 1], color: part.color, origin: 'registered_original', visibility: part.id === packet.source.selected_pile_id ? 'original' : 'always', vertices_m: part.vertices_m, triangles: part.triangles }));
  parts.push(...packet.source.prepared_meshes.map<OreLoaderPart>(part => ({ id: part.id, shape: 'indexed_mesh', role: 'prepared_stockpile', position_m: [0, 0, 0], size_m: [1, 1, 1], quaternion_xyzw: [0, 0, 0, 1], color: part.color, origin: 'project_prepared_source_material', visibility: 'design', vertices_m: part.vertices_m, triangles: part.triangles })));
  parts.push(...packet.source.fixed_boxes.map<OreLoaderPart>(part => ({ id: part.id, shape: 'box', role: `original_${part.role}`, position_m: part.position_m, size_m: part.size_m, quaternion_xyzw: [0, 0, 0, 1], color: part.role === 'apron' ? routePalette.ground : part.role === 'lane_marker' ? routePalette.surface : routePalette.structuralSteel, origin: 'registered_original', visibility: 'always' })));
  parts.push(...packet.geometry.map<OreLoaderPart>(part => ({ id: part.id, shape: 'box', role: part.role, position_m: part.position_m, size_m: part.size_m, quaternion_xyzw: [0, 0, 0, 1], color: part.role.includes('fork') || part.role.includes('trolley') ? routePalette.cranePaint : routePalette.structuralSteel, origin: 'project_design', visibility: 'design' })));
  const kg = (value: number) => `${value.toLocaleString('ko-KR')} kg · 원본 역할의 명목/계획 수치 · 실제 운용 미승인`;
  return {
    model: { sha256: artifact.sha256, parts, motion, at, pickup_m: motion.frames[0]?.sample_m ?? packet.source.pickup_material_m, handoff_m: packet.receiver.handoff_m, belt_end_m: packet.receiver.downstream_m, handoff_time_s: handoffTime },
    sourceContact: `집기점은 원본 더미2를 경계 안에서 준비한 신규 제안 재료 형상입니다. 원래 더미 자체의 평평한 면으로 표시하지 않습니다. 폭 ${(packet.source.preparation.ridge_half_width_m * 2000).toFixed(1)} mm 준비면과 표본의 초기 접촉 면적 ${(packet.proof.initial_material_contact_m2 * 1e6).toFixed(3)} mm²를 별도 검토했습니다. 분리된 포크가 접근해 지지를 확보한 뒤 같은 표본을 들어 올립니다. 재료 준비·현장 운용 승인은 대기 중입니다.`,
    sourceRegistration: `기존 장면의 실제 5개 12면 원료 더미, 5개 인접 프레임, 포장면 1개와 노면 표식 8개를 원본 기하로 복원했습니다. X/Z 등록 이동 [${packet.source.registration_translation_m.join(', ')}] m, 지면 Y 유지. 원본 보기에는 그대로인 5개 더미를, 설계 보기에는 더미2 대신 실제 제출된 준비 재료 2개와 다른 4개 더미를 표시합니다. 기존 소켓 위치와 실제 집기점은 다릅니다. 개방 야적장의 해당 두 계획 외곽만 대체합니다. 원본 기하 체적 ${packet.source.preparation.original_volume_m3.toPrecision(10)} m³ / 준비 후 ${packet.source.preparation.retained_volume_m3.toPrecision(10)} m³ / 제거 제안 ${packet.source.preparation.removed_volume_m3.toPrecision(10)} m³는 질량·고갈·실제 처리량이 아닙니다.`,
    occurrences: packet.occurrences, sources: packet.sources, externalSources: packet.external_sources,
    ratings: [
      { owner: '제품 원료 계획', role: '추적 대상 금속량 · 광석 총중량 아님', value: kg(packet.ratings.planned_tracked_metal_kg), reference: 'backend/app/data/operations_routes.json · initial_kg / source_description' },
      { owner: '원본 ORE-SOURCE', role: '야적장 명목 용량', value: kg(packet.ratings.original_stock_capacity_kg), reference: 'shared/factory-layout.json · equipment ORE-SOURCE / capacity_kg' },
      { owner: '현재 공장 일반 포트', role: '계획 소켓 선언', value: kg(packet.ratings.generic_port_capacity_kg), reference: 'shared/miniature-route-topology.json · ORE-SOURCE ports / nominal declaration' },
      { owner: '기존 컨베이어 자산', role: '원본 개별 소켓 · 유량 승인 아님', value: kg(packet.ratings.conveyor_socket_rating_kg), reference: '3528 원료 source_measurement.socket_declared_max_load_kg · historical original conveyor' },
      { owner: '신규 로더', role: '허용 하중·처리량·표본 질량', value: '미정 · 신규 정격·실제 원료 인계 승인 대기', reference: 'shared/miniature-ore-loader.json · wll_kg/throughput_kg_s/sample.mass_kg=null, source_custody=PENDING' },
    ],
    pending: ['원본 야적장 기하의 현장 등록·실제 원료와 보관 인계', '제안된 원료 준비면의 현장 작업·원료 특성·승인', '실제 집기·복귀 및 연속 공급 운용', '신규 기구·지지대·기초·승강 구동과 허용 하중 검증', '처리량·벌크 거동·운영 인터록·산업 운전 승인'],
  };
}
