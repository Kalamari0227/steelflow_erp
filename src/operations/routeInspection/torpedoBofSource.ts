import ky from 'ky';
import { Group } from 'three';
import type { Object3D, Scene } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { PostBFRecord } from './postBFRecord';
import { TransferSourceError } from './chargeTransferSource';
import { disposeRouteGroup } from './routeScene';

export async function loadTorpedoBofSource(record: PostBFRecord, signal: AbortSignal) {
  const asset = record.bof, url = new URL('/' + asset.path.replace(/^public\//, ''), window.location.origin);
  const bytes = await ky.get(url, { signal, retry: 0, timeout: 30000 }).arrayBuffer();
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('');
  if (hash !== asset.sha256) throw new TransferSourceError('invalid', '신규 대차 이송 BOF 원본 SHA-256');
  const loaded = await new GLTFLoader().parseAsync(bytes, new URL('.', url).href), root = new Group();
  root.name = 'torpedoBofOriginalBOF'; root.position.fromArray(asset.position_m); root.rotation.y = asset.yaw_rad; root.scale.fromArray(asset.scale); root.add(loaded.scene);
  root.userData = { sourceSha256: hash, origin: 'ORIGINAL', ownerIds: ['BOF-A'] }; root.visible = false;
  if (signal.aborted) { disposeRouteGroup(root); throw new DOMException('이송 원본 읽기 취소', 'AbortError'); }
  return root;
}

export function syncTorpedoBofProxy(context: Group, scene: Scene): boolean {
  const actualVisible = ['torpedoBofOriginalBOF', 'postBFNativeBOF'].some(name => {
    let node: Object3D | null | undefined = scene.getObjectByName(name);
    if (!node) return false;
    while (node) { if (!node.visible) return false; node = node.parent; }
    return true;
  });
  for (const child of context.children) if (child.userData.footprintId === 'fp:BOF-A') child.visible = !actualVisible;
  return actualVisible;
}
