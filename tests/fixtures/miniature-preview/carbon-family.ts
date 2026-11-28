import { AssetRegistry } from '../../../src/operations/scene/assets/registry';
import { parseProductionAssetManifest } from '../../../src/operations/scene/assets/manifest';
import { sha256 } from '../../../src/operations/scene/worldContractBundle';
import type { AssetReader } from '../../../src/operations/scene/assets/loader';
import pins from '../../../assets/source/steelmaking/miniature/carbon/provenance.json';
import { publicUrl, sourcePin, trackedReader } from './carbon-delivery';
import type { DeliveryIndex, ManifestIdentity, Received } from './carbon-delivery';

/** Kept for the pre-existing Node-only original-family preparation. */
export function createCarbonFamilyRegistry(family: string, raw: string, manifestHash: string, origin: string, read?: AssetReader) {
  const registry = new AssetRegistry(raw, { origin, read });
  for (const asset of registry.manifest.assets) {
    const expected = pins.assets.find(pin => pin.id === asset.id);
    if (!expected || expected.family !== family || asset.family !== family || expected.variant !== asset.variant ||
        JSON.stringify(expected.placements) !== JSON.stringify(asset.placement_ids)) {
      registry.dispose(); throw new Error('carbon:family_binding: '+family+'/'+asset.id);
    }
  }
  return { family, registry, manifestHash };
}

export async function openCarbonFamily(family: string, raw: string, identity: ManifestIdentity, index: DeliveryIndex, origin: string, changed?: { id: string; mode:string }) {
  const bytes = new TextEncoder().encode(raw);
  if (bytes.byteLength !== identity.manifest.bytes || await sha256(bytes) !== identity.manifest.sha256)
    throw new Error('carbon:provenance: actual manifest '+family);
  const native = identity.mode === 'native' || identity.mode === 'qa-native';
  const parent = native ? index.families.find(row=>row.family===family)?.manifest : pins.families.find(row=>row.family===family)?.manifest;
  const canonical = pins.families.find(row=>row.family===family)?.manifest;
  const observed = (actual: Received, expected: {path:string;bytes:number;sha256:string}) => actual.url === publicUrl(expected.path,origin) && actual.bytes === expected.bytes && actual.sha256 === expected.sha256;
  if (!canonical || !parent || !observed(identity.parent,parent) || !observed(identity.canonical,canonical) ||
      identity.mode === 'canonical-shared' && family !== 'stainless' ||
      changed && (!['variant','pivot','support'].includes(changed.mode) || identity.mode !== (native ? 'qa-native' : 'qa-canonical')) ||
      !changed && identity.manifest.sha256 !== parent.sha256) throw new Error('carbon:provenance: family parent '+family);
  const manifest = parseProductionAssetManifest(raw);
  const expectedCount = pins.families.find(row=>row.family===family)?.count;
  if (expectedCount === undefined || manifest.assets.length !== expectedCount - (changed?.mode === 'variant' ? 1 : 0))
    throw new Error('carbon:missing_variant: '+family);
  const approved = new Map<string,{sha256:string;bytes?:number}>();
  for (const asset of manifest.assets) {
    const expected = sourcePin(asset.id,index,native);
    if (expected.family !== family || expected.lods.map(l=>l.level).sort().join(',') !== '0,1,2' ||
        asset.lods.map(l=>l.level).sort().join(',') !== '0,1,2') throw new Error('carbon:provenance: family LODs '+asset.id);
    if (asset.source.artifact.status !== 'built' || asset.source.artifact.path !== expected.source.path || asset.source.artifact.sha256 !== expected.source.sha256)
      throw new Error('carbon:provenance: source '+asset.id);
    for (const lod of asset.lods) {
      const pin = expected.lods.find(row=>row.level === lod.level);
      if (!pin || lod.artifact.status !== 'built' || pin.path !== lod.artifact.path) throw new Error('carbon:provenance: LOD '+asset.id);
      const mutant = changed?.id === asset.id && lod.level === 0 && ['pivot','support'].includes(changed.mode);
      if (!mutant && (pin.sha256 !== lod.artifact.sha256 || pin.semantic_geometry_sha256 !== lod.semantic_geometry_sha256))
        throw new Error('carbon:provenance: LOD digest '+asset.id);
      approved.set(publicUrl(pin.path,origin),{sha256:lod.artifact.sha256,bytes:mutant ? undefined : pin.bytes});
    }
  }
  const {read,reads} = trackedReader(approved);
  const base = createCarbonFamilyRegistry(family,raw,identity.manifest.sha256,origin,read);
  return { ...base, identity, received(path: string): Received {
    const actual = reads.get(publicUrl(path,origin));
    if (!actual) throw new Error('carbon:provenance: no loader observation '+path);
    return actual;
  }};
}
export type CarbonFamilyRegistry = Awaited<ReturnType<typeof openCarbonFamily>>;
