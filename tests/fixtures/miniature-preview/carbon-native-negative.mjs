/** Node-only, native-parent QA clones; all source reads remain immutable. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, relative, isAbsolute } from 'node:path';
import { packGlb, pins, verifyCarbonInputs } from '../../../assets/source/steelmaking/miniature/carbon/carbon.mjs';
import { hash, readGlb } from '../../../scripts/assets/glb.mjs';

export function nativeMutationPayloads(root) {
  root = resolve(root);
  const verified = pin => {
    const path = resolve(root, pin.path), rel = relative(root, path);
    assert(!rel.startsWith('..') && !isAbsolute(rel), 'native clone path');
    const bytes = readFileSync(path);
    assert.equal(bytes.length, pin.bytes, pin.path+' length');
    assert.equal(hash(bytes), pin.sha256, pin.path+' SHA-256');
    return bytes;
  };
  const indexBytes = readFileSync(resolve(root, 'assets/source/steelmaking/miniature/carbon/delivery/native-delivery-index.json'));
  assert.equal(hash(indexBytes), '6bbbc58e7a6161c721082df27303c295f5171584985a23490db19bedeb49a94d', 'native delivery index');
  const index = JSON.parse(indexBytes), family = index.families.find(f => f.family === 'steelmaking');
  const canonical = pins.families.find(f => f.family === family.family);
  assert.equal(family.canonical.sha256, canonical.manifest.sha256);
  verified(canonical.manifest);
  const parent = verified(family.manifest), manifest = JSON.parse(parent);
  const asset = manifest.assets.find(a => a.variant.endsWith(':CUT-SLAB'));
  const source = index.assets.find(a => a.id === asset.id), lod = asset.lods.find(l => l.level === 0);
  const pin = source.lods.find(l => l.level === 0);
  assert.deepEqual([lod.artifact.path,lod.artifact.sha256,asset.source.artifact.path,asset.source.artifact.sha256],
    [pin.path,pin.sha256,source.source.path,source.source.sha256]);
  assert.equal(pin.url, '/'+pin.path.replace(/^public\//, ''));
  assert(pin.url.startsWith('/assets/steelworks/t8-native-positive-v1/'));
  verified(source.source);
  const original = verified(pin), parsed = readGlb(original);
  assert.equal(parsed.semantic, lod.semantic_geometry_sha256);
  return ['variant','pivot','support'].map(mode => {
    const clone = structuredClone(manifest), graph = structuredClone(parsed.gltf);
    let bytes = Buffer.alloc(0);
    if (mode === 'variant') clone.assets = clone.assets.filter(a => a.id !== asset.id);
    else {
      if (mode === 'pivot') {
        const node = graph.nodes.find(n => n.extras?.semantic_id === asset.moving_parts[0].node_id);
        node.translation = (node.translation ?? [0,0,0]).map((v,i) => i === 0 ? -v+.23 : v);
      } else {
        const socket = asset.sockets.find(s => s.id === 'support');
        const node = graph.nodes.find(n => n.extras?.semantic_id === socket.node_id);
        assert(node.mesh !== undefined, 'native actual support mesh before mutation'); delete node.mesh;
      }
      bytes = packGlb(graph, parsed.bin);
      const decoded = readGlb(bytes);
      assert.deepEqual(decoded.bin, parsed.bin, 'native mutation retains embedded BIN');
      const changed = clone.assets.find(a => a.id === asset.id).lods.find(l => l.level === 0);
      changed.artifact.sha256 = hash(bytes); changed.semantic_geometry_sha256 = decoded.semantic;
    }
    const text = JSON.stringify(clone);
    return { mode, family:family.family, assetId:asset.id, manifest:text, manifestSha256:hash(text),
      parentManifestSha256:family.manifest.sha256, originalManifestHashes:pins.families.map(f => f.manifest.sha256),
      parentManifest:family.manifest, canonicalManifest:canonical.manifest, originalGlb:pin, editableSource:source.source,
      artifactUrl:pin.url, bytes, originalGlbSha256:hash(original), changedGlbSha256:bytes.length ? hash(bytes) : null };
  });
}

/** Check the original official seal plus actual native bytes and the isolated new inputs. */
export function verifyNativeNegativeInputs(root) {
  root = resolve(root);
  const targets = ['tests/miniature-carbon-native-negative.spec.ts',
    'tests/fixtures/miniature-preview/carbon-native-negative.mjs',
    'tests/fixtures/miniature-preview/carbon-native-negative.d.mts'];
  const manifestPath = 'tests/fixtures/miniature-preview/carbon-native-negative-inputs.json';
  const manifestBytes = readFileSync(resolve(root,manifestPath)), isolated = JSON.parse(manifestBytes);
  assert.equal(isolated.version,1); assert.equal(isolated.kind,'isolated-native-negative-inputs');
  assert.deepEqual(isolated.inputs.map(p => p.path),targets,'closed isolated input list');
  const checked = pin => {
    assert(Number.isSafeInteger(pin.bytes) && pin.bytes > 0 && /^[a-f0-9]{64}$/.test(pin.sha256),'valid input pin');
    const file = resolve(root,pin.path), rel = relative(root,file);
    assert(!rel.startsWith('..') && !isAbsolute(rel),'input path');
    const bytes = readFileSync(file);
    assert.equal(bytes.length,pin.bytes,pin.path+' bytes'); assert.equal(hash(bytes),pin.sha256,pin.path+' SHA-256');
    return {path:pin.path,bytes:bytes.length,sha256:hash(bytes)};
  };
  const original = verifyCarbonInputs(root);
  const indexPath = 'assets/source/steelmaking/miniature/carbon/delivery/native-delivery-index.json';
  const indexBytes = readFileSync(resolve(root,indexPath));
  assert.equal(hash(indexBytes),'6bbbc58e7a6161c721082df27303c295f5171584985a23490db19bedeb49a94d');
  const index = JSON.parse(indexBytes), native = new Map();
  for (const pin of [...index.families.flatMap(f => [f.canonical,f.manifest]),...index.assets.flatMap(a => [a.source,...a.lods])]) {
    const receipt = checked(pin);
    if (native.has(pin.path)) assert.deepEqual(native.get(pin.path),receipt);
    native.set(pin.path,receipt);
  }
  return {original,isolated:isolated.inputs.map(checked),
    isolatedManifest:{path:manifestPath,bytes:manifestBytes.length,sha256:hash(manifestBytes)},
    nativeIndex:{path:indexPath,bytes:indexBytes.length,sha256:hash(indexBytes)},native:[...native.values()]};
}
