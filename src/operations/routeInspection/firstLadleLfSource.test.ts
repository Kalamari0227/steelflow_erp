import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { readFirstLadleLfSource } from './firstLadleLfSource';

afterEach(() => vi.unstubAllGlobals());
it('pins the actual LF original and keeps the source topology gap distinct from local docking', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const topology = readFileSync('shared/miniature-route-topology.json', 'utf8'), manifest = readFileSync('public/assets/steelworks/steelmaking/manifest.json', 'utf8');
  const source = await readFirstLadleLfSource(topology, manifest, 'slab');
  expect(source.position_m).toEqual([230.5, 0, 10]);
  expect(source.path).toBe('public/assets/steelworks/steelmaking/LF-A-lod0.glb');
  expect(source.sha256).toBe('15bd4f0754cc0c92282919a9ccfae07729147be5880afa4a0e31a6937abf4423');
  expect(source.source_route_status).toBe('gap');
  await expect(readFirstLadleLfSource(topology + ' ', manifest, 'slab')).rejects.toThrow('SHA-256');
  await expect(readFirstLadleLfSource(topology, manifest + ' ', 'slab')).rejects.toThrow('SHA-256');
  await expect(readFirstLadleLfSource(topology, manifest, 'foreign')).rejects.toThrow('LF');
});
