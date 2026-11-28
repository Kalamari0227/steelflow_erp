import registry from '../../../shared/coverage-registry.json';
import { chargeIntake } from './routeCharge';
import type { FactoryRoute, InspectionSelection, RouteTopology, RouteTransition } from './routeTopology';

export function chargeTransferLegs(data: RouteTopology, route: FactoryRoute): RouteTransition[] {
  const intake = chargeIntake(data);
  const reference = registry.observed_inventory.compiled_connections.find(row => row.product_id === route.product_id && row.from_equipment_id === 'ORE-SOURCE' && row.to_equipment_id === 'CHARGE-A');
  if (!intake || !reference || !intake.source_connection_ids.includes(reference.id) || route.source_route_id !== route.id) return [];
  const stages = new Map(route.stages.map(stage => [stage.id, stage]));
  const processSources = [reference.id, reference.path_id, ...reference.requirement_ids];
  const base = (leg: RouteTransition) => {
    const from = stages.get(leg.from_stage_id), to = stages.get(leg.to_stage_id);
    return leg.mode === 'conveyor' && leg.profile_id === 'conveyor' && leg.kind === 'movement' && leg.cargo === 'material' && leg.material_form === 'ORE' && leg.status === 'gap'
      && from?.equipment_id === 'ORE-SOURCE' && from.output_form === 'ORE' && to?.equipment_id === 'CHARGE-A' && to.input_form === 'ORE';
  };
  const belongs = (leg: RouteTransition, kind: string) => route.branches.some(branch => branch.id === leg.branch_id && branch.kind === kind && branch.transition_ids.includes(leg.id) && branch.stage_ids.includes(leg.from_stage_id) && branch.stage_ids.includes(leg.to_stage_id));
  const process = route.transitions.filter(leg => base(leg) && belongs(leg, 'process')
    && leg.source_ids.length === processSources.length && processSources.every(id => leg.source_ids.includes(id))
    && stages.get(leg.from_stage_id)?.role === 'boundary' && stages.get(leg.from_stage_id)?.source_ids.includes(route.source_route_id)
    && stages.get(leg.to_stage_id)?.role === 'manufacturing' && typeof stages.get(leg.to_stage_id)?.source_step_id === 'string'
    && stages.get(leg.to_stage_id)?.source_ids.some(id => id === stages.get(leg.to_stage_id)?.source_step_id));
  if (process.length !== 1) return [];
  const rawFrom = 'scope:raw-sea:yard-store', rawTo = 'scope:raw-sea:process-feed';
  const raw = route.transitions.filter(leg => base(leg) && belongs(leg, 'raw_receipt')
    && leg.source_ids.length === 2 && leg.source_ids.includes(rawFrom) && leg.source_ids.includes(rawTo)
    && stages.get(leg.from_stage_id)?.role === 'raw-sea' && stages.get(leg.to_stage_id)?.role === 'raw-sea'
    && stages.get(leg.from_stage_id)?.source_ids.includes(rawFrom) && stages.get(leg.to_stage_id)?.source_ids.includes(rawTo));
  return raw.length === 1 ? [...process, ...raw] : process;
}

export function chargeTransferSelection(data: RouteTopology, current: InspectionSelection): InspectionSelection | null {
  const eligible = data.routes.filter(route => chargeTransferLegs(data, route).length);
  const route = current.routeId ? eligible.find(route => route.id === current.routeId || route.product_id === current.routeId) : eligible[0];
  if (!route) return null;
  const legs = chargeTransferLegs(data, route), branch = route.branches.find(branch => branch.id === current.branchId);
  if (current.branchId && !branch) return null;
  const leg = current.transitionId ? legs.find(leg => leg.id === current.transitionId) : branch ? legs.find(leg => branch.transition_ids.includes(leg.id)) : legs[0];
  if (!leg || branch && !branch.transition_ids.includes(leg.id)) return null;
  if (current.stageId && current.stageId !== leg.from_stage_id && current.stageId !== leg.to_stage_id) return null;
  const selectedBranch = branch ?? route.branches.find(branch => branch.transition_ids.includes(leg.id));
  return { routeId: route.id, transitionId: leg.id, stageId: '', branchId: selectedBranch?.id, view: 'focus', preset: 'charge-transfer' };
}
