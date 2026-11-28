import ky from 'ky';
import { FOUR_SOURCE_RELEASED } from './release';
import { AnimationMixer, LoopOnce, Mesh, MeshStandardMaterial } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { FourError, manifestSchema } from './schema';
import type { FourArtifact, FourCase } from './schema';
import { FOUR_MANIFEST_SHA256, FOUR_MANIFEST_URL } from './pin';
export async function digest(bytes: ArrayBuffer): Promise<string> {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    (b) => b.toString(16).padStart(2, '0'),
  ).join('');
}
export async function catalog(signal: AbortSignal) {
  if (!FOUR_SOURCE_RELEASED)
    throw new FourError(
      'source_evidence_pending',
      'final native source mapping has not been released',
    );
  const bytes = await ky
    .get(FOUR_MANIFEST_URL, {
      signal,
      retry: 0,
      timeout: 15000,
      redirect: 'error',
      cache: 'no-store',
    })
    .arrayBuffer();
  if ((await digest(bytes)) !== FOUR_MANIFEST_SHA256)
    throw new FourError('manifest_sha', FOUR_MANIFEST_URL);
  const manifest = manifestSchema.parse(
    JSON.parse(new TextDecoder().decode(bytes)),
  );
  if (!manifest.released || manifest.cases.some((c) => !c.evidence))
    throw new FourError(
      'source_evidence_pending',
      'final native binding + validation required',
    );
  return manifest.cases;
}
export function verifyIdentity(gltf: GLTF, pin: FourArtifact, asset: FourCase) {
  const ids = new Map<string, import('three').Object3D>();
  gltf.scene.traverse((node) => {
    const id = node.userData.semantic_id;
    if (typeof id === 'string') {
      if (ids.has(id)) throw new FourError('duplicate_id', id);
      ids.set(id, node);
    }
  });
  if (ids.size !== pin.nodes.length)
    throw new FourError('node_count', asset.slug);
  for (const expected of pin.nodes) {
    const node = ids.get(expected.id);
    if (
      !node ||
      node.userData.pick_id !== expected.pickId ||
      node instanceof Mesh !== expected.mesh
    )
      throw new FourError('part_identity', expected.id);
  }
  const materials = new Map<string, MeshStandardMaterial>();
  gltf.scene.traverse((node) => {
    if (node instanceof Mesh) {
      for (const material of Array.isArray(node.material)
        ? node.material
        : [node.material]) {
        if (!(material instanceof MeshStandardMaterial))
          throw new FourError('material_class', node.name);
        const id = material.userData.semantic_id;
        if (typeof id !== 'string')
          throw new FourError('material_identity', node.name);
        materials.set(id, material);
      }
    }
  });
  if (materials.size !== pin.materials.length)
    throw new FourError('material_count', asset.slug);
  for (const p of pin.materials) {
    const m = materials.get(p.id);
    if (
      !m ||
      Math.max(
        ...m.color
          .toArray()
          .map((x, i) => Math.abs(x - (p.color[i] ?? Infinity))),
      ) > 1e-6 ||
      Math.abs(m.metalness - p.metalness) > 1e-6 ||
      Math.abs(m.roughness - p.roughness) > 1e-6
    )
      throw new FourError('material_identity', p.id);
  }
  const clip = gltf.animations[0];
  if (
    gltf.animations.length !== 1 ||
    !clip ||
    clip.name !== pin.clip ||
    Math.abs(clip.duration - 3) > 1e-5 ||
    clip.tracks.length !== asset.parts.length
  )
    throw new FourError('source_clip', asset.slug);
  for (const part of asset.parts) {
    const node = ids.get(part.id);
    if (!node || !clip.tracks.some((t) => t.name.startsWith(node.name + '.')))
      throw new FourError('motion_binding', part.id);
  }
  return { ids, materials, clip };
}
export async function loadOriginal(
  asset: FourCase,
  lod: number,
  role: 'equipment' | 'sample',
  signal: AbortSignal,
) {
  const pin = asset.artifacts.find((a) => a.lod === lod && a.role === role);
  if (!pin) throw new FourError('missing_lod', `${asset.slug}/${role}/${lod}`);
  signal.throwIfAborted();
  const bytes = await ky
    .get(pin.url, {
      signal,
      retry: 0,
      timeout: 15000,
      redirect: 'error',
      cache: 'no-store',
    })
    .arrayBuffer();
  if (bytes.byteLength !== pin.bytes || (await digest(bytes)) !== pin.sha256)
    throw new FourError('glb_sha', pin.url);
  signal.throwIfAborted();
  const gltf = await new GLTFLoader().parseAsync(bytes, '');
  let mixer: AnimationMixer | undefined;
  try {
    signal.throwIfAborted();
    const verified = verifyIdentity(gltf, pin, asset);
    mixer = new AnimationMixer(gltf.scene);
    const action = mixer.clipAction(verified.clip);
    action.setLoop(LoopOnce, 1);
    action.clampWhenFinished = true;
    action.play();
    return { gltf, pin, mixer, ...verified };
  } catch (error) {
    mixer?.stopAllAction();
    mixer?.uncacheRoot(gltf.scene);
    dispose(gltf);
    throw error;
  }
}
export function dispose(gltf: GLTF) {
  gltf.scene.traverse((node) => {
    if (node instanceof Mesh) {
      node.geometry.dispose();
      for (const m of Array.isArray(node.material)
        ? node.material
        : [node.material])
        m.dispose();
    }
  });
}
export type FourLoaded = Awaited<ReturnType<typeof loadOriginal>>;
