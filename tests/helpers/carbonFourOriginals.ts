import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  QA_ORACLE_PATH,
  QA_ORACLE_SHA256,
  QA_REQUIRED_RAW_RUN_ID,
} from './carbonFourOraclePin';
import { Matrix4, Quaternion, Vector3, Triangle } from 'three';

export const FOUR_NAMES = [
  'plate-ultrasonic',
  'plate-marking',
  'plate-gas-cut',
  'wire-shears',
] as const;
export type FourName = (typeof FOUR_NAMES)[number];
export const digest = (value: Uint8Array | string) =>
  createHash('sha256').update(value).digest('hex');
/** Shortest-arc SLERP on S3, evaluated independently with a tangent basis.
 * GLB keys are float32 approximations of unit rotations. Normalize endpoints
 * before the dot product so roundoff above one cannot freeze a real small turn.
 * No Three interpolation method, frame rounding or relaxed tolerance is used.
 */
export function interpolateSourceRotation(
  left: readonly number[],
  right: readonly number[],
  alpha: number,
): number[] {
  const unit = (q: readonly number[]) => {
    const norm = Math.hypot(...q);
    requireFour(
      q.length === 4 && Number.isFinite(norm) && norm > 0,
      'source_rotation',
      q,
    );
    return q.map((v) => v / norm);
  };
  const a = unit(left);
  let b = unit(right),
    dot = a.reduce((sum, v, i) => sum + v * b[i]!, 0);
  if (dot < 0) {
    b = b.map((v) => -v);
    dot = -dot;
  }
  const tangent = b.map((v, i) => v - dot * a[i]!),
    length = Math.hypot(...tangent);
  if (length === 0) return a;
  const theta = Math.atan2(length, dot);
  return unit(
    a.map(
      (v, i) =>
        v * Math.cos(alpha * theta) +
        (tangent[i]! * Math.sin(alpha * theta)) / length,
    ),
  );
}
export function requireFour(
  ok: unknown,
  code: string,
  detail: unknown,
): asserts ok {
  if (!ok) throw new Error(`four:${code}: ${JSON.stringify(detail)}`);
}
export type FilePin = {
  sha256: string;
  bytes: number;
  path: string;
  currentOriginalInodePath: string;
  requiredRaw?: boolean;
  rawRunId?: string;
  originalProvenance?: Record<string, string>;
};
export type SourceContacts = {
  samples: {
    authoring_frame: number;
    supports: {
      id: string;
      surface_node_id: string;
      stock_node_id: string;
      point_surface_local_m: number[];
    }[];
    work_contacts: {
      tool_node_id: string;
      stock_node_id: string;
      tip_tool_local_m: number[];
      frames: number[];
    }[];
  }[];
};
type Candidate = {
  id: string;
  requirement_id: string;
  native_source: { sha256: string };
  lods: {
    level: number;
    outputs: Record<
      'sample' | 'equipment',
      { sha256: string; bytes: number; semantic_ids: string[] }
    >;
    identity: {
      nodes: Record<string, { parent_id: string | null }>;
      parts: { id: string; motion: string; axis_project: number[] }[];
      socket_ids: string[];
      material_ids: string[];
    };
  }[];
};
type CasePin = {
  name: FourName;
  requirement: string;
  sourceCase: FilePin;
  editableSource: FilePin;
  binding: FilePin;
  motion: FilePin;
  fourViews: FilePin;
  glbs: { new: FilePin }[];
  lods: { level: number; contacts: FilePin }[];
};
type Manifest = { cases: CasePin[] };
type Accessor = {
  bufferView: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: string;
  sparse?: unknown;
  normalized?: boolean;
};
type Node = {
  name?: string;
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
  children?: number[];
  mesh?: number;
  extras?: { semantic_id?: string };
};
type Gltf = {
  scene: number;
  scenes: { nodes: number[] }[];
  nodes: Node[];
  meshes: {
    primitives: {
      attributes: Record<string, number>;
      indices?: number;
      material?: number;
      mode?: number;
    }[];
  }[];
  accessors: Accessor[];
  bufferViews: {
    byteOffset?: number;
    byteLength: number;
    byteStride?: number;
    buffer: number;
  }[];
  materials: {
    name?: string;
    extras?: { semantic_id?: string };
    pbrMetallicRoughness?: {
      baseColorFactor?: number[];
      metallicFactor?: number;
      roughnessFactor?: number;
    };
    doubleSided?: boolean;
  }[];
  animations: {
    channels: { sampler: number; target: { node: number; path: string } }[];
    samplers: { input: number; output: number; interpolation?: string }[];
  }[];
};
export type Primitive = {
  id: string;
  primitive: number;
  positions: number[];
  indices: number[];
  matrix: number[];
  materialId: string;
  color: number[];
  metalness: number;
  roughness: number;
};
export type SourcePose = {
  nodes: { id: string; matrix: number[] }[];
  meshes: Primitive[];
};

async function pinned(pin: FilePin, root?: string, delivery = false) {
  let value: Buffer;
  try {
    value = await readFile(pin.currentOriginalInodePath ?? pin.path);
  } catch (error) {
    requireFour(
      !pin.requiredRaw &&
        delivery &&
        root &&
        (error as NodeJS.ErrnoException).code === 'ENOENT',
      'raw_source_unavailable',
      pin,
    );
    value = await readFile(
      join(root, 'public/assets/steelworks/carbon-four', pin.path),
    );
  }
  requireFour(
    value.length === pin.bytes && digest(value) === pin.sha256,
    'original_hash',
    { pin, actualBytes: value.length, actualSha256: digest(value) },
  );
  return value;
}

/** Independent binary/accessor/animation decoder; does not import the viewer or its delivery manifest. */
export class OriginalGlb {
  readonly gltf: Gltf;
  readonly binary: Buffer;
  private readonly accessorCache = new Map<number, number[][]>();
  private readonly primitiveCache = new Map<
    string,
    Omit<Primitive, 'matrix'>
  >();
  constructor(
    readonly pin: FilePin,
    readonly bytes: Buffer,
  ) {
    requireFour(
      bytes.readUInt32LE(0) === 0x46546c67 &&
        bytes.readUInt32LE(4) === 2 &&
        bytes.readUInt32LE(8) === bytes.length,
      'glb_header',
      pin.path,
    );
    const size = bytes.readUInt32LE(12);
    requireFour(
      bytes.readUInt32LE(16) === 0x4e4f534a &&
        bytes.readUInt32LE(24 + size) === 0x004e4942,
      'glb_chunks',
      pin.path,
    );
    this.gltf = JSON.parse(
      bytes.subarray(20, 20 + size).toString('utf8'),
    ) as Gltf;
    this.binary = bytes.subarray(28 + size);
  }
  accessor(id: number): number[][] {
    const cached = this.accessorCache.get(id);
    if (cached) return cached;
    const a = this.gltf.accessors[id];
    requireFour(a && !a.sparse && !a.normalized, 'accessor_format', { id, a });
    const view = this.gltf.bufferViews[a.bufferView];
    const width = (
      { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 } as Record<
        string,
        number
      >
    )[a.type];
    const size = (
      { 5121: 1, 5123: 2, 5125: 4, 5126: 4 } as Record<number, number>
    )[a.componentType];
    requireFour(view?.buffer === 0 && width && size, 'accessor_format', {
      id,
      a,
      view,
    });
    const read = (offset: number) =>
      a.componentType === 5126
        ? this.binary.readFloatLE(offset)
        : a.componentType === 5125
          ? this.binary.readUInt32LE(offset)
          : a.componentType === 5123
            ? this.binary.readUInt16LE(offset)
            : this.binary.readUInt8(offset);
    const start = (view.byteOffset ?? 0) + (a.byteOffset ?? 0),
      stride = view.byteStride ?? size * width;
    requireFour(
      start + Math.max(0, a.count - 1) * stride + width * size <=
        this.binary.length,
      'accessor_bounds',
      id,
    );
    const decoded = Array.from({ length: a.count }, (_, row) =>
      Array.from({ length: width }, (_, c) =>
        read(start + row * stride + c * size),
      ),
    );
    this.accessorCache.set(id, decoded);
    return decoded;
  }
  pose(frame: number, includeMeshes = true): SourcePose {
    requireFour(
      Number.isFinite(frame) && frame >= 1 && frame <= 73,
      'source_frame',
      frame,
    );
    const local = this.gltf.nodes.map((n) => ({
      t: [...(n.translation ?? [0, 0, 0])],
      r: [...(n.rotation ?? [0, 0, 0, 1])],
      s: [...(n.scale ?? [1, 1, 1])],
    }));
    const clip = this.gltf.animations[0];
    requireFour(
      clip && this.gltf.animations.length === 1,
      'source_clip',
      this.pin.path,
    );
    for (const channel of clip.channels) {
      const sampler = clip.samplers[channel.sampler]!;
      const times = this.accessor(sampler.input).map((v) => v[0]!),
        values = this.accessor(sampler.output);
      const time = times[0]! + ((times.at(-1)! - times[0]!) * (frame - 1)) / 72;
      let hi = times.findIndex((t) => t > time);
      if (hi < 0) hi = times.length - 1;
      const lo = Math.max(0, hi - 1),
        span = times[hi]! - times[lo]!;
      requireFour(
        ['LINEAR', 'STEP'].includes(sampler.interpolation ?? 'LINEAR'),
        'source_interpolation',
        sampler,
      );
      const alpha =
        sampler.interpolation === 'STEP' || !span
          ? 0
          : (time - times[lo]!) / span;
      const a = values[lo]!,
        b = values[hi]!,
        target = local[channel.target.node]!;
      const value =
        channel.target.path === 'rotation'
          ? interpolateSourceRotation(a, b, alpha)
          : a.map((v, i) => v + (b[i]! - v) * alpha);
      if (channel.target.path === 'translation') target.t = value;
      else if (channel.target.path === 'rotation') target.r = value;
      else if (channel.target.path === 'scale') target.s = value;
      else throw new Error('four:source_channel: ' + channel.target.path);
    }
    const nodes: SourcePose['nodes'] = [],
      meshes: Primitive[] = [];
    const visit = (index: number, parent: Matrix4) => {
      const node = this.gltf.nodes[index]!,
        transform = local[index]!;
      const matrix = parent
        .clone()
        .multiply(
          node.matrix
            ? new Matrix4().fromArray(node.matrix)
            : new Matrix4().compose(
                new Vector3().fromArray(transform.t),
                new Quaternion().fromArray(transform.r),
                new Vector3().fromArray(transform.s),
              ),
        );
      const id = node.extras?.semantic_id;
      requireFour(id, 'source_semantic_id', { index, node });
      nodes.push({ id, matrix: matrix.toArray() });
      if (includeMeshes && node.mesh !== undefined)
        for (const [primitive, p] of this.gltf.meshes[
          node.mesh
        ]!.primitives.entries()) {
          requireFour(
            p.mode === undefined || p.mode === 4,
            'source_triangles',
            { id, p },
          );
          const cacheKey = id + '#' + primitive;
          let cached = this.primitiveCache.get(cacheKey);
          if (!cached) {
            const positions = this.accessor(p.attributes.POSITION!).flat();
            const indices =
              p.indices === undefined
                ? Array.from({ length: positions.length / 3 }, (_, i) => i)
                : this.accessor(p.indices).flat();
            const material = this.gltf.materials[p.material!]!,
              pbr = material?.pbrMetallicRoughness;
            requireFour(material?.extras?.semantic_id, 'source_material', {
              id,
              p,
            });
            cached = {
              id,
              primitive,
              positions,
              indices,
              materialId: material.extras.semantic_id,
              color: pbr?.baseColorFactor ?? [1, 1, 1, 1],
              metalness: pbr?.metallicFactor ?? 1,
              roughness: pbr?.roughnessFactor ?? 1,
            };
            this.primitiveCache.set(cacheKey, cached);
          }
          meshes.push({ ...cached, matrix: matrix.toArray() });
        }
      for (const child of node.children ?? []) visit(child, matrix);
    };
    for (const root of this.gltf.scenes[this.gltf.scene]!.nodes)
      visit(root, new Matrix4());
    requireFour(
      new Set(nodes.map((n) => n.id)).size === nodes.length,
      'source_duplicate_nodes',
      this.pin.path,
    );
    return { nodes, meshes };
  }
}

type FourOriginalRecord = {
  originalSourceSha256: string;
  bladeWindows: {
    member: string;
    stock: string;
    entry: number;
    exit: number;
  }[];
  pin: CasePin;
  source: Candidate;
  glbs: OriginalGlb[];
  contacts: Map<number, SourceContacts>;
  glb(level: number, role: 'equipment' | 'sample'): OriginalGlb;
};
export function expectedRoleInventory(
  source: Candidate,
  lod: number,
  role: 'sample' | 'equipment',
) {
  const level = source.lods.find((l) => l.level === lod);
  requireFour(level, 'expected_lod', lod);
  const nodes = level.identity.nodes,
    universe = Object.keys(nodes).sort(),
    stockRoot = source.id + '/sample_stock';
  requireFour(nodes[stockRoot], 'declared_stock_root', stockRoot);
  const stockTree = new Set<string>();
  for (const id of universe) {
    let current: string | null = id;
    const visited = new Set<string>();
    while (current !== null) {
      requireFour(
        nodes[current] && !visited.has(current),
        'candidate_parent_tree',
        { id, current },
      );
      visited.add(current);
      if (current === stockRoot) {
        stockTree.add(id);
        break;
      }
      current = nodes[current]!.parent_id;
    }
  }
  const expected =
    role === 'sample' ? universe : universe.filter((id) => !stockTree.has(id));
  const declared = level.outputs[role];
  requireFour(declared, 'declared_role', { lod, role });
  requireFour(
    JSON.stringify([...declared.semantic_ids].sort()) ===
      JSON.stringify(expected),
    'declared_role_inventory',
    { lod, role, expected, declared: declared.semantic_ids },
  );
  return {
    level,
    expected: new Set(expected),
    excluded: stockTree,
    pin: declared,
  };
}
export function validateRoleInventory(
  source: Candidate,
  lod: number,
  role: 'sample' | 'equipment',
  glb: OriginalGlb,
  sample: OriginalGlb,
) {
  const contract = expectedRoleInventory(source, lod, role),
    pose = glb.pose(1, false);
  requireFour(
    basename(glb.pin.path) === `${role}-lod${lod}.glb` &&
      digest(glb.bytes) === contract.pin.sha256 &&
      glb.bytes.length === contract.pin.bytes,
    'role_lod_raw_identity',
    { role, lod, path: glb.pin.path },
  );
  requireFour(
    JSON.stringify(pose.nodes.map((n) => n.id).sort()) ===
      JSON.stringify([...contract.expected].sort()),
    'exact_export_inventory',
    {
      role,
      lod,
      expected: [...contract.expected],
      actual: pose.nodes.map((n) => n.id),
    },
  );
  const parents = new Map<string, string | null>();
  for (const node of glb.gltf.nodes)
    for (const index of node.children ?? []) {
      const child = glb.gltf.nodes[index];
      requireFour(child?.extras?.semantic_id, 'child_semantic', index);
      parents.set(child.extras.semantic_id, node.extras!.semantic_id!);
    }
  for (const node of glb.gltf.nodes) {
    const id = node.extras!.semantic_id!,
      reference = sample.gltf.nodes.find((n) => n.extras?.semantic_id === id);
    requireFour(
      reference &&
        node.name === id.slice(source.id.length + 1) &&
        (node.mesh !== undefined) === (reference.mesh !== undefined),
      'role_lod_node_or_mesh',
      { role, lod, id },
    );
    requireFour(
      (parents.get(id) ?? null) ===
        contract.level.identity.nodes[id]!.parent_id,
      'export_parent_identity',
      { role, lod, id },
    );
  }
  return contract;
}

export async function openFourOriginals(
  root: string,
  manifestSha256: string,
  oraclePath = join(root, QA_ORACLE_PATH),
): Promise<{
  manifestSha256: string;
  cases: FourOriginalRecord[];
  originalRed: unknown;
}> {
  const oracleBytes = await readFile(oraclePath);
  requireFour(
    digest(oracleBytes) === QA_ORACLE_SHA256,
    'independent_oracle_pin',
    digest(oracleBytes),
  );
  type RecordData = {
    pin: CasePin;
    source: Candidate;
    binding: {
      sourceSha256: string;
      nativeStart: number;
      nativeEnd: number;
      frames: {
        nativeFrame: number;
        animatedWorldMatrices: Record<string, number[]>;
      }[];
    };
    contacts: [number, SourceContacts][];
    bladeWindows?: {
      member: string;
      stock: string;
      entry: number;
      exit: number;
    }[];
  };
  const oracle = JSON.parse(gunzipSync(oracleBytes).toString('utf8')) as {
    requiredRawRun: {
      runId: string;
      path: string;
      originalProvenancePath: string;
    };
    originalRed: unknown;
    released: boolean;
    originalManifestSha256: string;
    originalRecords: RecordData[];
    records: RecordData[];
    rawPins: {
      path: string;
      sha256: string;
      bytes: number;
      requiredRaw?: boolean;
      rawRunId?: string;
      provenancePath?: string;
    }[];
  };
  requireFour(
    oracle.released,
    'source_evidence_pending',
    'gas+wire final native source/mapping/validation unavailable',
  );
  requireFour(
    oracle.originalManifestSha256 === manifestSha256,
    'original_manifest_pin',
    oracle.originalManifestSha256,
  );
  requireFour(
    oracle.requiredRawRun?.runId === QA_REQUIRED_RAW_RUN_ID &&
      oracle.requiredRawRun.path.endsWith(
        '/' + QA_REQUIRED_RAW_RUN_ID + '/verified-restore',
      ),
    'required_raw_address',
    oracle.requiredRawRun,
  );
  requireFour(
    oracle.rawPins.some(
      (p) => p.requiredRaw && p.rawRunId === QA_REQUIRED_RAW_RUN_ID,
    ),
    'required_raw_pins_missing',
    oracle.requiredRawRun,
  );
  for (const pin of oracle.rawPins) {
    if (pin.requiredRaw)
      requireFour(
        pin.rawRunId === QA_REQUIRED_RAW_RUN_ID &&
          pin.path.startsWith(oracle.requiredRawRun.path + '/'),
        'required_raw_address',
        pin,
      );
    try {
      const raw = await readFile(pin.path);
      requireFour(
        raw.length === pin.bytes && digest(raw) === pin.sha256,
        'raw_input_changed',
        pin,
      );
    } catch (error) {
      if (pin.requiredRaw)
        throw new Error(
          `four:required_raw_unavailable: ${pin.path}: ${String(error)}`,
        );
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  const manifest: Manifest = { cases: oracle.records.map((r) => r.pin) };
  requireFour(
    JSON.stringify(manifest.cases.map((c) => c.name)) ===
      JSON.stringify(FOUR_NAMES),
    'four_inventory',
    manifest.cases.map((c) => c.name),
  );
  const cases: FourOriginalRecord[] = [];
  for (const pin of manifest.cases) {
    const record = oracle.records.find((r) => r.pin.name === pin.name)!;
    // Read the actual hash-bound candidate and native binding, never a displayed manifest.
    const source = JSON.parse(
      (await pinned(pin.sourceCase)).toString('utf8'),
    ) as Candidate;
    const nativeBinding = JSON.parse(
      (await pinned(pin.binding)).toString('utf8'),
    ) as typeof record.binding & {
      curves?: {
        node: string;
        path: string;
        index: number;
        keys: [number, number, string][];
      }[];
    };
    requireFour(
      JSON.stringify(nativeBinding.frames) ===
        JSON.stringify(record.binding.frames),
      'oracle_native_frames',
      pin.name,
    );
    requireFour(
      source.id === `candidate:t8:source-requirements:${pin.name}` &&
        source.requirement_id === pin.requirement &&
        source.native_source.sha256 === pin.editableSource.sha256,
      'candidate_identity',
      pin.name,
    );
    const glbs: OriginalGlb[] = [];
    for (const pair of pin.glbs) {
      const active = {
        ...pair.new,
        path: pair.new.path.startsWith('source-repair-v1/')
          ? pair.new.path
          : pin.name + '/' + basename(pair.new.path),
      };
      glbs.push(new OriginalGlb(active, await pinned(active, root, true)));
    }
    const contacts = new Map<number, SourceContacts>();
    for (const [level, data] of record.contacts) contacts.set(level, data);
    requireFour(
      glbs.length === 6 && source.lods.length === 3,
      'original_lods',
      pin.name,
    );
    requireFour(
      nativeBinding.sourceSha256 === pin.editableSource.sha256 &&
        nativeBinding.nativeStart === 1 &&
        nativeBinding.nativeEnd === 73 &&
        nativeBinding.frames.length >= 37,
      'native_motion_binding',
      pin.name,
    );
    const conversion = new Matrix4().makeRotationX(-Math.PI / 2),
      inverse = conversion.clone().invert();
    const universe = new Set(Object.keys(source.lods[0]!.identity.nodes));
    const owners = Object.keys(
      nativeBinding.frames[0]!.animatedWorldMatrices,
    ).sort();
    const curveOwners = new Set(
      nativeBinding.curves?.map((c) => c.node) ??
        source.lods[0]!.identity.parts.map((p) =>
          p.id.slice(source.id.length + 1),
        ),
    );
    for (const owner of owners)
      requireFour(
        universe.has(source.id + '/' + owner),
        'native_owner_not_declared',
        owner,
      );
    for (const owner of curveOwners)
      requireFour(owners.includes(owner), 'source_curve_owner_missing', owner);
    for (const level of source.lods) {
      const sample = glbs.find(
        (g) => basename(g.pin.path) === `sample-lod${level.level}.glb`,
      )!;
      for (const role of ['sample', 'equipment'] as const) {
        const glb = glbs.find(
          (g) => basename(g.pin.path) === `${role}-lod${level.level}.glb`,
        )!;
        const contract = validateRoleInventory(
          source,
          level.level,
          role,
          glb,
          sample,
        );
        for (const owner of curveOwners)
          requireFour(
            contract.expected.has(source.id + '/' + owner),
            'curve_owner_omitted',
            { owner, role, lod: level.level },
          );
        for (const frame of nativeBinding.frames) {
          requireFour(
            JSON.stringify(Object.keys(frame.animatedWorldMatrices).sort()) ===
              JSON.stringify(owners),
            'native_frame_inventory',
            frame.nativeFrame,
          );
          const pose = glb.pose(frame.nativeFrame, false),
            actualNodes = new Map(pose.nodes.map((n) => [n.id, n]));
          for (const [name, values] of Object.entries(
            frame.animatedWorldMatrices,
          )) {
            const id = source.id + '/' + name;
            if (!contract.expected.has(id)) {
              // Only the explicit sample_stock descendant tree declared by this
              // candidate can be absent from equipment. No missing-node whitelist.
              requireFour(
                role === 'equipment' && contract.excluded.has(id),
                'undeclared_source_omission',
                { name, role, lod: level.level },
              );
              continue;
            }
            const actual = actualNodes.get(id),
              nativeProject = conversion
                .clone()
                .multiply(new Matrix4().fromArray(values).transpose())
                .multiply(inverse)
                .toArray();
            requireFour(
              actual && maxError(actual.matrix, nativeProject) < 3e-5,
              'native_fcurve_vs_export',
              {
                name: pin.name,
                node: name,
                role,
                lod: level.level,
                frame: frame.nativeFrame,
                error: actual ? maxError(actual.matrix, nativeProject) : null,
              },
            );
          }
          for (const owner of curveOwners) {
            const channels =
              nativeBinding.curves?.filter((c) => c.node === owner) ?? [];
            if (!channels.length) continue;
            const id = source.id + '/' + owner,
              actual = actualNodes.get(id)!;
            const parentId = contract.level.identity.nodes[id]!.parent_id;
            const local = new Matrix4().fromArray(actual.matrix);
            if (parentId)
              local.premultiply(
                new Matrix4()
                  .fromArray(actualNodes.get(parentId)!.matrix)
                  .invert(),
              );
            const native = inverse.clone().multiply(local).multiply(conversion),
              position = new Vector3(),
              quaternion = new Quaternion(),
              scale = new Vector3();
            native.decompose(position, quaternion, scale);
            const expectedValue = (curve: (typeof channels)[number]) => {
              const keys = curve.keys;
              let hi = keys.findIndex((k) => k[0] >= frame.nativeFrame);
              if (hi < 0) hi = keys.length - 1;
              const a = keys[Math.max(0, hi - 1)]!,
                b = keys[hi]!;
              requireFour(
                a[2] === 'LINEAR' && b[2] === 'LINEAR',
                'source_curve_interpolation',
                curve,
              );
              return (
                a[1] +
                (b[1] - a[1]) *
                  (a[0] === b[0]
                    ? 0
                    : (frame.nativeFrame - a[0]) / (b[0] - a[0]))
              );
            };
            const rotations = channels.filter(
              (c) => c.path === 'rotation_quaternion',
            );
            let sign = 1;
            let normalizedRotation: number[] | undefined;
            if (rotations.length) {
              const expected = [0, 0, 0, 0];
              for (const curve of rotations)
                expected[curve.index] = expectedValue(curve);
              const normalized = new Quaternion(
                expected[1],
                expected[2],
                expected[3],
                expected[0],
              ).normalize();
              normalizedRotation = [
                normalized.w,
                normalized.x,
                normalized.y,
                normalized.z,
              ];
              sign =
                quaternion.dot(
                  new Quaternion(
                    expected[1],
                    expected[2],
                    expected[3],
                    expected[0],
                  ),
                ) < 0
                  ? -1
                  : 1;
            }
            for (const curve of channels) {
              const vector =
                curve.path === 'location'
                  ? position.toArray()
                  : curve.path === 'scale'
                    ? scale.toArray()
                    : curve.path === 'rotation_quaternion'
                      ? [
                          quaternion.w * sign,
                          quaternion.x * sign,
                          quaternion.y * sign,
                          quaternion.z * sign,
                        ]
                      : null;
              requireFour(vector, 'unsupported_declared_fcurve', curve.path);
              requireFour(
                Math.abs(
                  vector[curve.index]! -
                    (curve.path === 'rotation_quaternion'
                      ? normalizedRotation![curve.index]!
                      : expectedValue(curve)),
                ) < 3e-5,
                'declared_source_fcurve',
                {
                  owner,
                  path: curve.path,
                  index: curve.index,
                  role,
                  lod: level.level,
                  frame: frame.nativeFrame,
                },
              );
            }
          }
        }
      }
    }
    cases.push({
      originalSourceSha256: oracle.originalRecords.find(
        (r) => r.pin.name === pin.name,
      )!.pin.editableSource.sha256,
      bladeWindows: record.bladeWindows ?? [],
      pin,
      source,
      glbs,
      contacts,
      glb(level: number, role: 'equipment' | 'sample') {
        const glb = glbs.find(
          (g) => basename(g.pin.path) === `${role}-lod${level}.glb`,
        );
        requireFour(glb, 'original_lod', { level, role });
        return glb;
      },
    });
  }
  return { manifestSha256, cases, originalRed: oracle.originalRed };
}
export type FourOriginal = Awaited<
  ReturnType<typeof openFourOriginals>
>['cases'][number];
export function maxError(actual: number[], expected: number[]) {
  if (actual.length !== expected.length) return Infinity;
  let error = 0;
  for (let i = 0; i < actual.length; i++) {
    const value = actual[i]!;
    if (!Number.isFinite(value)) return Infinity;
    error = Math.max(error, Math.abs(value - expected[i]!));
  }
  return error;
}
export function closestMeshPoint(mesh: Primitive, point: number[]) {
  const matrix = new Matrix4().fromArray(mesh.matrix),
    target = new Vector3().fromArray(point),
    near = new Vector3();
  let distance = Infinity,
    triangleIndex = -1,
    closest: number[] = [],
    normal: number[] = [];
  const vertex = (index: number) =>
    new Vector3().fromArray(mesh.positions, index * 3).applyMatrix4(matrix);
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const triangle = new Triangle(
      vertex(mesh.indices[i]!),
      vertex(mesh.indices[i + 1]!),
      vertex(mesh.indices[i + 2]!),
    );
    triangle.closestPointToPoint(target, near);
    const d = near.distanceTo(target);
    if (d < distance) {
      distance = d;
      triangleIndex = i / 3;
      closest = near.toArray();
      normal = triangle.getNormal(new Vector3()).toArray();
    }
  }
  return { distance, triangleIndex, closest, normal };
}
