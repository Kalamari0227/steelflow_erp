import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { parseProductionAssetManifest } from '../../../src/operations/scene/assets/manifest';
import { bindingsFromAssetManifest } from '../../../src/operations/scene/motion/contracts';

const root = resolve(import.meta.dirname, '../../..');
const output = process.argv[2];
if (!output) throw new Error('An owned output directory is required');
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const manifestPath = 'public/assets/steelworks/hot-rolling/manifest.json';
const manifest = parseProductionAssetManifest(readFileSync(join(root, manifestPath), 'utf8'));
const owners = ['HSM-A', 'CS-HR-05', 'CS-HR-06'];
const selected = owners.map(owner => {
  const asset = manifest.assets.find(value => value.placement_ids.some(id => id === 'equipment:' + owner));
  if (!asset || asset.source.artifact.status !== 'built') throw new Error('Missing authored HR asset ' + owner);
  return { owner, asset };
});
const bindings = bindingsFromAssetManifest(manifest, selected.map(({ owner, asset }) => ({
  owner_id: owner, asset_id: asset.id,
  socket_families: Object.fromEntries(asset.sockets.map(socket => {
    const family = socket.forms.includes('STRIP') ? 'STRIP' : socket.forms[0];
    if (!family) throw new Error('Missing socket family');
    return [socket.id, family];
  })),
})));
const inputs = [
  'shared/factory-world-v2.json', manifestPath, 'tests/fixtures/hot-rolling/material.tsx',
  'tests/fixtures/miniature-preview/build-storyboard.ts',
  'tests/fixtures/miniature-preview/prepare_storyboard.py',
];
for (const { asset } of selected) {
  if (asset.source.artifact.status !== 'built') throw new Error('Missing source artifact');
  const lod = asset.lods.find(value => value.level === 0);
  if (!lod || lod.artifact.status !== 'built') throw new Error('Missing LOD 0');
  inputs.push(asset.source.artifact.path, lod.artifact.path);
}
const proof = {
  version: 1, kind: 'static-hr-storyboard', qualification: 'pre_admission',
  material_id: 'hr-strip-01', material_version_id: 'hr-strip-01-v1',
  attachment_id: 'hr-strip-01-custody', owner_id: 'CS-HR-06', wrap_fraction: 0.35,
  material_local_position_m: [0, 1.326, 0.35],
  source_files: Object.fromEntries(inputs.map(path => [path, hash(readFileSync(join(root, path)))])),
  assets: selected.map(({ owner, asset }, index) => ({
    entity_id: owner, asset_id: asset.id, variant_id: asset.variant,
    placement_id: 'equipment:' + owner, source_hash: asset.source.artifact.status === 'built' ? asset.source.artifact.sha256 : '',
    binding: bindings[index],
  })),
};
mkdirSync(output, { recursive: true });
writeFileSync(join(output, 'storyboard-proof.json'), JSON.stringify(proof, null, 2) + '\n');
