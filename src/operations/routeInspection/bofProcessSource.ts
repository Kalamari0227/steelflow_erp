import topologyText from '../../../shared/miniature-route-topology.json?raw';
import { loadPostBFSourceTexts, parsePostBFSources, POST_BF_SOURCES } from './postBFRecordSources';
import { parseRouteTopology } from './routeTopology';
import { transferTextSha, TransferSourceError } from './chargeTransferSource';
import { BOF_PROCESS_DESIGN } from './bofProcessDesign';
import type { PostBFSourceTexts } from './postBFRecordSources';

export async function readBofProcessSource(texts: PostBFSourceTexts, selectedTopology: string, productId: string) {
  const sources = await parsePostBFSources(texts);
  if (await transferTextSha(selectedTopology) !== BOF_PROCESS_DESIGN.source_topology_sha256) throw new TransferSourceError('invalid', 'BOF 후속 topology SHA-256');
  const topology = parseRouteTopology(JSON.parse(selectedTopology)), candidates = sources.stock.routes.filter(row => row.product === productId), route = candidates[0];
  if (candidates.length !== 1 || !route) throw new TransferSourceError('invalid', 'BOF 후속 선택 제품');
  const bofSteps = route.steps.filter(row => row.source_step_id === 'cs-bof'), bof = bofSteps[0], lf = route.steps.find(row => bof && row.ordinal === bof.ordinal + 1);
  const recipes = sources.operations.recipes.filter(row => row.product_id === productId), recipe = recipes[0];
  const operations = recipe?.blocks.flatMap(id => sources.operations.upstream.filter(row => row.id === id)).flatMap(row => row.steps).filter(row => row.id === 'cs-bof'), operation = operations?.[0];
  if (bofSteps.length !== 1 || !bof || !lf || bof.equipment_id !== 'BOF-A' || bof.input_form !== 'HOT_METAL' || bof.output_form !== 'LIQUID_STEEL' || bof.duration_ms !== 6000 || lf.equipment_id !== 'LF-A' || lf.source_step_id !== 'cs-lf' || lf.input_form !== 'LIQUID_STEEL' || recipes.length !== 1 || operations?.length !== 1 || !operation || operation.input_form !== bof.input_form || operation.output_form !== bof.output_form || operation.duration_ms !== 6000) throw new TransferSourceError('invalid', 'BOF 변환·다음 LF 원본 공정');
  const routes = topology.routes.filter(row => row.product_id === productId), selected = routes[0], transitions = selected?.transitions.filter(row => row.from_stage_id === bof.key && row.to_stage_id === lf.key), transition = transitions?.[0];
  if (routes.length !== 1 || !selected || transitions?.length !== 1 || !transition || transition.status !== 'gap' || transition.material_form !== 'LIQUID_STEEL' || transition.mode !== 'ladle' || transition.profile_id !== 'ladle-car' || transition.length_m !== 0 || transition.gaps.length !== 3 || transition.gaps.some(row => row.code !== 'missing_port') || transition.from_port_id !== null || transition.to_port_id !== null || transition.transport_from_port_id !== null || transition.transport_to_port_id !== null) throw new TransferSourceError('invalid', 'BOF→LF 물리 미승인 경계');
  const authored = sources.recipe.models.filter(row => row.key === 'BOF-A'), model = authored[0];
  if (authored.length !== 1 || !model || model.kind !== 'bof' || !model.forms.includes('HOT_METAL') || !model.forms.includes('LIQUID_STEEL')) throw new TransferSourceError('invalid', 'BOF 원본 recipe');
  return { product_id: productId, route_id: selected.id, process_id: 'cs-bof', input_form: 'HOT_METAL', output_form: 'LIQUID_STEEL', duration_ms: 6000, next_equipment: 'LF-A', lf_physical_handoff: 'PENDING', transition_id: transition.id, sources: { ...POST_BF_SOURCES, topology: { path: 'shared/miniature-route-topology.json', sha256: BOF_PROCESS_DESIGN.source_topology_sha256 } } } as const;
}
export const loadBofProcessSource = async (productId: string) => readBofProcessSource(await loadPostBFSourceTexts(), topologyText, productId);
export type BofProcessSource = Awaited<ReturnType<typeof readBofProcessSource>>;
