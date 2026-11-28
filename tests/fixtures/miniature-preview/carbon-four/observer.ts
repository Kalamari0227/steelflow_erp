import { Box3, Frustum, Matrix4, Mesh, Vector3 } from 'three';
import type { Camera, PerspectiveCamera, WebGLRenderer } from 'three';
import type { FourLoaded } from './source';
import type { FourCase } from './schema';
import type { FourAngle, FourFrame, FourMode } from './contract';
import { bodyCollisions } from './collision';
import type { CycleProof } from './collision';
import { measureContacts } from './geometry';
import { FOUR_MANIFEST_SHA256 } from './pin';
export interface ObserveInput {
  readonly cycleProof: CycleProof;
  readonly asset: FourCase;
  readonly sample: FourLoaded;
  readonly equipment: FourLoaded;
  readonly camera: PerspectiveCamera;
  readonly renderer: WebGLRenderer;
  readonly sequence: number;
  readonly renderSequence: number;
  readonly generation: number;
  readonly lod: number;
  readonly angle: FourAngle;
  readonly mode: FourMode;
  readonly elapsed: number;
  readonly selectedPart: string;
}
function visibility(
  source: FourLoaded,
  camera: Camera,
  width: number,
  height: number,
) {
  const frustum = new Frustum().setFromProjectionMatrix(
    new Matrix4().multiplyMatrices(
      camera.projectionMatrix,
      camera.matrixWorldInverse,
    ),
  );
  return Array.from(source.ids).flatMap(([id, node]) => {
    if (!(node instanceof Mesh)) return [];
    const box = new Box3().setFromObject(node),
      inFrustum = frustum.intersectsBox(box),
      pixels: number[][] = [];
    for (const x of [box.min.x, box.max.x])
      for (const y of [box.min.y, box.max.y])
        for (const z of [box.min.z, box.max.z]) {
          const p = new Vector3(x, y, z).project(camera);
          pixels.push([((p.x + 1) * width) / 2, ((1 - p.y) * height) / 2]);
        }
    const positions = node.geometry.getAttribute('position'),
      triangles = (node.geometry.index?.count ?? positions.count) / 3;
    let visible = true;
    for (
      let parent: import('three').Object3D | null = node;
      parent;
      parent = parent.parent
    )
      visible &&= parent.visible;
    return [
      {
        id,
        visible,
        inFrustum,
        pixelBounds: [
          Math.min(...pixels.map((p) => p[0] ?? 0)),
          Math.min(...pixels.map((p) => p[1] ?? 0)),
          Math.max(...pixels.map((p) => p[0] ?? 0)),
          Math.max(...pixels.map((p) => p[1] ?? 0)),
        ],
        triangles,
      },
    ];
  });
}
export function observe(input: ObserveInput): FourFrame {
  const { asset, sample, equipment, camera, renderer } = input,
    nativeFrame = 1 + input.elapsed * 24;
  const contacts = measureContacts(asset, sample.ids, nativeFrame);
  const matrices = Object.fromEntries(
    Array.from(sample.ids, ([id, node]) => [id, node.matrixWorld.toArray()]),
  );
  const visible = visibility(
    sample,
    camera,
    renderer.domElement.clientWidth,
    renderer.domElement.clientHeight,
  );
  const stockIds = new Set(asset.contacts.map((c) => c.stock));
  return {
    sequence: input.sequence,
    renderSequence: input.renderSequence,
    performanceNow: performance.now(),
    timeOrigin: performance.timeOrigin,
    generation: input.generation,
    asset: asset.slug,
    selectionId: asset.id,
    lod: input.lod,
    angle: input.angle,
    mode: input.mode,
    elapsedSeconds: input.elapsed,
    nativeFrame,
    cycleProof: input.cycleProof,
    collisions: bodyCollisions(asset, sample.ids, nativeFrame).collisions,
    identity: {
      originalSourceSha256: asset.originalSourceSha256,
      bindingSha256: asset.bindingSha256,
      sourceSha256: asset.sourceSha256,
      candidateSha256: asset.candidateSha256,
      manifestSha256: FOUR_MANIFEST_SHA256,
      equipment: { sha256: equipment.pin.sha256, bytes: equipment.pin.bytes },
      sample: { sha256: sample.pin.sha256, bytes: sample.pin.bytes },
    },
    clip: {
      name: sample.clip.name,
      duration: sample.clip.duration,
      tracks: sample.clip.tracks.map((t) => t.name),
    },
    matrices,
    materials: Array.from(sample.materials, ([id, m]) => ({
      id,
      color: m.color.toArray(),
      metalness: m.metalness,
      roughness: m.roughness,
    })),
    contacts,
    machineTriangles: visible
      .filter((v) => !stockIds.has(v.id) && v.visible && v.inFrustum)
      .reduce((n, v) => n + v.triangles, 0),
    stockTriangles: visible
      .filter((v) => stockIds.has(v.id) && v.visible && v.inFrustum)
      .reduce((n, v) => n + v.triangles, 0),
    selectedPart: input.selectedPart,
    visibility: visible,
    camera: {
      world: camera.matrixWorld.toArray(),
      projection: camera.projectionMatrix.toArray(),
      viewport: [
        renderer.domElement.clientWidth,
        renderer.domElement.clientHeight,
      ],
    },
    renderer: {
      calls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      contextLost: renderer.getContext().isContextLost(),
    },
  };
}
