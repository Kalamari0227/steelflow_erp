import { expect } from '@playwright/test';
import type { CandidateAsset, CandidateInspection } from '../fixtures/miniature-preview/alloy-candidate/viewer';
import { inspectionOwners } from '../fixtures/miniature-preview/alloy-candidate/family-inspection';

/** Static section evidence never grants loaded contact or operational acceptance. */
export function assertSectionInspection(asset: CandidateAsset, inspection: CandidateInspection) {
  for (const lod of inspection.lods) {
    const section = lod.sectionInspection;
    if (!inspectionOwners.includes(asset.owner)) { expect(section).toBeNull(); continue; }
    if (!asset.cutaway || !section) throw new Error('Authored family section evidence missing: ' + asset.owner);
    expect(section.matchedSupport.semanticId).toBe(asset.support.surface_node);
    expect(section.matchedSupport.count).toBe(1);
    expect(section.matchedSupport.nearestTriangle.distanceM).toBeLessThanOrEqual(.01);
    expect(section.triangles).toBe(lod.triangles);
    expect(section.meshCount).toBe(lod.meshCount);
    expect(Object.values(section.restoration).every(Boolean)).toBe(true);
    expect(section.authoredCutaway.hidden.map(n => n.semanticId)).toEqual(asset.cutaway.roof_node_ids);
    expect(section.media.map(m => m.frame)).toEqual(['normal-assembly-before', 'normal-close', 'section-close', 'normal-assembly-restored']);
    expect(section.pixelStatus).toBe('captured_pending_visual_review');
    for (const frame of section.media) {
      expect(frame.pixels?.width).toBe(960); expect(frame.pixels?.height).toBe(712);
      expect(frame.pixels?.image.startsWith('data:image/jpeg;base64,')).toBe(true);
      expect(frame.pixels?.rgbaSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(frame.camera.matrixWorld).toHaveLength(16);
      expect([...frame.hiddenSemanticIds].sort()).toEqual(frame.frame === 'section-close' ? [...asset.cutaway.roof_node_ids].sort() : []);
    }
    const first = section.media[0], last = section.media[3];
    expect(first?.visibleMeshCount).toBe(lod.meshCount);
    expect(first?.inFrustumMeshCount).toBe(lod.meshCount);
    expect(last?.visibleMeshCount).toBe(lod.meshCount);
    expect(last?.pixels?.rgbaSha256).toBe(first?.pixels?.rgbaSha256);
    if (asset.owner === 'TI-CR-05' || asset.owner === 'TI-SHEET-05') {
      expect(section.geometryStatus).toBe('blocked');
      expect(section.section.declaredSupportPoint.visibleAtPoint).toBe(false);
      expect(section.section.declaredSupportPoint.firstHit?.semanticId).toBe('vaf_coil_locator');
    } else {
      expect(section.geometryStatus).toBe('target_triangle_visible');
      expect(section.section.declaredSupportPoint.visibleAtPoint).toBe(true);
      expect(section.section.declaredSupportPoint.firstHit?.semanticId).toBe(asset.support.surface_node);
    }
    expect(section.operationalAcceptance).toBe(false);
    expect(section.materialContact).toBeNull(); expect(section.motionObserved).toBe(false);
  }
}
