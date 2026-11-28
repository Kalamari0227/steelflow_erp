import { z } from 'zod';
import { AnimationMixer, Group } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { RouteTopology } from './routeTopology';
import { chargeIntake } from './routeCharge';

const point = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const equipment = z.object({ owner_id: z.string(), asset_id: z.string(), source_glb_path: z.string().regex(/^public\/assets\//), position_m: point, yaw_rad: z.number().finite(), scale: z.tuple([z.literal(1), z.literal(1), z.literal(1)]), native_bounds_m: z.object({ min: point, max: point }) });
const preview = z.object({ equipment: z.array(equipment), sources: z.array(z.object({ path: z.string(), sha256: z.string().regex(/^[0-9a-f]{64}$/) })) });
export function previewEquipment(data: RouteTopology): z.infer<typeof preview> | null {
  return data.roller_links === undefined ? null : preview.parse(data.roller_links);
}

export async function loadRouteEquipment(data: RouteTopology, signal: AbortSignal, onAsset: (root: Group) => void): Promise<number> {
  const assets = previewEquipment(data);
  const charge = chargeIntake(data), equipmentRows = [...assets?.equipment ?? [], ...charge ? [charge.equipment] : []];
  await Promise.all(equipmentRows.map(async row => {
    const source = [...data.sources, ...assets?.sources ?? [], ...charge?.sources ?? []].find(item => item.path === row.source_glb_path);
    if (!source) throw new Error(`원본 GLB 해시 없음: ${row.source_glb_path}`);
    if ('source_glb_sha256' in row && row.source_glb_sha256 !== source.sha256) throw new Error(`CHARGE 장비·출처 해시 불일치: ${row.owner_id}`);
    const url = new URL('/' + row.source_glb_path.slice('public/'.length), window.location.origin);
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error(`원본 GLB 읽기 실패 (${response.status}): ${row.owner_id}`);
    const bytes = await response.arrayBuffer();
    const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('');
    if (digest !== source.sha256) throw new Error(`원본 GLB SHA-256 불일치: ${row.owner_id}`);
    const loaded = await new GLTFLoader().parseAsync(bytes, new URL('.', url).href);
    const root = new Group(); root.add(loaded.scene); root.position.fromArray(row.position_m); root.rotation.y = row.yaw_rad;
    root.animations = loaded.animations;
    root.userData.ownerIds = [row.owner_id]; root.userData.assetId = row.asset_id; root.userData.sourceSha256 = digest;
    if (row.owner_id === 'CHARGE-A') {
      const clip = loaded.animations.find(clip => clip.name === 'CHARGE-A.charge_feed');
      if (!clip) throw new Error('CHARGE 원본 게이트 클립이 없습니다.');
      const mixer = new AnimationMixer(loaded.scene); mixer.clipAction(clip).play(); mixer.setTime(0);
      root.name = 'sourceCHARGE'; root.userData.sampleSourceTime = (seconds: number) => { mixer.setTime(seconds); root.updateMatrixWorld(true); };
      root.userData.disposeSourceAnimation = () => { mixer.stopAllAction(); mixer.uncacheRoot(loaded.scene); };
    }
    onAsset(root);
  }));
  return equipmentRows.length;
}
