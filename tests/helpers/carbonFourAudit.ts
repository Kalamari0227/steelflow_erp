import { independentIntrusions } from './carbonFourSolid';
import { Matrix4, Vector3, Triangle } from 'three';
import {
  closestMeshPoint,
  digest,
  maxError,
  requireFour,
} from './carbonFourOriginals';
import type { FourOriginal, Primitive } from './carbonFourOriginals';

export type QaGeometry = {
  matrixWorld?: number[];
  id: string;
  primitive: number;
  positions: number[];
  indices: number[];
};
export type QaContact = {
  signedSupportGapM: number;
  machineNormal: number[];
  stockNormal: number[];
  active: boolean;
  id: string;
  role: 'material-support' | 'mating' | 'process-standoff';
  machineId: string;
  stockId: string;
  point: number[];
  stockPoint: number[];
  machineTriangle: number;
  stockTriangle: number;
  machineVertices: number[][];
  stockVertices: number[][];
  gapM: number;
};
export type QaFrame = {
  asset: string;
  lod: number;
  angle: string;
  mode: string;
  nativeFrame: number;
  elapsedSeconds: number;
  durationSeconds: number;
  sequence: number;
  renderSequence: number;
  performanceNow: number;
  generation: number;
  cycleProof: { frames: number[]; forbidden: unknown[]; testedPairs: number };
  collisions: { classification: string }[];
  originalSourceSha256: string;
  bindingSha256: string;
  sourceSha256: string;
  candidateSha256: string;
  loaded: { role: 'equipment' | 'sample'; sha256: string; bytes: number }[];
  nodes: { id: string; matrix: number[]; visible: boolean }[];
  materials: {
    id: string;
    color: number[];
    metalness: number;
    roughness: number;
  }[];
  geometries: QaGeometry[];
  contacts: QaContact[];
};
export type RowAudit = {
  frames: number;
  contacts: number;
  maxSupportGapM: number;
  motion: string[];
  sourceSha256: string;
  sourceCaseSha256: string;
  lod: number;
  checks: string[];
};
const meshKey = (m: { id: string; primitive: number }) =>
  `${m.id}#${m.primitive}`;
export const geometryDigest = (g: QaGeometry[]) =>
  digest(
    JSON.stringify(
      g
        .map((m) => ({
          id: m.id,
          primitive: m.primitive,
          positions: m.positions,
          indices: m.indices,
        }))
        .sort((a, b) => meshKey(a).localeCompare(meshKey(b))),
    ),
  );
export const freezeFour = (r: QaFrame) => ({
  nativeFrame: r.nativeFrame,
  elapsedSeconds: r.elapsedSeconds,
  nodes: r.nodes,
  materials: r.materials,
  geometries: r.geometries,
});

/** Batched source/geometry audit: no viewer predicates, reported "pass" flags or expected matrices are trusted. */
export function auditFourFrames(
  original: FourOriginal,
  lod: number,
  rows: QaFrame[],
  fullCycle = true,
): RowAudit {
  requireFour(
    rows.length >= (fullCycle ? 4 : 1) && rows.length <= 128,
    'chronology_rows',
    rows.length,
  );
  const source = original.glb(lod, 'sample'),
    identity = original.source.lods.find((l) => l.level === lod)!.identity;
  const contacts = original.contacts.get(lod)!.samples[0]!.supports;
  const idle = source.pose(1),
    moved = new Set<string>();
  const workingRules = new Map(
    original.contacts
      .get(lod)!
      .samples.flatMap((s) => s.work_contacts)
      .map((c) => [c.tool_node_id, c]),
  );
  const workingObserved = new Set<string>();
  let maxSupportGapM = 0,
    contactCount = 0;
  const meshInputs = new Map<string, QaGeometry>();
  for (const row of rows) {
    requireFour(
      row.asset === original.pin.name &&
        row.lod === lod &&
        row.sourceSha256 === original.pin.editableSource.sha256 &&
        row.candidateSha256 === original.pin.sourceCase.sha256,
      'source_identity',
      row,
    );
    requireFour(
      row.durationSeconds === 3 &&
        row.nativeFrame >= 1 &&
        row.nativeFrame <= 73 &&
        Math.abs(row.nativeFrame - (1 + row.elapsedSeconds * 24)) < 1e-4,
      'phase_clock',
      { frame: row.nativeFrame, elapsed: row.elapsedSeconds },
    );
    for (const role of ['equipment', 'sample'] as const) {
      const received = row.loaded.find((r) => r.role === role),
        expected = original.glb(lod, role).pin;
      requireFour(
        received &&
          received.sha256 === expected.sha256 &&
          received.bytes === expected.bytes,
        'loaded_sha',
        { role, received, expected },
      );
    }
    requireFour(
      row.originalSourceSha256 === original.originalSourceSha256 &&
        row.bindingSha256 === original.pin.binding.sha256,
      'original_and_active_native_binding',
      row,
    );
    const expected = source.pose(row.nativeFrame),
      nodes = new Map(row.nodes.map((n) => [n.id, n]));
    requireFour(
      nodes.size === row.nodes.length &&
        nodes.size === expected.nodes.length &&
        expected.nodes.every((n) => nodes.has(n.id)),
      'semantic_inventory',
      { actual: nodes.size, expected: expected.nodes.length },
    );
    let matrixError = 0;
    for (const n of expected.nodes)
      matrixError = Math.max(
        matrixError,
        maxError(nodes.get(n.id)!.matrix, n.matrix),
      );
    requireFour(matrixError < 3e-5, 'independent_world_pose', {
      lod,
      frame: row.nativeFrame,
      matrixError,
    });
    for (const part of identity.parts) {
      const now = nodes.get(part.id)!,
        start = idle.nodes.find((n) => n.id === part.id)!;
      if (maxError(now.matrix, start.matrix) > 1e-4) moved.add(part.id);
    }
    for (const [axis, expectedPosition] of [
      ['axis_origin', [0, 0, 0]],
      ['axis_forward_1m', [1, 0, 0]],
      ['axis_up_1m', [0, 1, 0]],
      ['axis_side_1m', [0, 0, 1]],
    ] as const) {
      const actual = nodes.get(`${original.source.id}/${axis}`);
      requireFour(
        actual &&
          maxError(actual.matrix.slice(12, 15), [...expectedPosition]) < 1e-5,
        'axis_identity_and_orientation',
        axis,
      );
    }
    requireFour(
      row.generation === rows[0]!.generation,
      'selected_generation_stable',
      row.generation,
    );
    const geometries = new Map(row.geometries.map((m) => [meshKey(m), m]));
    requireFour(
      geometries.size === row.geometries.length &&
        geometries.size === expected.meshes.length,
      'geometry_inventory',
      { actual: geometries.size, expected: expected.meshes.length },
    );
    for (const mesh of expected.meshes) {
      const actual = geometries.get(meshKey(mesh));
      requireFour(
        actual &&
          maxError(actual.positions, mesh.positions) <= 1e-6 &&
          maxError(actual.indices, mesh.indices) === 0,
        'independent_loaded_geometry',
        meshKey(mesh),
      );
      meshInputs.set(meshKey(mesh), actual);
      const material = row.materials.find((m) => m.id === mesh.materialId);
      requireFour(
        material &&
          maxError(material.color, mesh.color.slice(0, material.color.length)) <
            1e-5 &&
          Math.abs(material.metalness - mesh.metalness) < 1e-5 &&
          Math.abs(material.roughness - mesh.roughness) < 1e-5,
        'material_identity',
        mesh.materialId,
      );
    }
    const currentMesh = (id: string): Primitive => {
      const mesh = expected.meshes.find((m) => m.id === id);
      requireFour(mesh, 'contact_semantic_mesh', id);
      const input = meshInputs.get(meshKey(mesh))!;
      return { ...mesh, ...input, matrix: nodes.get(id)!.matrix };
    };
    const collision = independentIntrusions(
      original,
      expected.meshes.map((m) => currentMesh(m.id)),
      row.nativeFrame,
    );
    requireFour(
      !collision.forbidden.length &&
        row.collisions.every((c) => c.classification === 'allowed-blade'),
      'actual_noncutting_body',
      collision,
    );
    requireFour(
      row.cycleProof.frames.length >= 145 &&
        row.cycleProof.testedPairs > 0 &&
        !row.cycleProof.forbidden.length,
      'runtime_through_cycle_proof',
      row.cycleProof,
    );
    for (const required of contacts) {
      const actual = row.contacts.find(
        (c) => c.id === required.id && c.role === 'material-support',
      );
      requireFour(
        actual &&
          actual.machineId === required.surface_node_id &&
          actual.stockId === required.stock_node_id,
        'support_inventory',
        required.id,
      );
      const machine = currentMesh(actual.machineId),
        stock = currentMesh(actual.stockId);
      requireFour(
        nodes.get(machine.id)!.visible && nodes.get(stock.id)!.visible,
        'visible_support',
        required.id,
      );
      const nominal = new Vector3()
        .fromArray(required.point_surface_local_m)
        .applyMatrix4(new Matrix4().fromArray(machine.matrix))
        .toArray();
      const machineHit = closestMeshPoint(machine, nominal),
        stockHit = closestMeshPoint(stock, machineHit.closest);
      requireFour(
        machineHit.distance <= 0.01 && stockHit.distance <= 0.01,
        'independent_support_gap',
        { id: actual.id, machineHit, stockHit },
      );
      requireFour(
        maxError(actual.point, machineHit.closest) < 1e-4 &&
          maxError(actual.stockPoint, stockHit.closest) < 1e-4 &&
          Math.abs(actual.gapM - stockHit.distance) < 1e-4,
        'contact_measurement',
        { actual, independent: stockHit.distance },
      );
      const worldTriangle = (mesh: Primitive, index: number) =>
        mesh.indices.slice(index * 3, index * 3 + 3).map((i) =>
          new Vector3()
            .fromArray(mesh.positions, i * 3)
            .applyMatrix4(new Matrix4().fromArray(mesh.matrix))
            .toArray(),
        );
      requireFour(
        Number.isInteger(actual.machineTriangle) &&
          Number.isInteger(actual.stockTriangle) &&
          actual.machineTriangle >= 0 &&
          actual.stockTriangle >= 0 &&
          maxError(
            actual.machineVertices.flat(),
            worldTriangle(machine, actual.machineTriangle).flat(),
          ) < 1e-5 &&
          maxError(
            actual.stockVertices.flat(),
            worldTriangle(stock, actual.stockTriangle).flat(),
          ) < 1e-5,
        'actual_mating_triangles',
        actual.id,
      );
      const triangle = (vertices: number[][]) =>
        new Triangle(
          ...(vertices.map((v) => new Vector3().fromArray(v)) as [
            Vector3,
            Vector3,
            Vector3,
          ]),
        );
      const machineFacet = triangle(actual.machineVertices),
        stockFacet = triangle(actual.stockVertices);
      requireFour(
        machineFacet
          .closestPointToPoint(
            new Vector3().fromArray(actual.point),
            new Vector3(),
          )
          .distanceTo(new Vector3().fromArray(actual.point)) < 1e-5 &&
          stockFacet
            .closestPointToPoint(
              new Vector3().fromArray(actual.stockPoint),
              new Vector3(),
            )
            .distanceTo(new Vector3().fromArray(actual.stockPoint)) < 1e-5,
        'witness_on_actual_triangle',
        actual.id,
      );
      requireFour(
        machineFacet.getNormal(new Vector3()).y >= 0.97 &&
          stockFacet.getNormal(new Vector3()).y <= -0.99,
        'independent_support_normals',
        actual.id,
      );
      // The stock underside must remain at/above the support top; distance alone could hide interpenetration.
      requireFour(
        stockHit.closest[1]! - machineHit.closest[1]! >= -0.0001,
        'support_penetration',
        { id: actual.id, machine: machineHit.closest, stock: stockHit.closest },
      );
      requireFour(
        machineHit.normal[1]! >= 0.97 &&
          stockHit.normal[1]! <= -0.99 &&
          maxError(actual.machineNormal, machineHit.normal) < 1e-4 &&
          maxError(actual.stockNormal, stockHit.normal) < 1e-4,
        'bilateral_normals',
        { actual, machineHit, stockHit },
      );
      requireFour(
        Math.abs(
          actual.signedSupportGapM -
            (stockHit.closest[1]! - machineHit.closest[1]!),
        ) < 1e-5,
        'signed_support_gap',
        actual,
      );
      maxSupportGapM = Math.max(maxSupportGapM, stockHit.distance);
      contactCount++;
    }
    for (const contact of row.contacts.filter(
      (c) => c.active && c.role === 'mating',
    ))
      requireFour(
        contact.gapM >= 0 && contact.gapM <= 0.01,
        'mating_gap',
        contact,
      );
    for (const rule of workingRules.values()) {
      const actual = row.contacts.find(
        (c) =>
          c.machineId === rule.tool_node_id && c.stockId === rule.stock_node_id,
      );
      requireFour(actual, 'working_surface_inventory', rule.tool_node_id);
      if (
        !rule.frames.some((frame) => Math.abs(frame - row.nativeFrame) <= 1.2)
      )
        continue;
      const machine = currentMesh(rule.tool_node_id),
        stock = currentMesh(rule.stock_node_id);
      const nominal = new Vector3()
        .fromArray(rule.tip_tool_local_m)
        .applyMatrix4(new Matrix4().fromArray(machine.matrix))
        .toArray();
      const machineHit = closestMeshPoint(machine, nominal),
        stockHit = closestMeshPoint(stock, machineHit.closest);
      if (machineHit.distance <= 0.01 && stockHit.distance <= 0.01) {
        requireFour(
          Math.abs(actual.gapM - stockHit.distance) < 1e-4,
          'independent_working_gap',
          { actual, independent: stockHit },
        );
        workingObserved.add(rule.tool_node_id);
      }
    }
    // Working clearance remains separate from the material-support inventory above.
    requireFour(
      !row.contacts.some(
        (c) =>
          c.role === 'process-standoff' && identity.socket_ids.includes(c.id),
      ),
      'standoff_not_support',
      row.asset,
    );
  }
  if (!fullCycle)
    return {
      frames: rows.length,
      contacts: contactCount,
      maxSupportGapM,
      motion: [...moved],
      sourceSha256: original.pin.editableSource.sha256,
      sourceCaseSha256: original.pin.sourceCase.sha256,
      lod,
      checks: [
        'actual held raw geometry/pose',
        'signed bilateral normals',
        'runtime and independent body proof',
      ],
    };
  requireFour(
    [...workingRules.keys()].every((id) => workingObserved.has(id)),
    'actual_working_contact_observed',
    { expected: [...workingRules.keys()], observed: [...workingObserved] },
  );
  const unique = rows.filter(
    (r, i) => !i || r.sequence !== rows[i - 1]!.sequence,
  );
  for (let i = 1; i < unique.length; i++) {
    const before = unique[i - 1]!,
      after = unique[i]!;
    requireFour(
      after.sequence > before.sequence &&
        after.renderSequence > before.renderSequence &&
        after.performanceNow > before.performanceNow &&
        after.nativeFrame >= before.nativeFrame,
      'continuous_chronology',
      { before: before.sequence, after: after.sequence },
    );
    if (before.mode === 'running' && after.mode === 'running')
      requireFour(
        Math.abs(
          after.elapsedSeconds -
            before.elapsedSeconds -
            (after.performanceNow - before.performanceNow) / 1000,
        ) < 0.15,
        'running_wall_phase_continuity',
        { before: before.nativeFrame, after: after.nativeFrame },
      );
    if (
      before.mode === after.mode &&
      ['blocked', 'paused'].includes(after.mode)
    )
      requireFour(
        JSON.stringify(freezeFour(after)) ===
          JSON.stringify(freezeFour(before)),
        'continuous_held_stability',
        after.sequence,
      );
    requireFour(
      after.nativeFrame - before.nativeFrame <= 12,
      'phase_coverage_gap',
      { before: before.nativeFrame, after: after.nativeFrame },
    );
  }
  requireFour(
    unique[0]!.nativeFrame === 1 &&
      unique.at(-1)!.nativeFrame === 73 &&
      unique.at(-1)!.mode === 'complete',
    'natural_full_cycle',
    { first: unique[0]!.nativeFrame, last: unique.at(-1)!.nativeFrame },
  );
  requireFour(
    identity.parts.every((p) => moved.has(p.id)),
    'all_parts_moved',
    { expected: identity.parts.map((p) => p.id), observed: [...moved] },
  );
  for (const phase of [
    [1, 13],
    [13, 37],
    [37, 61],
    [61, 73],
  ])
    requireFour(
      rows.some(
        (r) =>
          r.mode === 'running' &&
          r.nativeFrame >= phase[0]! &&
          r.nativeFrame <= phase[1]!,
      ),
      'source_phase_observed',
      phase,
    );
  return {
    frames: rows.length,
    contacts: contactCount,
    maxSupportGapM,
    motion: [...moved],
    sourceSha256: original.pin.editableSource.sha256,
    sourceCaseSha256: original.pin.sourceCase.sha256,
    lod,
    checks: [
      'loaded SHA',
      'semantic inventories',
      'independent animated world matrices/axes',
      'actual local geometry',
      'native PBR',
      'both mating mesh triangles',
      'all material supports <=10mm',
      'phase chronology',
      'actual parts moved',
      'natural complete',
    ],
  };
}
