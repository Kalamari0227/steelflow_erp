import { z } from 'zod';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { transferTextSha, TransferSourceError } from './chargeTransferSource';
import type { RouteTopology } from './routeTopology';

const point = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const rotation = z.tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()]);
const transform = z.object({ position_m: point, rotation_xyzw: rotation });
const socket = z.object({ id: z.string(), node_id: z.string(), role: z.string(), transform, forms: z.array(z.string()) });
const asset = z.object({ id: z.string(), variant: z.string(), root_node_id: z.literal('root'), sockets: z.array(socket), lods: z.array(z.object({ level: z.number(), artifact: z.object({ path: z.string(), sha256: z.string() }), nodes: z.array(z.object({ id: z.string(), parent_id: z.string().nullable(), transform })) })) });
const mechanics = z.object({ models: z.array(z.object({ variant: z.string(), contacts: z.array(socket) })) });
export const ORE_HANDOFF_PINS = {
  upstream: '537474577cae5788c83f07f0e761c5b50dc358e4386ff7e3fd52f4af39a494b4',
  mechanics: '96506b74be6a14c5bd7c115f97a095ae790ca58eb1d3618ebe5bbff4a60e5d2e',
  manifest: '0d7b7354c59ec8c32aad8d19ec1b03ba4d40a75badc0f39a53237f0ff59320d0',
  charge: 'bd8dcd6862d5d6efd8862eb38875e47760686a4173fc4f90996c32d153f620ad',
  bf: 'ac75de1bc3e14a91620f3fb5cc7c9f0149dd5e27845d7c21b47e59d7569a29a9',
} as const;
export type OreHandoffAnchor = {
  readonly owner_id: 'CHARGE-A' | 'BF-A'; readonly asset_id: string; readonly path: string; readonly sha256: string;
  readonly position_m: readonly [number, number, number]; readonly yaw_rad: number; readonly scale: readonly [1, 1, 1];
  readonly node_id: string; readonly socket_id: string; readonly offset_m: readonly [number, number, number];
  readonly rotation_xyzw: readonly [number, number, number, number]; readonly world_m: readonly number[]; readonly world_rotation_xyzw: readonly number[];
};
export type OreHandoffRecord = {
  readonly product_id: string; readonly route_id: string; readonly transition_id: string; readonly branch_id: string;
  readonly source_ids: readonly string[]; readonly draft_length_m: number; readonly graph_markers: readonly { readonly id: string; readonly position_m: readonly number[] }[];
  readonly charge: OreHandoffAnchor; readonly bf: OreHandoffAnchor; readonly material_admission: 'PENDING';
};
const fail = (detail: string): never => { throw new TransferSourceError('invalid', `후속 인계 ${detail}`); };

export async function readOreHandoffRecord(topology: RouteTopology, productId: string, texts: { readonly upstream: string; readonly mechanics: string; readonly manifest: string }): Promise<OreHandoffRecord> {
  for (const key of ['upstream', 'mechanics', 'manifest'] as const) {
    if (await transferTextSha(texts[key]) !== ORE_HANDOFF_PINS[key]) return fail(`${key} SHA-256`);
  }
  const models = mechanics.parse(JSON.parse(texts.mechanics)).models;
  const assets = z.object({ assets: z.array(asset) }).parse(JSON.parse(texts.manifest)).assets;
  const route = topology.routes.find(row => row.product_id === productId);
  if (!route) return fail('선택 제품');
  const occurrences = topology.routes.flatMap(row => row.transitions.filter(leg => row.stages.find(stage => stage.id === leg.from_stage_id)?.equipment_id === 'CHARGE-A' && row.stages.find(stage => stage.id === leg.to_stage_id)?.equipment_id === 'BF-A'));
  if (occurrences.length !== 13) return fail('13개 원본 공정 연결');
  const leg = occurrences.find(row => row.id === `${productId}:process:transition:001`);
  if (!leg || !route.transitions.includes(leg) || leg.branch_id !== `${productId}:process` || leg.material_form !== 'ORE' || leg.status !== 'gap' || leg.mode !== 'roller' || leg.legs.length !== 1 || leg.legs[0]?.length_m !== 61 || leg.legs[0]?.geometry_basis !== 'draft_world' || leg.legs[0]?.material_admission !== 'PENDING' || !leg.source_ids.includes(`connection:${productId}:002`) || !leg.source_ids.includes('PATH-CHARGE-A--BF-A') || !leg.gaps.some(row => row.code === 'cargo_support_pending') || leg.gaps.filter(row => row.code === 'hardware_contact_pending').length !== 2) return fail('초안 경로·미승인 계약');
  const graphIds = [leg.from_port_id, leg.to_port_id, leg.transport_from_port_id, leg.transport_to_port_id];
  const graph_markers = graphIds.map((id, index) => {
    const port = topology.ports.find(row => row.id === id), node = topology.nodes.find(row => row.id === port?.node_id);
    const owner = topology.owners.find(row => row.id === port?.owner_id);
    const expected = owner ? [owner.position_m[0], owner.position_m[1] + 2, owner.position_m[2] + (index < 2 ? 0 : -30)] : [];
    if (!port || !node || !owner || port.owner_id !== (index % 2 === 0 ? 'CHARGE-A' : 'BF-A') || port.socket_id !== (index < 2 ? 'work' : 'transfer') || node.id !== `v2:n:${port.owner_id}:${port.socket_id}` || node.position_m.some((value, axis) => Math.abs(value - (expected[axis] ?? Infinity)) > 1e-9)) return fail('그래프 소켓 바인딩');
    return { id: port.id, position_m: node.position_m };
  });
  const anchor = (ownerId: 'CHARGE-A' | 'BF-A', assetId: string, socketId: string, pin: string): OreHandoffAnchor => {
    const source = assets.find(row => row.id === assetId), owner = topology.owners.find(row => row.id === ownerId);
    const contact = source?.sockets.find(row => row.id === socketId), native = source?.lods.find(row => row.level === 0);
    const authored = models.find(row => row.variant === source?.variant)?.contacts.find(row => row.id === socketId);
    if (!source || !owner || !contact || !native || !authored || JSON.stringify(authored) !== JSON.stringify(contact) || contact.role !== socketId || !contact.forms.includes('ORE') || native.artifact.sha256 !== pin) return fail(`${ownerId} 원본·접촉 바인딩`);
    const chain: Matrix4[] = [], visited = new Set<string>();
    let nodeId: string | null = contact.node_id;
    while (nodeId !== null) {
      if (visited.has(nodeId)) return fail('소켓 부모 순환');
      visited.add(nodeId);
      const node = native.nodes.find(row => row.id === nodeId);
      if (!node) return fail('소켓 부모 누락');
      chain.unshift(new Matrix4().compose(new Vector3(...node.transform.position_m), new Quaternion(...node.transform.rotation_xyzw), new Vector3(1, 1, 1)));
      nodeId = node.parent_id;
    }
    if (!visited.has(source.root_node_id)) return fail('원본 루트');
    const matrix = new Matrix4().compose(new Vector3(...owner.position_m), new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), owner.yaw_rad), new Vector3(1, 1, 1));
    for (const local of chain) matrix.multiply(local);
    matrix.multiply(new Matrix4().compose(new Vector3(...contact.transform.position_m), new Quaternion(...contact.transform.rotation_xyzw), new Vector3(1, 1, 1)));
    return { owner_id: ownerId, asset_id: assetId, path: native.artifact.path, sha256: pin, position_m: owner.position_m, yaw_rad: owner.yaw_rad, scale: [1, 1, 1], node_id: contact.node_id, socket_id: socketId, offset_m: contact.transform.position_m, rotation_xyzw: contact.transform.rotation_xyzw, world_m: new Vector3().setFromMatrixPosition(matrix).toArray(), world_rotation_xyzw: new Quaternion().setFromRotationMatrix(matrix).toArray() };
  };
  return { product_id: productId, route_id: route.id, transition_id: leg.id, branch_id: leg.branch_id ?? fail('공정 분기'), source_ids: leg.source_ids, draft_length_m: 61, graph_markers, charge: anchor('CHARGE-A', 'steelflow:charge:CHARGE-A', 'exit', ORE_HANDOFF_PINS.charge), bf: anchor('BF-A', 'steelflow:blast_furnace:BF-A', 'entry', ORE_HANDOFF_PINS.bf), material_admission: 'PENDING' };
}

const sources = import.meta.glob<string>('../../../assets/source/steelmaking/{upstream.py,mechanics.json}', { import: 'default', query: '?raw' });
const manifests = import.meta.glob<string>('../../../public/assets/steelworks/steelmaking/manifest.json', { import: 'default', query: '?raw' });
export async function loadOreHandoffRecord(topology: RouteTopology, productId: string): Promise<OreHandoffRecord> {
  const upstream = sources['../../../assets/source/steelmaking/upstream.py'], mechanical = sources['../../../assets/source/steelmaking/mechanics.json'], manifest = manifests['../../../public/assets/steelworks/steelmaking/manifest.json'];
  if (!upstream || !mechanical || !manifest) return fail('제작 자료 누락');
  const texts = await Promise.all([upstream(), mechanical(), manifest()]);
  return readOreHandoffRecord(topology, productId, { upstream: texts[0], mechanics: texts[1], manifest: texts[2] });
}
