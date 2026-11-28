import type { RouteTopology } from './routeTopology';
import { loadPostBFSourceTexts, parsePostBFSources, postBFFail, POST_BF_SOURCES } from './postBFRecordSources';
import type { PostBFSourceTexts } from './postBFRecordSources';
import type { PostBFAsset, PostBFRecord } from './postBFRecordTypes';
import { readPostBFReplay } from './postBFRecordReplay';
export type { PostBFSourceTexts } from './postBFRecordSources';
export type { PostBFAsset, PostBFCustodyPhase, PostBFRecord } from './postBFRecordTypes';

const pendingChecks = ['source_hardware_contact', 'rated_load', 'clearance', 'dynamic_reservation'] as const;
const sameUniqueReferences = (actual: readonly unknown[], expected: readonly string[]): boolean => actual.length === expected.length && new Set(actual).size === actual.length && actual.every(value => typeof value === 'string' && expected.includes(value));

export async function readPostBFRecord(topology: RouteTopology, productId: string, texts: PostBFSourceTexts): Promise<PostBFRecord | null> {
  const source = await parsePostBFSources(texts);
  const selected = source.stock.routes.filter(row => row.product === productId), matching = topology.routes.filter(row => row.product_id === productId);
  const stock = selected[0], route = matching[0];
  if (selected.length !== 1 || matching.length !== 1 || !stock || !route || route.id !== stock.route_id || route.source_route_id !== stock.route_id) return postBFFail('선택 제품·원본 경로');
  const conversions = stock.steps.filter(row => row.equipment_id === 'BF-A');
  if (conversions.length === 0) {
    if (route.stages.some(row => row.equipment_id === 'BF-A' || row.source_step_id === 'cs-bf')) return postBFFail('비적용 경로에 추가된 BF');
    return null;
  }
  const conversion = conversions[0], receiver = stock.steps.find(row => row.source_step_id === 'cs-bof');
  if (conversions.length !== 1 || !conversion || !receiver || conversion.source_step_id !== 'cs-bf' || conversion.role !== 'manufacturing' || conversion.input_form !== 'ORE' || conversion.output_form !== 'HOT_METAL' || receiver.equipment_id !== 'BOF-A' || receiver.role !== 'manufacturing' || receiver.input_form !== 'HOT_METAL' || receiver.ordinal !== conversion.ordinal + 1) return postBFFail('원본 공정 변환');
  const recipe = source.operations.recipes.find(row => row.product_id === productId);
  const upstream = recipe?.blocks.flatMap(id => source.operations.upstream.filter(row => row.id === id)).flatMap(row => row.steps).filter(row => row.id === conversion.source_step_id);
  if (upstream?.length !== 1 || upstream[0]?.equipment_kind !== 'blast_furnace' || upstream[0]?.input_form !== conversion.input_form || upstream[0]?.output_form !== conversion.output_form || upstream[0]?.duration_ms !== conversion.duration_ms) return postBFFail('ERP 공정 원본');
  for (const step of [conversion, receiver]) {
    const stages = route.stages.filter(row => row.id === step.key), stage = stages[0];
    if (stages.length !== 1 || !stage || stage.equipment_id !== step.equipment_id || stage.role !== step.role || stage.source_step_id !== step.source_step_id || stage.input_form !== step.input_form || stage.output_form !== step.output_form || stage.ordinal !== step.ordinal || !sameUniqueReferences(stage.source_ids, [`step:${productId}:${step.source_step_id}`, step.source_step_id])) return postBFFail('제품 공정 바인딩');
  }
  const branch = route.branches.find(row => row.id === `${productId}:process`);
  const transitions = route.transitions.filter(row => row.from_stage_id === conversion.key && row.to_stage_id === receiver.key), leg = transitions[0];
  if (!branch || branch.kind !== 'process' || !branch.stage_ids.includes(conversion.key) || !branch.stage_ids.includes(receiver.key) || transitions.length !== 1 || !leg || !branch.transition_ids.includes(leg.id) || leg.branch_id !== branch.id || leg.id !== `${productId}:process:transition:002` || leg.kind !== 'movement' || leg.cargo !== 'material' || leg.material_form !== 'HOT_METAL' || leg.mode !== 'hot_metal' || leg.profile_id !== 'torpedo' || !leg.source_ids.includes(`connection:${productId}:003`) || !leg.source_ids.includes('PATH-BF-A--BOF-A')) return postBFFail('제품·분기·HOT_METAL 연결');
  if (leg.status !== 'gap' || leg.legs.length !== 0 || leg.edge_ids.length !== 0 || leg.node_ids.length !== 0 || leg.length_m !== 0 || leg.from_port_id !== null || leg.to_port_id !== null || leg.transport_from_port_id !== null || leg.transport_to_port_id !== null || leg.gaps.length !== 3 || leg.gaps.some(row => row.code !== 'missing_port')) return postBFFail('물리 경로 미승인 경계');
  if (!sameUniqueReferences(branch.source_ids, [stock.route_id]) || !sameUniqueReferences(leg.source_ids, [`connection:${productId}:003`, 'PATH-BF-A--BOF-A', `scope:product:${productId}`, 'scope:internal:move'])) return postBFFail('선택 경로 출처 집합');
  const gapReferences = [conversion.key + '->' + receiver.key, conversion.key, receiver.key].map(reference => JSON.stringify(['missing_port', reference]));
  if (!sameUniqueReferences(leg.gaps.map(row => JSON.stringify([row.code, row.reference])), gapReferences)) return postBFFail('미승인 gap 출처 집합');
  if (!sameUniqueReferences(leg.pending_checks, pendingChecks)) return postBFFail('미승인 검사 집합');

  const asset = (ownerId: 'BF-A' | 'BOF-A', assetId: string, expectedX: number): PostBFAsset => {
    const owners = topology.owners.filter(row => row.id === ownerId), owner = owners[0];
    const native = source.manifest.assets.find(row => row.id === assetId), lod = native?.lods.find(row => row.level === 0);
    const authored = source.recipe.models.find(row => row.key === ownerId), mechanical = source.mechanics.models.find(row => row.variant === native?.variant);
    if (owners.length !== 1 || !owner || owner.position_m.some((value, axis) => value !== [expectedX, 0, 10][axis]) || owner.yaw_rad !== 0 || !native || !lod || !authored || authored.variant !== native.variant || !mechanical || authored.motion_recipe !== `motion:source:${ownerId === 'BF-A' ? 'cs-bf' : 'cs-bof'}`) return postBFFail(`${ownerId} 원본·배치`);
    const contacts = native.sockets.filter(row => ['entry', 'work', 'exit'].includes(row.id)).map(row => {
      const original = mechanical.contacts.find(contact => contact.id === row.id);
      if (!original || JSON.stringify(original) !== JSON.stringify(row) || !native.nodes.some(node => node.id === row.node_id)) return postBFFail(`${ownerId} 원본 소켓`);
      return { id: row.id, node_id: row.node_id, forms: row.forms, offset_m: row.transform.position_m, rotation_xyzw: row.transform.rotation_xyzw };
    });
    if (contacts.length !== 3) return postBFFail(`${ownerId} 소켓 누락`);
    return { owner_id: ownerId, asset_id: native.id, path: lod.artifact.path, sha256: lod.artifact.sha256, position_m: owner.position_m, yaw_rad: owner.yaw_rad, scale: [1, 1, 1], contacts };
  };
  const bf = asset('BF-A', 'steelflow:blast_furnace:BF-A', 115), bof = asset('BOF-A', 'steelflow:bof:BOF-A', 178);
  const nativeBF = source.manifest.assets.find(row => row.id === bf.asset_id), tap = nativeBF?.moving_parts.find(row => row.id === 'tap_control');
  if (!tap || tap.node_id !== 'tap_control' || tap.range.min !== 0 || tap.range.max !== 1.1 || tap.range.unit !== 'rad' || tap.binding.clip_id !== 'BF-A.tap_control' || tap.binding.clock !== 'server_sim' || tap.binding.phase !== 'work') return postBFFail('원본 출선 제어');
  const declaredRoute = source.layout.routes.find(row => row.product_id === productId), path = source.layout.paths.find(row => row.id === 'PATH-BF-A--BOF-A');
  const vehicle = source.layout.vehicles.find(row => row.id === path?.vehicle_id), pickup = source.layout.cranes.find(row => row.id === path?.pickup_crane_id), drop = source.layout.cranes.find(row => row.id === path?.drop_crane_id);
  if (!declaredRoute?.path_ids.includes('PATH-BF-A--BOF-A') || !path || path.mode !== 'hot_metal_car' || path.network !== 'rail' || !vehicle || vehicle.mode !== path.mode || vehicle.network !== path.network || !pickup || !drop) return postBFFail('원본 운반·중간 인계');
  const schematicLength = path.points.slice(1).reduce((sum, point, index) => {
    const previous = path.points[index];
    return previous ? sum + Math.hypot(...point.map((value, axis) => value - (previous[axis] ?? 0))) : postBFFail('원본 경로 지점');
  }, 0);
  const travelDuration = Math.max(3000, Math.ceil(schematicLength * 10 / 8) * 100);
  return {
    product_id: productId, route_id: route.id, branch_id: branch.id, bf, bof, replay: readPostBFReplay(texts.replay, productId, Object.values(POST_BF_SOURCES)),
    conversion: { equipment_id: 'BF-A', input_form: 'ORE', output_form: 'HOT_METAL', source_step_id: conversion.source_step_id, erp_duration_ms: conversion.duration_ms, erp_duration_s: conversion.duration_ms / 1000, simulation_duration_ticks: null, sample_mass_kg: null, sample_geometry_conversion_proven: false },
    discharge: { clip_name: tap.binding.clip_id, node_id: 'tap_control', range_rad: [0, 1.1], clock: 'server_sim', phase: 'work', source_owns_material: false },
    handoff: { transition_id: leg.id, source_ids: leg.source_ids, from_equipment_id: 'BF-A', to_equipment_id: 'BOF-A', material_form: 'HOT_METAL', mode: 'hot_metal', profile_id: 'torpedo', logical_admission: 'source_declared', physical_admission: 'PENDING', path_admitted: false, source_path_id: path.id, source_mode: 'hot_metal_car', source_network: 'rail', vehicle_id: vehicle.id, pickup_crane_id: pickup.id, drop_crane_id: drop.id, missing_port_gaps: leg.gaps, pending_checks: pendingChecks, physical_travel_m: 0 },
    custody: { authority: 'source_demonstration', live_execution: false, material_version_id: null, transfer_id: null, capacity_kg: Math.min(vehicle.capacity_kg, pickup.capacity_kg, drop.capacity_kg), travel_duration_ms: travelDuration, schematic_path_length: schematicLength, physical_path_admitted: false, phases: [
      { status: 'WAITING', location_id: path.from_location_id, custodian_id: 'BF-A', duration_ms: null, event_type: null },
      { status: 'LOADING', location_id: pickup.location_id, custodian_id: pickup.id, duration_ms: 1000, event_type: 'TRANSFER_LOADING' },
      { status: 'IN_TRANSIT', location_id: vehicle.location_id, custodian_id: vehicle.id, duration_ms: travelDuration, event_type: 'TRANSFER_DEPARTED' },
      { status: 'UNLOADING', location_id: drop.location_id, custodian_id: drop.id, duration_ms: 1000, event_type: 'TRANSFER_UNLOADING' },
      { status: 'ARRIVED', location_id: path.to_location_id, custodian_id: 'BOF-A', duration_ms: null, event_type: 'TRANSFER_ARRIVED' },
    ] },
    sources: [...Object.values(POST_BF_SOURCES), { path: bf.path, sha256: bf.sha256 }, { path: bof.path, sha256: bof.sha256 }],
  };
}

export async function loadPostBFRecord(topology: RouteTopology, productId: string): Promise<PostBFRecord | null> {
  return readPostBFRecord(topology, productId, await loadPostBFSourceTexts());
}
