import ky from 'ky';
import { Box3, BufferGeometry, Float32BufferAttribute, Group, LineBasicMaterial, LineSegments, Quaternion, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { OreHandoffAnchor, OreHandoffRecord } from './oreHandoffRecord';
import { TransferSourceError } from './chargeTransferSource';
import { disposeRouteGroup, routePalette } from './routeScene';
import { createBFNativeGate } from './bfTransferNative';

const fail = (detail: string): never => { throw new TransferSourceError('invalid', `후속 3D ${detail}`); };
const near = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((value, index) => Math.abs(value - (b[index] ?? Infinity)) < 1e-6);

export function oreHandoffSocket(root: Group, anchor: OreHandoffAnchor): Vector3 {
  root.updateMatrixWorld(true);
  const node = root.getObjectByName(anchor.node_id);
  if (root.userData.sourceSha256 !== anchor.sha256 || root.userData.assetId !== anchor.asset_id || !near(root.position.toArray(), anchor.position_m) || Math.abs(root.rotation.y - anchor.yaw_rad) > 1e-9 || !near(root.scale.toArray(), anchor.scale) || !node || node.userData.semantic_id !== anchor.node_id || node.userData.asset_kind !== anchor.owner_id) return fail(`${anchor.owner_id} 자산·배치·소켓`);
  const position = node.localToWorld(new Vector3(...anchor.offset_m));
  const rotation = node.getWorldQuaternion(new Quaternion()).multiply(new Quaternion(...anchor.rotation_xyzw));
  if (!near(position.toArray(), anchor.world_m) || !near(rotation.toArray(), anchor.world_rotation_xyzw) || !near(node.getWorldScale(new Vector3()).toArray(), anchor.scale)) return fail(`${anchor.owner_id} 실제 월드 접촉 변환`);
  return position;
}

export async function loadOreHandoffScene(record: OreHandoffRecord, charge: Group, signal: AbortSignal) {
  const chargePoint = oreHandoffSocket(charge, record.charge);
  const url = new URL('/' + record.bf.path.replace(/^public\//, ''), window.location.origin);
  const bytes = await ky.get(url, { signal, retry: 0, timeout: 30000 }).arrayBuffer();
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('');
  if (digest !== record.bf.sha256) return fail('BF-A GLB SHA-256');
  const native = await new GLTFLoader().parseAsync(bytes, new URL('.', url).href);
  const bf = new Group(); bf.name = 'sourceBFHandoff'; bf.add(native.scene);
  bf.position.fromArray(record.bf.position_m); bf.rotation.y = record.bf.yaw_rad; bf.scale.fromArray(record.bf.scale);
  bf.userData.assetId = record.bf.asset_id; bf.userData.sourceSha256 = digest; bf.userData.ownerIds = ['BF-A'];
  try {
    if (signal.aborted) throw new DOMException('인계 검사 취소', 'AbortError');
    const bfPoint = oreHandoffSocket(bf, record.bf), markers = new Group(); markers.name = 'authenticHandoffSocketMarkers';
    for (const [position, color, name] of [[chargePoint, routePalette.focus, 'CHARGE-A:exit'], [bfPoint, routePalette.hotMetalRail, 'BF-A:entry']] as const) {
      const geometry = new BufferGeometry().setAttribute('position', new Float32BufferAttribute([-.3, 0, 0, .3, 0, 0, 0, -.3, 0, 0, .3, 0, 0, 0, -.3, 0, 0, .3], 3));
      const marker = new LineSegments(geometry, new LineBasicMaterial({ color, depthTest: false }));
      marker.name = name; marker.position.copy(position); marker.renderOrder = 8; markers.add(marker);
    }
    const gate = createBFNativeGate(bf, native.animations);
    gate.sample(0);
    const group = new Group(); group.name = 'oreJourneyAuthenticHandoff'; group.add(bf, markers);
    return { group, bf, markers, gate, animations: native.animations, chargePoint, bfPoint, bounds: new Box3().setFromObject(charge).union(new Box3().setFromObject(bf)), dispose: () => { gate.dispose(); disposeRouteGroup(group); } };
  } catch (error) { disposeRouteGroup(bf); throw error; }
}
export type OreHandoffScene = Awaited<ReturnType<typeof loadOreHandoffScene>>;
