import { Mesh } from 'three';
import type { Object3D } from 'three';
import type { G08NativeAnchorBinding } from './castStrandG08NativeAnchor';
import type { G08NativeSourceRole } from './castStrandG08NativeMount';
import type { CastStrandReceiverGuideHardware } from './castStrandReceiverGuideHardware';
import { CastStrandGeometryError } from './castStrandDesign';

// Exact roles approved in anchor-native/CONTRACT.md. Current original buffers and hierarchy still require independent native-body authentication.
export const G08_NATIVE_SOURCE_ROLES: Readonly<Record<string, G08NativeSourceRole>> = Object.freeze({
  'arc_frame_top_mount_-10550000000000002': 'upper-frame', 'arc_frame_top_mount_10550000000000002': 'upper-frame',
  'arc_roll_0_1_bearing_-098': 'bearing-housing', 'arc_roll_0_1_bearing_098': 'bearing-housing',
  'casting_tower_-26_-135': 'structural-boss', 'casting_tower_-26_135': 'structural-boss',
});
export function bindCastStrandG08Native(sourceRoot: Object3D, guide: CastStrandReceiverGuideHardware): G08NativeAnchorBinding {
  const digest: unknown = sourceRoot.userData.sourceSha256;
  if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest) || !sourceRoot.parent || !guide.group.parent) throw new CastStrandGeometryError('Mounted SHA-authenticated original CAST root and same actual guide required');
  const sources = Object.keys(G08_NATIVE_SOURCE_ROLES).map(semantic => {
    const candidates: Mesh[] = []; sourceRoot.traverse(node => { if (node instanceof Mesh && node.name === semantic) candidates.push(node); });
    const mesh = candidates[0]; if (!mesh || candidates.length !== 1) throw new CastStrandGeometryError(`Unique actual native source required: ${semantic}`);
    return { semantic, mesh };
  });
  return { sourceRoot, sources, asset_sha256: digest, oldCaps: { root: guide.group, sources: guide.actuators.map(row => ({ semantic: row.cap.name, mesh: row.cap })) } };
}
