import { Group } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { z } from 'zod';
import topologyText from '../../../shared/miniature-route-topology.json?raw';
import manifestText from '../../../public/assets/steelworks/steelmaking/manifest.json?raw';
import { transferTextSha, TransferSourceError } from './chargeTransferSource';
import { parseRouteTopology } from './routeTopology';
import { FIRST_LADLE_LF_DESIGN as d } from './firstLadleLfDesign';
import { disposeRouteGroup } from './routeScene';

const manifestSchema = z.object({ assets: z.array(z.object({ id: z.string(), variant: z.string(), lods: z.array(z.object({ level: z.number(), artifact: z.object({ path: z.string(), sha256: z.string() }) })) })) });
export async function readFirstLadleLfSource(topology: string, manifest: string, productId: string) {
  if (await transferTextSha(topology) !== d.source_topology_sha256 || await transferTextSha(manifest) !== d.source_manifest_sha256) throw new TransferSourceError('invalid', '첫 래들 LF 원본 SHA-256');
  const data = parseRouteTopology(JSON.parse(topology)), assets = manifestSchema.parse(JSON.parse(manifest));
  const routes = data.routes.filter(route => route.product_id === productId), route = routes[0];
  const lf = route?.stages.find(stage => stage.equipment_id === 'LF-A' && stage.source_step_id === 'cs-lf');
  const bof = route?.stages.find(stage => stage.equipment_id === 'BOF-A' && stage.source_step_id === 'cs-bof');
  const transition = route?.transitions.find(leg => leg.from_stage_id === bof?.id && leg.to_stage_id === lf?.id);
  const next = route?.stages.find(stage => stage.ordinal === (lf?.ordinal ?? -2) + 1 && stage.equipment_id === 'CAST-SLAB' && stage.source_step_id === 'cs-cast-slab' && stage.input_form === 'LIQUID_STEEL');
  const nextLeg = route?.transitions.find(leg => leg.from_stage_id === lf?.id && leg.to_stage_id === next?.id && leg.material_form === 'LIQUID_STEEL');
  const owner = data.owners.find(row => row.id === 'LF-A'), candidates = assets.assets.filter(asset => asset.id === 'steelflow:ladle_furnace:LF-A');
  const asset = candidates[0], lod = asset?.lods.find(row => row.level === 0)?.artifact;
  if (routes.length !== 1 || !route || !asset || !lf || !bof || lf.ordinal !== bof.ordinal + 1 || lf.input_form !== 'LIQUID_STEEL' || lf.output_form !== 'LIQUID_STEEL' || !transition || transition.status !== 'gap' || transition.length_m !== 0 || !owner || owner.position_m.some((value, i) => value !== [230.5, 0, 10][i]) || owner.yaw_rad !== 0 || candidates.length !== 1 || lod?.path !== d.source_path || lod.sha256 !== d.source_lf_sha256) throw new TransferSourceError('invalid', '첫 래들 LF 원본 공정·배치·자산');
  return { product_id: productId, route_id: route.id, transition_id: transition.id, source_route_status: 'gap' as const,
    asset_id: asset.id, path: lod.path, sha256: lod.sha256, position_m: owner.position_m, yaw_rad: owner.yaw_rad,
    authority: 'local_design' as const, live_execution: false as const, original_lf_process_executed: false as const,
    refining_next: next && nextLeg ? { equipment_id: next.equipment_id, stage_id: next.id, transition_id: nextLeg.id, route_status: nextLeg.status, physical_handoff: 'PENDING' as const } : null,
    source_pins: { topology: d.source_topology_sha256, manifest: d.source_manifest_sha256, lf: d.source_lf_sha256 } };
}
export async function loadFirstLadleLfSource(productId: string, signal: AbortSignal) {
  const source = await readFirstLadleLfSource(topologyText, manifestText, productId);
  const url = new URL('/' + source.path.replace(/^public\//, ''), window.location.origin), response = await fetch(url, { signal });
  if (!response.ok) throw new TransferSourceError('missing', '첫 래들 LF 원본 GLB');
  const bytes = await response.arrayBuffer(), hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('');
  if (hash !== source.sha256) throw new TransferSourceError('invalid', 'LF-A GLB SHA-256');
  const gltf = await new GLTFLoader().parseAsync(bytes, new URL('.', url).href), native = new Group(); native.add(gltf.scene);
  native.name = 'firstLadleLfOriginalLF'; native.position.fromArray(source.position_m); native.rotation.y = source.yaw_rad;
  native.userData = { origin: 'ORIGINAL', sourceSha256: hash, ownerIds: ['LF-A'], assetId: source.asset_id };
  if (signal.aborted) { disposeRouteGroup(native); throw new DOMException('LF 원본 읽기 취소', 'AbortError'); }
  return { source, native, animations: gltf.animations };
}
export type FirstLadleLfSource = Awaited<ReturnType<typeof readFirstLadleLfSource>>;
