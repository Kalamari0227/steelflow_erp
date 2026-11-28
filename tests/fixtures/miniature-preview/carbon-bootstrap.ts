import { z } from 'zod';
import { parseProductionAssetManifest } from '../../../src/operations/scene/assets/manifest';
import { sha256 } from '../../../src/operations/scene/worldContractBundle';
import pins from '../../../assets/source/steelmaking/miniature/carbon/provenance.json';
import { openCarbonFamily } from './carbon-family';
import { deliveryIndex, readManifest } from './carbon-delivery';
import type { ManifestIdentity } from './carbon-delivery';

const clonePayload = z.strictObject({ mode: z.enum(['variant','pivot','support']), family: z.string(), assetId: z.string(),
  manifest: z.string(), manifestSha256:z.string(), originalManifestHashes:z.array(z.string()), parentManifestSha256:z.string().optional() });

function assertMutation(parent: string, clone: string, mode: string, id: string) {
  const old = parseProductionAssetManifest(parent), changed = parseProductionAssetManifest(clone);
  const expected = structuredClone(old);
  const rows = expected.assets.map(asset=>{
    if (asset.id !== id || mode === 'variant') return asset;
    const lod = changed.assets.find(row=>row.id===id)?.lods.find(row=>row.level===0);
    if (!lod || lod.artifact.status !== 'built') throw new Error('carbon:negative_fixture: missing LOD');
    const changedSha = lod.artifact.sha256;
    return {...asset,lods:asset.lods.map(row=>row.level===0 ? {...row,artifact:{...row.artifact,sha256:changedSha},semantic_geometry_sha256:lod.semantic_geometry_sha256} : row)};
  }).filter(asset=>asset.id!==id || mode!=='variant');
  if (JSON.stringify(changed) !== JSON.stringify({...expected,assets:rows}) || JSON.stringify(old)===JSON.stringify(changed))
    throw new Error('carbon:negative_fixture: selected mutation differs from parent');
}

export async function loadCarbonFamilies(query: URLSearchParams, origin: string) {
  const negative = query.get('qa-negative');
  if (negative && !['variant','pivot','support'].includes(negative)) throw new Error('carbon:negative_fixture: closed mutation list');
  const selection = pins.assets.find(asset=>asset.id===query.get('asset'));
  if (negative && !selection) throw new Error('carbon:negative_fixture: missing selection');
  const index = await deliveryIndex();
  const results = await Promise.allSettled(pins.families.map(async pin=>{
    const canonical = await readManifest(pin.manifest,origin);
    const mutate = !!negative && pin.family === selection?.family;
    const native = pin.family !== 'stainless' && (!mutate || query.get('qa-parent') === 'native');
    const candidate = index.families.find(row=>row.family===pin.family);
    if (native && (!candidate || candidate.canonical.sha256 !== pin.manifest.sha256)) throw new Error('carbon:provenance: missing delivery '+pin.family);
    const parent = native && candidate ? await readManifest(candidate.manifest,origin) : canonical;
    let raw = parent.raw;
    const identity:ManifestIdentity = { canonical:canonical.received, parent:parent.received, manifest:parent.received,
      mode:mutate ? (native ? 'qa-native' : 'qa-canonical') : native ? 'native' : 'canonical-shared' };
    if (mutate && selection && negative) {
      const response = await fetch(new URL('/__carbon_negative__.json',origin).href,{redirect:'error'});
      if (!response.ok) throw new Error('carbon:missing_dependency: owned negative fixture payload');
      const payload = clonePayload.parse(await response.json());
      if (payload.mode !== negative || payload.assetId !== selection.id || payload.family !== pin.family) throw new Error('carbon:negative_fixture: mutation identity');
      const bytes = new TextEncoder().encode(payload.manifest);
      if (await sha256(bytes) !== payload.manifestSha256 || JSON.stringify(payload.originalManifestHashes) !== JSON.stringify(pins.families.map(row=>row.manifest.sha256)) ||
          (native || payload.parentManifestSha256 !== undefined) && payload.parentManifestSha256 !== parent.received.sha256)
        throw new Error('carbon:provenance: QA clone manifest/source identity');
      assertMutation(raw,payload.manifest,negative,selection.id);
      raw = payload.manifest; identity.manifest = { url:response.url,sha256:payload.manifestSha256,bytes:bytes.length };
    }
    return openCarbonFamily(pin.family,raw,identity,index,origin,mutate && selection && negative ? {id:selection.id,mode:negative} : undefined);
  }));
  const failed = results.find(row=>row.status==='rejected');
  if (failed) {
    for (const row of results) if (row.status==='fulfilled') row.value.registry.dispose();
    throw failed.reason;
  }
  return results.flatMap(row=>row.status==='fulfilled' ? [row.value] : []);
}
