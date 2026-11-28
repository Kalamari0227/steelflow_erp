import { afterEach, describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readTransferArtifact, transferTextSha } from './chargeTransferSource';

afterEach(() => vi.unstubAllGlobals());
describe('optional authored transfer source loading', () => {
  it('refuses missing source before requesting baseline or inventing geometry', async () => {
    const baseline = vi.fn(async () => '{}');
    await expect(readTransferArtifact(undefined, baseline)).rejects.toMatchObject({ code: 'missing' });
    expect(baseline).not.toHaveBeenCalled();
    await expect(readTransferArtifact(async () => '{}', undefined)).rejects.toMatchObject({ code: 'missing' });
  });
  it('hashes exact submitted UTF8 bytes including whitespace', async () => {
    vi.stubGlobal('crypto', webcrypto);
    const original = await transferTextSha('한글\n'), changed = await transferTextSha('한글');
    expect(original).toMatch(/^[a-f0-9]{64}$/);
    expect(original).not.toBe(changed);
    await expect(readTransferArtifact(async () => '한글\n', async () => '{}')).rejects.toMatchObject({ code: 'stale' });
  });
  it('propagates failed real reads without substituting a sample', async () => {
    await expect(readTransferArtifact(async () => { throw new Error('source unavailable'); }, async () => '{}')).rejects.toThrow('source unavailable');
  });
  it.each(['stage', 'triangle', 'hardware', 'original_gap'])('rejects substituted %s bytes through the normal source loader', async kind => {
    vi.stubGlobal('crypto', webcrypto);
    const text = readFileSync('shared/miniature-charge-bypass.json', 'utf8'), raw = JSON.parse(text);
    if (kind === 'stage') raw.occurrences[0].from_stage_id = 'wrong-product';
    if (kind === 'triangle') raw.gate_scenarios[1].source_triangle_ids = [99999];
    if (kind === 'hardware') raw.geometry[0].position_m[0] += 10;
    if (kind === 'original_gap') delete raw.baseline.terminal_gap_m;
    await expect(readTransferArtifact(async () => JSON.stringify(raw), async () => readFileSync('shared/miniature-route-topology.json', 'utf8'))).rejects.toMatchObject({ code: 'stale' });
  });
});
