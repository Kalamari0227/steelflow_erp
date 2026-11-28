import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { Box3, Mesh } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { z } from 'zod';
import type { CandidateAsset } from '../fixtures/miniature-preview/alloy-candidate/viewer';

const requests = [
  { id: 'src:sts-shot-blasting', examples: [{ owner: 'STS-HR-12', nodes: ['shot_blast_enclosure', 'shot_recovery_hopper'] }], limit: 'Source enclosure/hopper geometry only; blasting activation and transport unqualified.' },
  { id: 'src:sts-welder', examples: [{ owner: 'STS-HR-10', nodes: ['source_weld_clamp', 'welder_upper_clamp', 'welder_lower_anvil'] }], limit: 'Original uncoiler subassembly only; no welded joint, cycle, or separately bound welding unit.' },
  { id: 'src:sts-looper', examples: [{ owner: 'STS-HR-10', nodes: ['looper_upper_0_surface', 'looper_lower_0_surface'] }], limit: 'Static roller geometry only; no qualified accumulator travel or strip loop.' },
  { id: 'src:ti-tll-coil', examples: [{ owner: 'TI-CR-07', nodes: ['leveling_roll'] }, { owner: 'TI-CR-09', nodes: ['winding_mandrel'] }], limit: 'Separate leveler/coiler examples; no TLL unit relation, selected coil route, or continuous handoff inferred.' },
  { id: 'src:ti-stl-skelp', examples: [{ owner: 'TI-SHEET-08', nodes: ['slitting_blade'] }], limit: 'Original slitter geometry exists; this journey row keeps THIN_STRIP, so a skelp branch or routing choice is not established.' },
  { id: 'src:ti-shl-sheet', examples: [{ owner: 'TI-SHEET-09', nodes: ['cutting_tool', 'upper_blade', 'lower_blade'] }], limit: 'Original shear geometry and source form labels only; no selected SHL route, strip cut, batch split or sheet lineage.' },
  { id: 'src:sts-hapl-output-cutter', examples: [{ owner: 'STS-PLATE-09', nodes: ['cutting_tool', 'upper_blade', 'lower_blade'] }], limit: 'Generic original STS shear example only. No HAPL output-cutter geometry binding or unit relation is established.' },
  { id: 'src:sts-capl-output-cutter', examples: [{ owner: 'STS-PLATE-09', nodes: ['cutting_tool', 'upper_blade', 'lower_blade'] }], limit: 'Generic original STS shear example only. No CAPL output-cutter geometry binding or unit relation is established.' },
] as const;
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
function ensure(ok: unknown, message: string): asserts ok { if (!ok) throw new Error(message); }
async function sourceIdentity(ref: CandidateAsset['source']) {
  const hash = createHash('sha256'); for await (const chunk of createReadStream(ref.path)) hash.update(chunk);
  ensure(hash.digest('hex') === ref.sha256, 'original family source hash'); return ref;
}
export async function originalAlloySourceCoverage(assets: readonly CandidateAsset[]) {
  const registryPath = 'shared/miniature-acceptance-registry.json', registryBytes = await readFile(registryPath);
  const registry = z.object({ requirement_chains: z.array(z.object({ requirement_id: z.string(), source_ids: z.array(z.string()), compiled_step_ids: z.array(z.string()), variant_ids: z.array(z.string()), placement_ids: z.array(z.string()), motion_recipe_ids: z.array(z.string()), unresolved: z.array(z.string()) })) }).parse(JSON.parse(registryBytes.toString('utf8')));
  const rows = [];
  for (const request of requests) {
    const chain = registry.requirement_chains.find(r => r.requirement_id === request.id); ensure(chain, 'source requirement chain missing');
    const examples = [];
    for (const example of request.examples) {
      const asset = assets.find(a => a.owner === example.owner); ensure(asset, 'original family example missing');
      const source = await sourceIdentity(asset.source), lods = [];
      for (const lod of asset.lods) {
        ensure((await stat(lod.path)).size <= 16 * 1024 * 1024, 'source GLB byte bound');
        let bytes: Buffer | null = await readFile(lod.path); ensure(sha(bytes) === lod.sha256, 'original family GLB hash');
        const loader = new GLTFLoader(); loader.manager.setURLModifier(() => { throw new Error('external original GLB resource refused'); });
        const gltf = await loader.parseAsync(new Uint8Array(bytes).buffer, ''); bytes = null;
        try {
          const nodes = [];
          gltf.scene.updateMatrixWorld(true);
          for (const id of example.nodes) {
            const matches: import('three').Object3D[] = [];
            gltf.scene.traverse(n => { if (n.userData['semantic_id'] === id) matches.push(n); });
            ensure(matches.length === 1, 'original family semantic node missing/ambiguous');
            const node = matches[0]; ensure(node, 'missing original semantic node');
            let meshes = 0, triangles = 0;
            node.traverse(n => { if (n instanceof Mesh) { meshes++; triangles += (n.geometry.index?.count ?? n.geometry.getAttribute('position').count) / 3; } });
            const box = new Box3().setFromObject(node); ensure(meshes > 0 && !box.isEmpty(), 'real function subtree geometry required');
            nodes.push({ id, meshes, triangles, localMatrix: node.matrix.toArray(), worldMatrix: node.matrixWorld.toArray(), bounds: { min: box.min.toArray(), max: box.max.toArray() } });
          }
          lods.push({ level: lod.level, artifact: lod, nodes, clips: gltf.animations.map(c => c.name), qualifiedTravel: null });
        } finally {
          gltf.scene.traverse(n => { if (n instanceof Mesh) { n.geometry.dispose(); for (const material of Array.isArray(n.material) ? n.material : [n.material]) material.dispose(); } });
          gltf.scene.clear(); gltf.parser.associations.clear(); gltf.scenes.length = 0; gltf.animations.length = 0;
        }
      }
      examples.push({ owner: asset.owner, source, parts: asset.parts, lods, relationToRequestedUnit: null });
    }
    rows.push({ requirement: request.id, registryChain: chain, examples, originalFamilyGeometryPresent: true, requestedUnitGeometryPresence: 'not_established_by_generic_examples', requirementSatisfied: false, specificRequestedUnitBindingEstablished: false, selectedRouteObserved: false, qualifiedTravel: null, operationalAcceptance: false, limitation: request.limit });
  }
  return { scope: 'actual_original_family_subtrees_only_not_source_requirement_completion', registry: { path: registryPath, sha256: sha(registryBytes) }, sourceCoverageDenominator: 8, rows, operationalAcceptance: false };
}
