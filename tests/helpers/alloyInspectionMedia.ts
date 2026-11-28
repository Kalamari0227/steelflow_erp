import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import type { TestInfo } from '@playwright/test';
import type { CandidateInspection } from '../fixtures/miniature-preview/alloy-candidate/viewer';
import type { LegacyContract } from '../fixtures/miniature-preview/alloy-candidate/authored-motion';
import { posePhases } from '../fixtures/miniature-preview/alloy-candidate/authored-motion';

const budget = 56 * 1024 * 1024;
const written = new WeakMap<TestInfo, number>();
const sha = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
export async function recordAlloyInspection(info: TestInfo, name: string, inspection: CandidateInspection, remainingBytes = budget) {
  let bytesWritten = 0;
  async function store(file: string, data: string | Uint8Array) {
    const bytes = typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength;
    if ((written.get(info) ?? 0) + bytes > budget || bytesWritten + bytes > remainingBytes) throw new Error('Alloy evidence budget exhausted before write');
    const path = info.outputPath(file); await writeFile(path, data);
    written.set(info, (written.get(info) ?? 0) + bytes); bytesWritten += bytes;
    return { path, bytes, sha256: sha(data) };
  }
  function jpeg(image: string | null) {
    if (!image?.startsWith('data:image/jpeg;base64,')) throw new Error('Actual canvas JPEG missing');
    const bytes = Buffer.from(image.slice('data:image/jpeg;base64,'.length), 'base64');
    if (bytes.length > 1024 * 1024 || bytes.readUInt16BE(0) !== 0xffd8) throw new Error('Bounded actual JPEG required');
    return bytes;
  }
  const authoredClips = [], lods = [];
  for (const lod of inspection.lods) {
    const clips = [];
    for (const clip of lod.authoredMotion?.clips ?? []) {
      const media = { ...await store(`${name}-L${lod.level}-${clip.part.id}-authored.jpg`, jpeg(clip.image)), width: 1600, height: 744 };
      const { image: _image, ...record } = clip;
      clips.push({ ...record, media }); authoredClips.push({ level: lod.level, clip: clip.name, media });
    }
    const section = lod.sectionInspection;
    const sectionMedia = [];
    for (const frame of section?.media ?? []) {
      if (!frame.pixels) throw new Error('Actual section frame missing');
      const { image, ...pixels } = frame.pixels;
      const file = await store(name + '-L' + lod.level + '-' + frame.frame + '.jpg', jpeg(image));
      sectionMedia.push({ ...frame, pixels: { ...pixels, media: file } });
    }
    lods.push({ ...lod, sectionInspection: section ? { ...section, media: sectionMedia } : null, authoredMotion: lod.authoredMotion ? { ...lod.authoredMotion, clips } : null });
  }
  const sheet = { ...await store(`${name}.jpg`, jpeg(inspection.image)), width: 960, height: 744 };
  const { image: _image, ...record } = inspection;
  const json = JSON.stringify({ ...record, lods });
  if (Buffer.byteLength(json) > 4 * 1024 * 1024) throw new Error('Bounded per-owner matrix evidence required');
  const measurements = await store(`${name}.json`, json);
  return { sheet, measurements, authoredClips, bytesWritten };
}

/** Source-motion assertions are deliberately independent of loaded full-cycle acceptance. */
export function assertAuthoredInspection(inspection: CandidateInspection, contract: LegacyContract | undefined, manifestSha256: string) {
  for (const lod of inspection.lods) {
    expect(lod.fullCycleObserved).toBe(false);
    expect(lod.hardwareStateActivationObserved).toBe(false);
    if (!contract) {
      expect(lod.motionObserved).toBe(false); expect(lod.authoredMotion).toBeNull();
      expect(lod.heldPose).toBe('unchanged_last_supported_decoded_pose');
      continue;
    }
    expect(lod.authoredMotion?.manifest?.sha256).toBe(manifestSha256);
    expect(lod.motionObserved).toBe(true);
    expect(lod.authoredMotion?.decodedRestRestoreDrift).toBeLessThan(2e-5);
    const clips = lod.authoredMotion?.clips ?? [];
    expect(clips.map(c => c.name).sort()).toEqual(contract.moving_parts.map(p => p.binding.clip_id).sort());
    for (const clip of clips) {
      expect(clip.part).toEqual(contract.moving_parts.find(p => p.binding.clip_id === clip.name));
      expect(clip.rangeMatches).toBe(true); expect(clip.authoredMotionObserved).toBe(true);
      expect(clip.unrelatedLocalDrift).toBeLessThan(2e-5);
      expect(clip.resetDrift).toBeLessThan(2e-5); expect(clip.stopRestoreDrift).toBeLessThan(2e-5);
      expect(clip.snapshots.map(s => s.phase)).toEqual(posePhases);
      expect(clip.snapshots.every(s => s.sourceKeyframe && clip.keyTimes.includes(s.timeS))).toBe(true);
      expect(clip.snapshots.filter(s => s.phase === 'held_end').map(s => s.holdDrift)).toEqual([0]);
      if (clip.part.function === 'electrode_lift') {
        expect(clip.nonMonotonic).toBe(true);
        expect(clip.snapshots[2]?.nodes.find(n => n.node_id === clip.part.node_id)?.position).toEqual(clip.snapshots[3]?.nodes.find(n => n.node_id === clip.part.node_id)?.position);
        const start = clip.rangeSamples[0]?.scalarAlongDeclaredSignedAxis ?? Infinity, end = clip.rangeSamples.at(-1)?.scalarAlongDeclaredSignedAxis ?? Infinity;
        expect(Math.abs(start - end)).toBeLessThan(2e-5);
      }
      const views = clip.snapshots.map(s => s.visual?.views ?? []);
      for (const phase of views) { expect(phase.map(v => v.direction)).toEqual(['front', 'side', 'rear']); expect(phase.every(v => v.visiblePixels > 0)).toBe(true); }
      expect(views[1]?.some(v => v.changedFromSourceStartPixels > 0)).toBe(true);
      expect(views[2]?.map(v => v.imageSha256)).toEqual(views[3]?.map(v => v.imageSha256));
      expect(views[0]?.map(v => v.imageSha256)).toEqual(views[4]?.map(v => v.imageSha256));
      for (const fixed of clip.fixedParts) { expect(fixed.maxLocalDrift).toBeLessThan(2e-5); expect(fixed.independentClip).toBe(false); expect(fixed.stateActivationObserved).toBe(false); }
    }
  }
}
