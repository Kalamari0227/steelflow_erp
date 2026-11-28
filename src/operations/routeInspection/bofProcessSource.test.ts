import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { POST_BF_SOURCES, POST_BF_SOURCE_KEYS } from './postBFRecordSources';
import type { PostBFSourceTexts } from './postBFRecordSources';
import { readBofProcessSource } from './bofProcessSource';

afterEach(() => vi.unstubAllGlobals());
function fixture() {
  vi.stubGlobal('crypto', webcrypto);
  const read = (key: keyof PostBFSourceTexts) => readFileSync(POST_BF_SOURCES[key].path, 'utf8');
  const [stock, operations, recipe, mechanics, upstream, manifest, layout, transport, travel, replay] = POST_BF_SOURCE_KEYS.map(read);
  if (!stock || !operations || !recipe || !mechanics || !upstream || !manifest || !layout || !transport || !travel || !replay) throw new Error('Actual original source texts required');
  return { texts: { stock, operations, recipe, mechanics, upstream, manifest, layout, transport, travel, replay }, topology: readFileSync('shared/miniature-route-topology.json', 'utf8') };
}
it('binds the original BOF transformation and keeps the next LF physical gap pending', async () => {
  const f = fixture(), source = await readBofProcessSource(f.texts, f.topology, 'slab');
  expect(source.duration_ms).toBe(6000); expect(source.input_form).toBe('HOT_METAL'); expect(source.output_form).toBe('LIQUID_STEEL');
  expect(source.next_equipment).toBe('LF-A'); expect(source.lf_physical_handoff).toBe('PENDING');
  expect(source.transition_id).toBe('slab:process:transition:003');
});
it('refuses source tampering, foreign topology and products without the confirmed BOF route', async () => {
  const f = fixture();
  await expect(readBofProcessSource({ ...f.texts, operations: f.texts.operations + ' ' }, f.topology, 'slab')).rejects.toThrow('SHA-256');
  await expect(readBofProcessSource(f.texts, f.topology + ' ', 'slab')).rejects.toThrow('SHA-256');
  await expect(readBofProcessSource(f.texts, f.topology, 'foreign-product')).rejects.toThrow('선택 제품');
});
