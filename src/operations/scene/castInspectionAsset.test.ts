// @vitest-environment node
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CastApproachReportSchema, disposeCastModel, inspectGlbResources, loadCastInspection } from './castInspectionAsset';
import { CastPlayback } from './castPlayback';

// Transport fixture only: a triangle and one translation track, never station evidence.
function transportGlb(clipName = 'CAST_APPROACH_RETURN', uri?: string): ArrayBuffer {
  const binary = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 1, 0]);
  const json = JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 1] }],
    nodes: [{ name: 'transport:moving.frame', mesh: 0 }, { name: 'transport:fixed.frame', mesh: 0, translation: [.2, 0, 0] }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: binary.byteLength, ...(uri ? { uri } : {}) }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 8 }, { buffer: 0, byteOffset: 44, byteLength: 24 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 2, type: 'SCALAR', min: [0], max: [1] }, { bufferView: 2, componentType: 5126, count: 2, type: 'VEC3' }],
    animations: [{ name: clipName, samplers: [{ input: 1, output: 2 }], channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }] }],
  });
  const encoded = new TextEncoder().encode(json), paddedLength = Math.ceil(encoded.length / 4) * 4;
  const bytes = new ArrayBuffer(28 + paddedLength + binary.byteLength), view = new DataView(bytes);
  view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, bytes.byteLength, true);
  view.setUint32(12, paddedLength, true); view.setUint32(16, 0x4e4f534a, true);
  new Uint8Array(bytes, 20, paddedLength).fill(32); new Uint8Array(bytes, 20, encoded.length).set(encoded);
  view.setUint32(20 + paddedLength, binary.byteLength, true); view.setUint32(24 + paddedLength, 0x004e4942, true);
  new Uint8Array(bytes, 28 + paddedLength).set(new Uint8Array(binary.buffer));
  return bytes;
}
const glb = transportGlb();
const report = {
  schema: 'steelflow.cast-approach.v1', assetSha256: createHash('sha256').update(new Uint8Array(glb)).digest('hex'),
  station: 'CAST-SLAB', worldFromR4M: [530, 0, 10], status: 'blocked', clip: null, travelM: 0,
  obstruction: { moving: 'transport:moving.frame', fixed: 'transport:fixed.frame', pointWorldM: [530.25, .25, 10] },
};

describe('local CAST-SLAB artifact boundary', () => {
  it.each([
    { station: 'CAST-BLOOM' }, { schema: 'steelflow.cast-approach.v0' }, { worldFromR4M: [530, 10, 0] },
    { assetSha256: 'invalid' }, { travelM: -1 }, { travelM: Infinity },
    { obstruction: { moving: 'a', fixed: 'b', pointWorldM: [1, 2, NaN] } }, { clip: 'invented' },
    { obstruction: null }, { travelM: 1 }, { clip: 'CAST_APPROACH_RETURN' },
    { status: 'verified-local', obstruction: null, travelM: 0, clip: 'CAST_APPROACH_RETURN' },
    { status: 'verified-local', travelM: 1, clip: 'CAST_APPROACH_RETURN' },
    { status: 'verified-local', obstruction: null, travelM: 1, clip: null },
  ])('rejects incompatible report fields: %j', override => {
    expect(CastApproachReportSchema.safeParse({ ...report, ...override }).success).toBe(false);
  });
  it('rejects a GLB that is not bound to the report digest', async () => {
    await expect(loadCastInspection(glb, { ...report, assetSha256: '0'.repeat(64) })).rejects.toThrow('SHA-256');
  });
  it('rejects external resource paths before the GLTF loader can request them', () => {
    expect(() => inspectGlbResources(transportGlb('unused', 'https://example.invalid/source.bin'))).toThrow('외부 파일');
  });
  it('keeps blocked source in native rest even when its GLB contains the named clip', async () => {
    const loaded = await loadCastInspection(glb, report);
    try {
      expect(loaded.clip).toBeNull();
      expect(loaded.gltf.scene.children[0]?.position.toArray()).toEqual([0, 0, 0]);
      expect(loaded.meshCount).toBe(2);
    } finally { disposeCastModel(loaded.gltf.scene); }
  });
  it('exposes only the actual named animation for a verified-local report', async () => {
    const loaded = await loadCastInspection(glb, { ...report, status: 'verified-local', clip: 'CAST_APPROACH_RETURN', obstruction: null, travelM: 1 });
    try { expect(loaded.clip).toMatchObject({ name: 'CAST_APPROACH_RETURN', duration: 1 }); }
    finally { disposeCastModel(loaded.gltf.scene); }
  });
  it('rejects verified-local playback if the actual named clip is absent', async () => {
    await expect(loadCastInspection(glb, { ...report, status: 'verified-local', clip: 'OTHER', obstruction: null, travelM: 1 })).rejects.toThrow('형식');
    const other = transportGlb('OTHER');
    await expect(loadCastInspection(other, { ...report, assetSha256: createHash('sha256').update(new Uint8Array(other)).digest('hex'), status: 'verified-local', clip: 'CAST_APPROACH_RETURN', obstruction: null, travelM: 1 })).rejects.toThrow('실제 GLB');
  });
  it.each([
    { ...report.obstruction, moving: 'missing' },
    { ...report.obstruction, fixed: report.obstruction.moving },
    { ...report.obstruction, pointWorldM: [1060.25, .25, 20] },
    { ...report.obstruction, pointWorldM: [530.25, .25, 10.00002] },
    { ...report.obstruction, pointWorldM: [530.1, .25, 10] },
    { ...report.obstruction, pointWorldM: [531.1, .25, 10] },
  ])('rejects an absent pair or a contact outside either real mesh: %j', async obstruction => {
    await expect(loadCastInspection(glb, { ...report, obstruction })).rejects.toThrow();
  });
  it('seeks the real clip, resumes from its pose, plays once and retains the final pose', async () => {
    const loaded = await loadCastInspection(glb, { ...report, status: 'verified-local', clip: 'CAST_APPROACH_RETURN', obstruction: null, travelM: 1 });
    if (!loaded.clip) throw new Error('Expected native clip');
    const playback = new CastPlayback(loaded.gltf.scene, loaded.clip), target = loaded.motionNodes[0];
    try {
      expect(target?.position.y).toBe(0);
      playback.play(1000); playback.advance(1600);
      expect(target?.position.y).toBeCloseTo(.6);
      playback.pause(1850); playback.advance(9000);
      expect(target?.position.y).toBeCloseTo(.85);
      playback.play(9000); playback.advance(9500); playback.advance(15000);
      expect([playback.seconds, playback.playing, target?.position.y]).toEqual([1, false, 1]);
      playback.seek(.25); playback.play(20000); playback.advance(20250);
      expect(target?.position.y).toBeCloseTo(.5);
      playback.seek(1); playback.play(30000); playback.advance(30100);
      expect(target?.position.y).toBeCloseTo(.1);
    } finally { playback.dispose(); disposeCastModel(loaded.gltf.scene); }
  });
  it('uses the full live elapsed interval after a slow render instead of slowing the clip', async () => {
    const loaded = await loadCastInspection(glb, { ...report, status: 'verified-local', clip: 'CAST_APPROACH_RETURN', obstruction: null, travelM: 1 });
    if (!loaded.clip) throw new Error('Expected native clip');
    const playback = new CastPlayback(loaded.gltf.scene, loaded.clip);
    try {
      playback.play(100); playback.advance(850);
      expect(playback.seconds).toBe(.75);
      expect(loaded.motionNodes[0]?.position.y).toBeCloseTo(.75);
    } finally { playback.dispose(); disposeCastModel(loaded.gltf.scene); }
  });
});
