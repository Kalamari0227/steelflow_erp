import { Color, Mesh, MeshStandardMaterial } from 'three';
import type { Material, Object3D } from 'three';
import type { AssetEntity } from '../../../src/operations/scene/assets/registry';
import { visualTokens } from '../../../src/operations/scene/visualTokens';
import palette from '../../../assets/source/steelmaking/miniature/carbon/palette.json';

import type { ManifestIdentity, Received } from './carbon-delivery';

type Pbr = { linearRgba: number[]; roughness: number; metalness: number };
export type SurfaceEvidence = { id: string; role: string; color: string; roughness: number; metalness: number; before: Pbr; after: Pbr; override: boolean };
const readPbr = (material: MeshStandardMaterial): Pbr => ({ linearRgba:[...material.color.toArray(),material.opacity], roughness:material.roughness,metalness:material.metalness });
const matches = (a: Pbr, b: Pbr) => a.linearRgba.length===4 && b.linearRgba.length===4 && a.linearRgba.every((v,i)=>Math.abs(v-(b.linearRgba[i] ?? Infinity))<=1e-5) &&
  Math.abs(a.roughness-b.roughness)<=1e-5 && Math.abs(a.metalness-b.metalness)<=1e-5;
const evidence = new WeakMap<Material,SurfaceEvidence>();
export function surfaceEvidence(material: MeshStandardMaterial) {
  const row = evidence.get(material);
  if (!row || !matches(readPbr(material),row.after)) throw new Error('carbon:material_role: missing or changed decoded PBR');
  return row;
}

export type CarbonStyleStamp = { generation: number; selectionId: string; entityKey: string; rootUuid: string; sceneUuid: string; level: number; received: Received; mode: ManifestIdentity['mode'] };
export type CarbonStyleLease = { stamp: CarbonStyleStamp; scene: Object3D; release: () => void };
export type CarbonPresentation = { phase: 'loading' | 'styled' | 'ready' | 'error' | 'disposed'; generation: number; requestedLevel: number; selectionId: string; lease: CarbonStyleLease | null };

export function requireCarbonStyleLease(entity: AssetEntity, lease: CarbonStyleLease, expected: CarbonPresentation): void {
  const stamp = lease.stamp;
  if (expected.lease !== lease || expected.generation !== stamp.generation || expected.selectionId !== stamp.selectionId ||
      expected.requestedLevel !== stamp.level || entity.level !== stamp.level || entity.asset.id !== stamp.selectionId ||
      entity.key !== stamp.entityKey || entity.root.uuid !== stamp.rootUuid || entity.root.children.length !== 1 ||
      entity.root.children[0] !== lease.scene || lease.scene.uuid !== stamp.sceneUuid || entity.root.userData.selected !== true)
    throw new Error(`carbon:lease_identity: ${entity.asset.id}/LOD${entity.level}/generation${expected.generation}`);
  lease.scene.traverse(node => {
    if (!(node instanceof Mesh)) return;
    for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
      const id: unknown = material.userData.semantic_id;
      if (!(material instanceof MeshStandardMaterial) || typeof id !== 'string' || !(id in palette.surfaces)) throw new Error(`carbon:material_role: ${node.name}`);
      const role = palette.surfaces[id as keyof typeof palette.surfaces];
      if (surfaceEvidence(material).role !== role.role || material.color.getHexString() !== role.color.slice(1))
        throw new Error(`carbon:material_role: ${node.name}`);
      if (material.userData.carbonStyleGeneration !== stamp.generation || material.userData.carbonStyleScene !== stamp.sceneUuid)
        throw new Error(`carbon:style_generation: ${node.name}`);
    }
  });
}

/** Style exactly one structurally verified scene. Disposal cannot restore a successor's materials. */
export function applyCarbonSurfaces(entity: AssetEntity, generation: number, selectionId: string, mode: ManifestIdentity['mode'], received: Received): CarbonStyleLease {
  const scene = entity.root.children[0], level = entity.level;
  if (!scene || level === null || entity.root.children.length !== 1 || selectionId !== entity.asset.id)
    throw new Error(`carbon:lease_identity: cannot style ${selectionId}/generation${generation}`);
  const shared = mode === 'canonical-shared';
  if (shared && (entity.asset.family !== 'stainless' || !['STS-HR-02','STS-HR-03','STS-PLATE-02','STS-PLATE-03'].includes(entity.asset.id.split(':').at(-1) ?? '')))
    throw new Error('carbon:provenance: shared surface scope '+entity.asset.id);
  if (mode === 'qa-canonical' || mode === 'qa-native') throw new Error('carbon:negative_fixture: mutated asset unexpectedly loaded');
  // Validate the entire decoded scene before cloning, tagging or replacing any material.
  const decoded = new Map<Material, Pbr>();
  scene.traverse(node => {
    if (!(node instanceof Mesh)) return;
    for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
      const id: unknown = material.userData.semantic_id;
      if (!(material instanceof MeshStandardMaterial) || typeof id !== 'string' || !(id in palette.surfaces))
        throw new Error('carbon:material_role: decoded material identity');
      const role = palette.surfaces[id as keyof typeof palette.surfaces];
      const before = readPbr(material), declared = entity.asset.materials.find(item=>item.id===id);
      const expected = {linearRgba:[...new Color(role.color).toArray(),1],roughness:role.roughness,metalness:role.metalness};
      if (!declared || !matches(before,{linearRgba:[...declared.base_color],roughness:declared.roughness,metalness:declared.metallic}) ||
          !shared && !matches(before,expected)) throw new Error('carbon:material_role: raw decoded '+id);
      decoded.set(material,before);
    }
  });
  const stamp: CarbonStyleStamp = { generation, selectionId, entityKey: entity.key, rootUuid: entity.root.uuid, sceneUuid: scene.uuid, level, received, mode };
  const copies = new Map<Material, MeshStandardMaterial>();
  const restores: (() => void)[] = [];
  let released = false;
  const release = () => {
    if (released) return;
    released = true; restores.forEach(restore => restore()); copies.forEach(copy => copy.dispose());
  };
  try {
    scene.traverse(node => {
      if (!(node instanceof Mesh)) return;
      const original = node.material;
      const surface = (material: Material): MeshStandardMaterial => {
        const id: unknown = material.userData.semantic_id;
        if (typeof id !== 'string' || !(id in palette.surfaces) || !(material instanceof MeshStandardMaterial))
          throw new Error(`carbon:material_role: ${String(id)}`);
        const role = palette.surfaces[id as keyof typeof palette.surfaces];
        const color = visualTokens.palette[role.paletteToken as keyof typeof visualTokens.palette];
        const pbr = visualTokens.materials[role.materialToken as keyof typeof visualTokens.materials];
        if (role.color !== color || role.roughness !== pbr.roughness || role.metalness !== pbr.metalness)
          throw new Error(`carbon:stale_tokens: ${id}`);
        let copy = copies.get(material);
        if (!copy) {
          const before = decoded.get(material);
          if (!before) throw new Error('carbon:material_role: unvalidated material');
          const declared = entity.asset.materials.find(item => item.id === id);
          const expected = {linearRgba:[...new Color(color).toArray(),1],roughness:pbr.roughness,metalness:pbr.metalness};
          if (!declared || !matches(before,{linearRgba:[...declared.base_color],roughness:declared.roughness,metalness:declared.metallic}) ||
              !shared && !matches(before,expected)) throw new Error('carbon:material_role: raw decoded '+id);
          copy = material.clone();
          if (shared) { copy.color.set(color); copy.roughness = pbr.roughness; copy.metalness = pbr.metalness; }
          const after = readPbr(copy);
          if (!matches(after,expected)) throw new Error('carbon:material_role: displayed '+id);
          evidence.set(copy,{ id, role:role.role, color:'#'+copy.color.getHexString(), roughness:copy.roughness, metalness:copy.metalness, before, after, override:shared });
          copy.userData.carbonStyleGeneration = generation; copy.userData.carbonStyleScene = scene.uuid;
          copies.set(material, copy);
        }
        return copy;
      };
      const styled = Array.isArray(original) ? original.map(surface) : surface(original);
      node.material = styled;
      restores.push(() => { if (node.material === styled) node.material = original; });
    });
  } catch (error) { release(); throw error; }
  return { stamp, scene, release };
}
