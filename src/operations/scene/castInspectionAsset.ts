import { z } from 'zod';
import { Box3, LoadingManager, Mesh, Object3D, PropertyBinding, Texture, Vector3 } from 'three';
import type { AnimationClip } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';

const finite = z.number().finite();
export const CAST_CONTACT_TOLERANCE_M = 1e-6;
const CommonReportSchema = z.object({
  schema: z.literal('steelflow.cast-approach.v1'),
  assetSha256: z.string().regex(/^[a-fA-F0-9]{64}$/).transform(value => value.toLowerCase()),
  station: z.literal('CAST-SLAB'),
  worldFromR4M: z.tuple([z.literal(530), z.literal(0), z.literal(10)]),
  scope: z.string().min(1).optional(),
});
const ObstructionSchema = z.object({ moving: z.string().min(1), fixed: z.string().min(1), pointWorldM: z.tuple([finite, finite, finite]) })
  .refine(value => value.moving !== value.fixed, '서로 다른 메시 두 개가 필요합니다.');
export const CastApproachReportSchema = z.discriminatedUnion('status', [
  CommonReportSchema.extend({ status: z.literal('blocked'), clip: z.null(), travelM: z.literal(0), obstruction: ObstructionSchema }),
  CommonReportSchema.extend({ status: z.literal('verified-local'), clip: z.literal('CAST_APPROACH_RETURN'), travelM: finite.positive(), obstruction: z.null() }),
]).readonly();
export type CastApproachReport = z.infer<typeof CastApproachReportSchema>;
export type CastInspectionAsset = {
  readonly report: CastApproachReport;
  readonly gltf: GLTF;
  readonly clip: AnimationClip | null;
  readonly meshCount: number;
  readonly contact: { readonly moving: Mesh; readonly fixed: Mesh; readonly point: Vector3; readonly bounds: Box3 } | null;
  readonly motionNodes: readonly Object3D[];
};
export class CastInspectionError extends Error {}

export function originalCastName(node: Object3D): string {
  const original: unknown = node.userData['name'];
  return typeof original === 'string' ? original : '';
}

const LocalResourcesSchema = z.object({
  buffers: z.array(z.object({ uri: z.string().optional() })).optional(),
  images: z.array(z.object({ uri: z.string().optional() })).optional(),
});

export function inspectGlbResources(bytes: ArrayBuffer): void {
  const header = new DataView(bytes);
  if (bytes.byteLength < 20 || header.getUint32(0, true) !== 0x46546c67 || header.getUint32(4, true) !== 2 || header.getUint32(8, true) !== bytes.byteLength) {
    throw new CastInspectionError('유효한 GLB 2.0 파일이 필요합니다.');
  }
  const jsonLength = header.getUint32(12, true);
  if (header.getUint32(16, true) !== 0x4e4f534a || jsonLength > bytes.byteLength - 20) throw new CastInspectionError('GLB JSON 구간이 손상되었습니다.');
  const json = LocalResourcesSchema.parse(JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, jsonLength))));
  if ([...(json.buffers ?? []), ...(json.images ?? [])].some(resource => resource.uri !== undefined && !resource.uri.startsWith('data:'))) {
    throw new CastInspectionError('외부 파일을 참조하는 GLB입니다. 자체 포함 GLB를 선택하세요.');
  }
}

export async function loadCastInspection(bytes: ArrayBuffer, reportInput: unknown): Promise<CastInspectionAsset> {
  const parsed = CastApproachReportSchema.safeParse(reportInput);
  if (!parsed.success) throw new CastInspectionError('보고서 v1 형식·좌표·수치를 확인하세요.');
  const report = parsed.data;
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
  if (digest !== report.assetSha256) throw new CastInspectionError('SHA-256 불일치: GLB와 보고서가 같은 생성본인지 확인하세요.');
  inspectGlbResources(bytes);
  const manager = new LoadingManager();
  manager.setURLModifier(url => {
    if (!url.startsWith('blob:') && !url.startsWith('data:')) throw new CastInspectionError('외부 자산 요청은 허용되지 않습니다.');
    return url;
  });
  const gltf = await new GLTFLoader(manager).parseAsync(bytes, '');
  let meshCount = 0;
  gltf.scene.traverse(node => { if (node instanceof Mesh && node.geometry.getAttribute('position')?.count) meshCount += 1; });
  const bounds = new Box3().setFromObject(gltf.scene, true);
  if (!meshCount || bounds.isEmpty() || ![...bounds.min.toArray(), ...bounds.max.toArray()].every(Number.isFinite) || bounds.getSize(new Vector3()).length() === 0) {
    disposeCastModel(gltf.scene);
    throw new CastInspectionError('표시할 실제 메시가 없습니다.');
  }
  try {
    const contact = report.obstruction ? resolveContact(gltf, report) : null;
    const candidates = gltf.animations.filter(candidate => candidate.name === report.clip);
    const clip = report.status === 'verified-local' && candidates.length === 1 ? candidates[0] ?? null : null;
    const motionNodes = new Set<Object3D>();
    if (contact) { motionNodes.add(contact.moving); motionNodes.add(contact.fixed); }
    if (report.status === 'verified-local') {
      if (!clip || !(clip.duration > 0) || !Number.isFinite(clip.duration) || !clip.tracks.length || !clip.validate()) {
        throw new CastInspectionError('보고서의 유효한 CAST_APPROACH_RETURN 클립이 실제 GLB에 없습니다.');
      }
      for (const track of clip.tracks) {
        const target = PropertyBinding.findNode(gltf.scene, PropertyBinding.parseTrackName(track.name).nodeName);
        if (!(target instanceof Object3D) || !originalCastName(target)) throw new CastInspectionError('클립의 원본 대상 노드를 확인할 수 없습니다.');
        motionNodes.add(target);
      }
    }
    return { report, gltf, clip, meshCount, contact, motionNodes: [...motionNodes] };
  } catch (reason) {
    disposeCastModel(gltf.scene);
    throw reason;
  }
}

function resolveContact(gltf: GLTF, report: CastApproachReport): NonNullable<CastInspectionAsset['contact']> {
  const obstruction = report.obstruction;
  if (!obstruction) throw new CastInspectionError('차단 보고서에 접점이 없습니다.');
  const meshes: Mesh[] = [];
  gltf.scene.traverse(node => { if (node instanceof Mesh) meshes.push(node); });
  const moving = meshes.filter(node => originalCastName(node) === obstruction.moving);
  const fixed = meshes.filter(node => originalCastName(node) === obstruction.fixed);
  const movingMesh = moving[0], fixedMesh = fixed[0];
  if (moving.length !== 1 || fixed.length !== 1 || !movingMesh || !fixedMesh || movingMesh === fixedMesh) throw new CastInspectionError('원본 이름으로 서로 다른 실제 간섭 메시 두 개를 찾을 수 없습니다.');
  gltf.scene.updateMatrixWorld(true);
  const offset = new Vector3(...report.worldFromR4M), point = new Vector3(...obstruction.pointWorldM);
  const movingBounds = new Box3().setFromObject(movingMesh, true).translate(offset);
  const fixedBounds = new Box3().setFromObject(fixedMesh, true).translate(offset);
  if (![movingBounds, fixedBounds].every(box => box.clone().expandByScalar(CAST_CONTACT_TOLERANCE_M).containsPoint(point))) {
    throw new CastInspectionError('접점이 두 실제 메시의 월드 경계 안에 없습니다. R4 이동 중복·좌표를 확인하세요.');
  }
  return { moving: movingMesh, fixed: fixedMesh, point, bounds: movingBounds.union(fixedBounds) };
}

export function disposeCastModel(root: Object3D): void {
  root.traverse(node => {
    if (!(node instanceof Mesh)) return;
    node.geometry.dispose();
    for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
      for (const value of Object.values(material)) if (value instanceof Texture) value.dispose();
      material.dispose();
    }
  });
}
