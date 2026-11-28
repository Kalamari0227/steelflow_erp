import { expect, it } from 'vitest';
import { InstancedMesh, Mesh, Triangle, Vector3 } from 'three';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { castStrandFixture } from './castStrandTestFixture';
import { createCastStrandScene } from './castStrandScene';
import { castStrandAdmissionReady, castStrandBindingKey } from './castStrandBinding';
import { advanceCastStrand, confirmCastStrand, initialCastStrandState, pauseCastStrand, startCastStrand, startCastStrandPostFinish, startCastStrandReceiverGuide } from './castStrandState';
import type { CastStrandState } from './castStrandState';
import { canStartCastStrandG08, startCastStrandG08 } from './castStrandG08State';

// Existing upstream fixture only. Every positive31/34/59/99 observation comes
// from the actual scene; no installed G08 fixture/adapter or forged admission.
// Historical local mounted-guide model; no building/floor/industrial stiffness claim.
const CONTACT_M = 1e-7;
const STOPS = [7, 9, 16, 18, 24, 27, 29, 32, 38, 40];
const DIGEST = '7c3295dfe2a499e80e59a1ae54f7595e92effba4b93c60a4ff68b8f7ce466e36';
const v3 = (v: readonly number[]) => new Vector3(v[0], v[1], v[2]);
type Face = { index: number; triangle: Triangle };
function faces(mesh: Mesh): Face[] {
  mesh.updateWorldMatrix(true, false);
  const positions = mesh.geometry.getAttribute('position'), indices = mesh.geometry.index;
  if (!positions) throw new Error(`Actual position buffer missing: ${mesh.name}`);
  const count = indices?.count ?? positions.count;
  if (count % 3 !== 0) throw new Error(`Actual triangle buffer incomplete: ${mesh.name}`);
  return Array.from({ length: count / 3 }, (_, index) => {
    const points = [0, 1, 2].map(corner => new Vector3().fromBufferAttribute(positions, indices ? indices.getX(index * 3 + corner) : index * 3 + corner).applyMatrix4(mesh.matrixWorld));
    return { index, triangle: new Triangle(points[0]!, points[1]!, points[2]!) };
  });
}
function frame(mesh: Mesh) {
  mesh.updateWorldMatrix(true, false);
  return { center: mesh.getWorldPosition(new Vector3()), t: new Vector3(1, 0, 0).transformDirection(mesh.matrixWorld), n: new Vector3(0, 1, 0).transformDirection(mesh.matrixWorld) };
}
function nearest(mesh: Mesh, point: Vector3, normal?: Vector3) {
  let best: { triangle: Triangle; index: number; point: Vector3; normal: Vector3; gap: number } | undefined;
  for (const face of faces(mesh)) {
    const outward = face.triangle.getNormal(new Vector3());
    if (normal && outward.dot(normal) < 1 - 1e-7) continue;
    const closest = face.triangle.closestPointToPoint(point, new Vector3()), gap = point.distanceTo(closest);
    if (!best || gap < best.gap) best = { ...face, point: closest, normal: outward, gap };
  }
  if (!best) throw new Error(`Required actual contact face absent: ${mesh.name}`);
  return best;
}
type Contact = ReturnType<typeof contact>;
function contact(sample: Mesh, mesh: Mesh, point: Vector3, normal: Vector3, kind: string) {
  const bearing = nearest(mesh, point, normal), specimen = nearest(sample, point, normal.clone().negate());
  expect(bearing.gap, `${kind}: actual bearing triangle misses specimen surface`).toBeLessThan(CONTACT_M);
  expect(specimen.gap, `${kind}: actual specimen triangle missing`).toBeLessThan(CONTACT_M);
  expect(bearing.point.distanceTo(specimen.point), `${kind}: opposing faces do not meet`).toBeLessThan(CONTACT_M);
  const bary = bearing.triangle.getBarycoord(bearing.point, new Vector3());
  expect(bary, `${kind}: degenerate contact triangle`).not.toBeNull();
  expect(Math.min(...bary!.toArray()), `${kind}: witness outside target triangle`).toBeGreaterThanOrEqual(-1e-10);
  return { mesh, kind, point: bearing.point, normal: bearing.normal, triangle: bearing.index, sampleTriangle: specimen.index };
}
type Pocket = { back: Mesh; front: Mesh; floor: Mesh; stop?: Mesh; side?: number };
function pocketContacts(sample: Mesh, pockets: readonly Pocket[], axial: boolean): Contact[] {
  const { center, t, n } = frame(sample);
  return pockets.flatMap(p => {
    const z = p.back.getWorldPosition(new Vector3()).z - center.z;
    const at = (u: number, v: number, w = z) => center.clone().addScaledVector(t, u).addScaledVector(n, v).add(new Vector3(0, 0, w));
    const rows = [contact(sample, p.back, at(.041, -.0004), n, 'back'), contact(sample, p.front, at(.048, .0004), n.clone().negate(), 'front'), contact(sample, p.floor, at(.05, 0), t.clone().negate(), 'floor')];
    if (axial) {
      if (!p.stop || !p.side) throw new Error('Actual paired axial stops required');
      for (const u of [.041, .045]) for (const v of [-.0004, .0004]) rows.push(contact(sample, p.stop, at(u, v, p.side * .05), new Vector3(0, 0, -p.side), 'axial-stop'));
    }
    return rows;
  });
}
function wrench(contacts: readonly Contact[], magnitudes: readonly number[], center: Vector3) {
  expect(magnitudes.length, 'One nonnegative coefficient required per independently measured contact').toBe(contacts.length);
  const force = new Vector3(), moment = new Vector3();
  contacts.forEach((row, i) => {
    const magnitude = magnitudes[i]!;
    expect(Number.isFinite(magnitude), `${row.kind}: nonfinite force`).toBe(true);
    expect(magnitude, `${row.kind}: tensile frictionless reaction`).toBeGreaterThanOrEqual(-1e-12);
    const f = row.normal.clone().multiplyScalar(magnitude);
    force.add(f); moment.add(row.point.clone().sub(center).cross(f));
  });
  return [...force.toArray(), ...moment.toArray()];
}
function balances(actual: readonly number[], target: readonly number[]) {
  expect(actual.length).toBe(6); expect(target.length).toBe(6);
  const residual = actual.map((value, i) => value - target[i]!);
  expect(Math.hypot(...residual.slice(0, 3)), 'Independent force residual (W)').toBeLessThan(1e-8);
  expect(Math.hypot(...residual.slice(3)), 'Independent moment residual (W m)').toBeLessThan(1e-8);
}
// An independently derived gravity witness, never fed to the tested solver.
// It proves admissibility, not an applied or uniquely measured pressure split.
function gravityWitness(sample: Mesh, rows: readonly Contact[]) {
  const { center, t, n } = frame(sample);
  const magnitudes = rows.map(row => {
    if (row.kind === 'axial-stop') return 0;
    const lane = rows.filter(other => Math.abs(other.point.z - row.point.z) < CONTACT_M);
    const back = lane.find(other => other.kind === 'back'), front = lane.find(other => other.kind === 'front');
    if (!back || !front) throw new Error('Opposing real pocket contact pair missing');
    const ub = back.point.clone().sub(center).dot(t), uf = front.point.clone().sub(center).dot(t);
    const frontForce = (n.y / 2) * ub / (uf - ub);
    return row.kind === 'front' ? frontForce : row.kind === 'back' ? frontForce + n.y / 2 : -t.y / 2;
  });
  balances(wrench(rows, magnitudes, center), [0, 1, 0, 0, 0, 0]);
  return magnitudes;
}
function volume(sample: Mesh) {
  const origin = sample.getWorldPosition(new Vector3());
  return Math.abs(faces(sample).reduce((sum, { triangle }) => sum + triangle.a.clone().sub(origin).dot(triangle.b.clone().sub(origin).cross(triangle.c.clone().sub(origin))) / 6, 0));
}
function triangleGap(sample: Mesh, target: Mesh) {
  let minimum = Infinity;
  const aFaces = faces(sample), bFaces = faces(target);
  for (const { triangle: a } of aFaces) for (const { triangle: b } of bFaces) {
    const av = [a.a, a.b, a.c], bv = [b.a, b.b, b.c];
    for (const p of av) minimum = Math.min(minimum, p.distanceTo(b.closestPointToPoint(p, new Vector3())));
    for (const p of bv) minimum = Math.min(minimum, p.distanceTo(a.closestPointToPoint(p, new Vector3())));
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
      const p = av[i]!, q = bv[j]!, u = av[(i + 1) % 3]!.clone().sub(p), v = bv[(j + 1) % 3]!.clone().sub(q), w = p.clone().sub(q);
      const aa = u.dot(u), bb = u.dot(v), cc = v.dot(v), dd = u.dot(w), ee = v.dot(w), determinant = aa * cc - bb * bb;
      const clamp = (x: number) => Math.max(0, Math.min(1, x));
      // Interior stationary point plus all four constrained edge boundaries.
      const candidates: [number, number][] = [[0, cc ? clamp(ee / cc) : 0], [1, cc ? clamp((ee + bb) / cc) : 0], [aa ? clamp(-dd / aa) : 0, 0], [aa ? clamp((bb - dd) / aa) : 0, 1]];
      if (determinant > 1e-24) {
        const s = (bb * ee - cc * dd) / determinant, t = (aa * ee - bb * dd) / determinant;
        if (s >= 0 && s <= 1 && t >= 0 && t <= 1) candidates.push([s, t]);
      }
      for (const [s, t] of candidates) minimum = Math.min(minimum, w.clone().addScaledVector(u, s).addScaledVector(v, -t).length());
    }
    // Edge crossing a face interior also means zero physical separation.
    for (const [vertices, face] of [[av, b], [bv, a]] as const) {
      const normal = face.getNormal(new Vector3());
      for (let i = 0; i < 3; i++) {
        const p = vertices[i]!, q = vertices[(i + 1) % 3]!, delta = q.clone().sub(p), denominator = normal.dot(delta);
        if (Math.abs(denominator) < 1e-15) continue;
        const s = normal.dot(face.a.clone().sub(p)) / denominator;
        if (s < 0 || s > 1) continue;
        const hit = p.clone().addScaledVector(delta, s);
        if (face.closestPointToPoint(hit, new Vector3()).distanceTo(hit) < 1e-12) minimum = 0;
      }
    }
  }
  return minimum;
}
type Layer = ReturnType<typeof createCastStrandScene>;
type Actual = ReturnType<Layer['observe']>;
function requireG08(actual: Actual) {
  if (!actual.g08_receiver) throw new Error(`Original-guide profile must actually prepare: ${actual.g08_preparation_error ?? 'missing current geometry output'}`);
  if (!('prefix_receipt' in actual.g08_receiver)) throw new Error('Scene selected full receiver branch instead of original-guide-only');
  return actual.g08_receiver;
}
function sourceBuffer(mesh: Mesh) {
  mesh.updateWorldMatrix(true, false);
  return { mesh_uuid: mesh.uuid, geometry_uuid: mesh.geometry.uuid, parent_uuid: mesh.parent?.uuid ?? null, name: mesh.name,
    matrix_world: mesh.matrixWorld.toArray(), position: Array.from(mesh.geometry.getAttribute('position').array), index: mesh.geometry.index ? Array.from(mesh.geometry.index.array) : null };
}
function reportedNative(sample: Mesh, mesh: Mesh, g: ReturnType<typeof requireG08>, roll: string): Contact {
  const row = g.native_contact.contacts.find(row => row.roll_name === roll);
  if (!row?.contact || !row.triangle_witness) throw new Error(`Actual native source witness missing: ${roll}`);
  const witness = row.triangle_witness;
  expect(witness.mesh_uuid, 'Native identity must name actual source Mesh, not collision proxy').toBe(mesh.uuid);
  expect(witness.geometry_uuid).toBe(mesh.geometry.uuid); expect(witness.parent_uuid).toBe(mesh.parent?.uuid ?? null);
  expect(witness.collision_row_uuid).toBe(row.contact.target_mesh_uuid);
  const face = faces(mesh).find(face => face.index === row.contact!.target_triangle);
  if (!face) throw new Error(`${roll}: reported triangle missing from actual source index buffer`);
  const point = v3(row.contact.point_m), normal = face.triangle.getNormal(new Vector3());
  expect(face.triangle.closestPointToPoint(point, new Vector3()).distanceTo(point)).toBeLessThan(CONTACT_M);
  expect(nearest(sample, point).gap, `${roll}: reported source witness must meet actual specimen triangles`).toBeLessThan(CONTACT_M);
  expect(v3(row.contact.outward_normal).distanceTo(normal)).toBeLessThan(1e-7);
  [face.triangle.a, face.triangle.b, face.triangle.c].forEach((p, i) => expect(p.distanceTo(v3(witness.vertices_world_m[i]!))).toBeLessThan(CONTACT_M));
  expect(g.native_contact.contacts.length, 'These sequential excursions have one native contact, not simultaneous two-roll support').toBe(1);
  return { mesh, point, normal, triangle: face.index, sampleTriangle: nearest(sample, point).index, kind: roll };
}
function matrices(layer: Layer) {
  return [layer.material, ...layer.hardware.parts, ...layer.receiverGuide.hardware.parts].map(mesh => {
    mesh.updateWorldMatrix(true, false);
    return { uuid: mesh.uuid, parent: mesh.parent?.uuid ?? null, matrix: mesh.matrixWorld.toArray() };
  });
}
function rejectsSafely(layer: Layer, state: CastStrandState, enabled = true, view: Parameters<Layer['apply']>[2] = 'guide') {
  const before = matrices(layer);
  expect(() => layer.apply(state, enabled, view), 'Invalid request must not commit any motion').toThrow();
  expect(matrices(layer), 'Rejected request must preserve actual last-safe specimen and guide matrices').toEqual(before);
}
function bufferHash(values: ArrayLike<number>) {
  return createHash('sha256').update(JSON.stringify(Array.from(values))).digest('hex');
}
it('uses the actual original-guide-only constructor and same8mL31/34/59 for two signed native roundtrips and natural held40/99', async () => {
  const f = await castStrandFixture();
  let layer: Layer | undefined;
  const trace: unknown[] = [];
  try {
    const sha = createHash('sha256').update(readFileSync('public/assets/steelworks/steelmaking/CAST-SLAB-lod0.glb')).digest('hex');
    expect(f.caster.userData.sourceSha256).toBe(sha);
    const l = layer = createCastStrandScene(f.mold, f.receivedMold, f.world, { installationProfile: 'original-guide-only' });
    f.world.add(l.group, l.comparison);
    const sources: Mesh[] = [];
    f.caster.traverse(object => { if (object instanceof Mesh) sources.push(object); });
    const originalSources = () => sources.map(mesh => {
      mesh.updateWorldMatrix(true, false);
      return { uuid: mesh.uuid, geometry: mesh.geometry.uuid, parent: mesh.parent?.uuid ?? null,
        matrix: mesh.matrixWorld.toArray(), position: bufferHash(mesh.geometry.getAttribute('position').array),
        index: mesh.geometry.index ? bufferHash(mesh.geometry.index.array) : null,
        instance: mesh instanceof InstancedMesh ? bufferHash(mesh.instanceMatrix.array) : null };
    });
    const sourceBefore = originalSources();
    const absent = () => {
      const installed: string[] = [];
      f.world.traverse(object => {
        if (object.name === 'castStrandG08IndependentSeatedReceiver' || object instanceof Mesh && object.name.startsWith('castStrandG08:')) installed.push(object.name);
      });
      expect(installed, 'Original-guide-only must never construct any new receiver/native installation, even hidden').toEqual([]);
    };
    absent();
    const evidenceRoot = process.env.ASSET_LOADER_EVIDENCE_ROOT;
    if (evidenceRoot) writeFileSync(join(dirname(evidenceRoot), 'cast-strand-g08-guide-roundtrips-checkpoint.json'), JSON.stringify({ checkpoint: 'actual-original-guide-only-construction',
      installation_profile: l.observe().installation_profile, actual_source_root_uuid: f.caster.uuid, actual_source_sha256: sha, source_initial: sourceBefore, new_hardware_installed: false, runtime_scene_executed: true, browser_executed: false }, null, 2));
    const sample = f.mold.receiver, geometry = sample.geometry, uuid = sample.uuid, geometryUuid = geometry.uuid;
    const identity = () => {
      expect(l.material).toBe(sample); expect(sample.uuid).toBe(uuid); expect(sample.geometry).toBe(geometry); expect(geometry.uuid).toBe(geometryUuid);
      expect(sample.userData.source_sample_uuid).toBe(l.receipt.source_sample_uuid);
      expect(volume(sample), 'Independent actual indexed world-triangle volume').toBeCloseTo(8e-6, 12);
    };
    const key = castStrandBindingKey(l.receipt), epoch = 10;
    expect(castStrandAdmissionReady({ ready: true, moldState: f.receivedMold, moldReceipt: f.mold.receipt, receipt: l.receipt })).toBe(true);
    let state = initialCastStrandState(key, epoch, 'original-guide-only');
    expect(state.installation_profile).toBe('original-guide-only');
    expect(startCastStrandG08(state, true, null)).toBe(state);
    // Canonical existing receiver-guide source test's release/confirmation helpers.
    state = advanceCastStrand(startCastStrand(state, true), 31);
    let actual = l.apply(state, true, 'guide'); identity(); absent();
    expect(actual.elapsed_s).toBe(31); expect(actual.receipt_verified).toBe(true);
    state = confirmCastStrand(state, { bindingKey: key, epoch, supported: actual.receipt_verified, first_withdrawal_receipt: actual.first_withdrawal_receipt }); l.apply(state, true, 'guide');
    state = startCastStrandPostFinish(state, true); l.apply(state, true, 'guide');
    state = advanceCastStrand(state, 3); actual = l.apply(state, true, 'guide');
    state = confirmCastStrand(state, { bindingKey: key, epoch, supported: false, post_finish_supported: actual.post_finish.receipt_verified });
    actual = l.apply(state, true, 'guide'); identity(); absent();
    expect(actual.post_finish.total_elapsed_s).toBe(34); expect(actual.post_finish.receipt_verified).toBe(true);
    const firstHistory = JSON.stringify(actual.first_withdrawal_receipt), postHistory = JSON.stringify(actual.post_finish_receipt);
    state = startCastStrandReceiverGuide(state, true); l.apply(state, true, 'guide');
    for (let step = 1; step <= 250; step++) {
      state = advanceCastStrand(state, step / 10 - state.receiver_guide.elapsed_s);
      actual = l.apply(state, true, 'guide'); absent();
    }
    expect(actual.receiver_guide.receipt_verified).toBe(true);
    state = confirmCastStrand(state, { bindingKey: key, epoch, supported: false, receiver_guide_supported: actual.receiver_guide.receipt_verified });
    actual = l.apply(state, true, 'guide'); identity(); absent();
    expect(state.receiver_guide).toMatchObject({ status: 'finished', elapsed_s: 25, total_elapsed_s: 59, receipt_verified: true });
    if (evidenceRoot) writeFileSync(join(dirname(evidenceRoot), 'cast-strand-g08-guide-roundtrips-checkpoint.json'), JSON.stringify({ checkpoint: 'actual-unchanged-original-guide59',
      actual_source_root_uuid: f.caster.uuid, actual_source_sha256: sha, new_hardware_installed: false, actual, browser_executed: false }, null, 2));
    expect(actual.material.position_m).toEqual([expect.closeTo(538.71300099013, 10), expect.closeTo(3.442143249358071, 10), 10]);
    const homeMatrix = sample.matrixWorld.clone(), home = frame(sample), guideHistory = JSON.stringify(requireG08(actual).prior_guide_receipt);
    const source59 = originalSources();
    expect(source59.map(({ matrix, ...row }) => row)).toEqual(sourceBefore.map(({ matrix, ...row }) => row));
    const fixed = l.receiverGuide.hardware.fixed.map(mesh => ({ uuid: mesh.uuid, matrix: mesh.matrixWorld.toArray() }));
    gravityWitness(sample, pocketContacts(sample, l.receiverGuide.hardware.pockets, false));
    expect(Math.min(...l.receiverGuide.targets.map(target => triangleGap(sample, target)))).toBeLessThan(CONTACT_M);
    const remote = f.caster.getObjectByName('arc_roll_1_1_surfacemesh');
    if (!(remote instanceof Mesh)) throw new Error('Actual first original native roll missing');
    const remoteFace = faces(remote).find(row => row.index === 125);
    if (!remoteFace) throw new Error('Original first native source triangle125 missing');
    const remoteNormal = remoteFace.triangle.getNormal(new Vector3()); expect(remoteNormal.y).toBeLessThan(0);
    const corner = home.center.clone().addScaledVector(home.t, -.05).addScaledVector(home.n, .0004).add(new Vector3(0, 0, .05));
    const dy = remoteNormal.dot(remoteFace.triangle.a.clone().sub(corner)) / remoteNormal.y;
    expect(Math.abs(dy - .6640555814484238)).toBeLessThan(CONTACT_M);
    const upperRoot = f.caster.getObjectByName('arc_roll_1_-1');
    if (!upperRoot) throw new Error('Actual second original native roll missing');
    const candidates: { mesh: Mesh; face: Face }[] = [];
    upperRoot.traverse(object => {
      if (!(object instanceof Mesh) || !/surfacemesh/.test(object.name)) return;
      const face = faces(object).find(row => row.index === 1);
      if (face && face.triangle.getNormal(new Vector3()).distanceTo(new Vector3(.9999635363382622, .008539671766353245, 3.429554309373019e-9)) < 1e-7) candidates.push({ mesh: object, face });
    });
    expect(candidates).toHaveLength(1); const upper = candidates[0]!;
    expect(upper.mesh.uuid).not.toBe(remote.uuid);
    const normal = upper.face.triangle.getNormal(new Vector3()); expect(normal.y).toBeGreaterThan(0); expect(Math.abs(normal.z)).toBeGreaterThan(1e-12);
    const upperCorner = home.center.clone().addScaledVector(home.t, -.05).addScaledVector(home.n, -.0004).add(new Vector3(0, 0, -.05));
    const xyY = .6569406304149448, dx = normal.dot(upper.face.triangle.a.clone().sub(upperCorner).sub(new Vector3(0, xyY, 0))) / normal.x;
    expect(Math.abs(dx - -.2459780519426431)).toBeLessThan(CONTACT_M);
    for (const roll of [remote, upper.mesh]) expect(l.receiverGuide.targets).not.toContain(roll);
    const pinned = [...new Set([...l.receiverGuide.targets, remote, upper.mesh])], nativeBuffers = pinned.map(sourceBuffer);
    const prepared = requireG08(actual);
    expect(prepared.program).toMatchObject({ revision: 'g08-guide-native-roundtrips-hold-v1', digest_sha256: DIGEST, duration_s: 40, stops_s: STOPS });
    expect(prepared).toMatchObject({ installation_profile: 'original-guide-only', selected_capability: 'original-guide-native-roundtrips-only', new_hardware_installed: false, prefix_qualified: true, receipt: null, receipt_verified: false, full_receiver_transfer_receipt: null });
    expect(Object.keys(prepared.native_visit_receipts), 'Preflight cannot mint actual dwell history').toEqual([]);
    expect(canStartCastStrandG08(state, prepared)).toBe(true);
    expect(startCastStrandG08(state, false, prepared)).toBe(state);
    expect(canStartCastStrandG08({ ...state, installation_profile: 'native-v5' }, prepared), 'No cross-branch admission').toBe(false);
    for (const bad of [{ ...prepared, epoch: epoch + 1 }, { ...prepared, source_geometry_uuid: 'foreign' }, { ...prepared, prior_guide_receipt: null }, { ...prepared, prefix_qualified: false }, { ...prepared, new_hardware_installed: true }]) {
      expect(canStartCastStrandG08(state, bad)).toBe(false); expect(startCastStrandG08(state, true, bad)).toBe(state);
    }
    state = startCastStrandG08(state, true, prepared); expect(state.g08_receiver.status).toBe('running');
    rejectsSafely(l, state, false); rejectsSafely(l, state, true, 'source');
    rejectsSafely(l, { ...state, g08_receiver: { ...state.g08_receiver, program: { ...prepared.program, digest_sha256: '0'.repeat(64) } } });
    actual = l.apply(state, true, 'guide');
    const visited = new Set<number>(), dwellMatrices = new Map<string, number[]>();
    let previousDelta = new Vector3();
    for (let tick = 0; state.g08_receiver.status === 'running'; tick++) {
      if (tick > 412) throw new Error('Real controller failed to reach bounded40s endpoint');
      const next = advanceCastStrand(state, .1);
      expect(next.g08_receiver.elapsed_s).toBeGreaterThan(state.g08_receiver.elapsed_s);
      actual = l.apply(next, true, 'guide'); state = next;
      const g = requireG08(actual), elapsed = state.g08_receiver.elapsed_s, delta = frame(sample).center.clone().sub(home.center);
      absent();
      expect(l.material).toBe(sample); expect(sample.geometry).toBe(geometry);
      expect(actual.support.valid).toBe(true); expect(actual.originals_preserved).toBe(true);
      expect(g).toMatchObject({ installation_profile: 'original-guide-only', selected_capability: 'original-guide-native-roundtrips-only', new_hardware_installed: false,
        prefix_qualified: true, physical_support_verified: true, current_owner: 'local_receiver_guide', receipt: null, receipt_verified: false, full_receiver_transfer_receipt: null });
      expect(g.reactions.old_guide_weight_fraction).toBe(1); expect(g.reactions.new_receiver_weight_fraction).toBe(0);
      expect(JSON.stringify(actual.first_withdrawal_receipt)).toBe(firstHistory); expect(JSON.stringify(actual.post_finish_receipt)).toBe(postHistory);
      if (elapsed > 18 && elapsed <= 24 || elapsed > 32 && elapsed <= 38) {
        expect(Math.abs(delta.x)).toBeLessThan(CONTACT_M);
        expect(elapsed <= 24 ? delta.y - previousDelta.y : previousDelta.y - delta.y).toBeGreaterThanOrEqual(-CONTACT_M);
      }
      if (elapsed > 24 && elapsed <= 32) {
        expect(Math.abs(delta.y - xyY)).toBeLessThan(CONTACT_M);
        if (elapsed <= 27) expect(delta.x - previousDelta.x).toBeLessThanOrEqual(CONTACT_M);
        if (elapsed > 29) expect(delta.x - previousDelta.x).toBeGreaterThanOrEqual(-CONTACT_M);
      }
      previousDelta = delta;
      const dwell = elapsed >= 7 && elapsed <= 9 ? 'native-y' : elapsed >= 16 && elapsed <= 18 ? 'g08-return-1' : elapsed >= 27 && elapsed <= 29 ? 'native-xy' : elapsed >= 38 && elapsed <= 40 ? 'g08-return-2' : null;
      if (dwell) {
        const matrix = sample.matrixWorld.toArray(), prior = dwellMatrices.get(dwell);
        if (prior) expect(matrix, `${dwell}: actual stable supported dwell, no time-only receipt`).toEqual(prior); else dwellMatrices.set(dwell, matrix);
      }
      if (!STOPS.includes(elapsed)) continue;
      visited.add(elapsed); identity(); expect(originalSources()).toEqual(source59);
      expect(pinned.map(sourceBuffer)).toEqual(nativeBuffers);
      expect(l.receiverGuide.hardware.fixed.map(mesh => ({ uuid: mesh.uuid, matrix: mesh.matrixWorld.toArray() }))).toEqual(fixed);
      gravityWitness(sample, pocketContacts(sample, l.receiverGuide.hardware.pockets, false));
      expect(g.continuous_sweep?.valid).toBe(true);
      if (elapsed === 7 || elapsed === 9) {
        expect(delta.distanceTo(new Vector3(0, dy, 0))).toBeLessThan(CONTACT_M);
        expect(reportedNative(sample, remote, g, 'arc_roll_1_1').normal.y).toBeLessThan(0);
        for (const old of l.receiverGuide.targets) expect(triangleGap(sample, old)).toBeGreaterThan(CONTACT_M);
      }
      if (elapsed === 27 || elapsed === 29) {
        expect(delta.distanceTo(new Vector3(dx, xyY, 0))).toBeLessThan(CONTACT_M);
        expect(reportedNative(sample, upper.mesh, g, 'arc_roll_1_-1').normal.y).toBeGreaterThan(0);
        for (const other of [...l.receiverGuide.targets, remote]) expect(triangleGap(sample, other)).toBeGreaterThan(CONTACT_M);
      }
      if ([16, 18, 38, 40].includes(elapsed)) expect(sample.matrixWorld.equals(homeMatrix), 'Both real returns restore exact original guide59 matrix').toBe(true);
      if (elapsed === 24 || elapsed === 32) expect(delta.distanceTo(new Vector3(0, xyY, 0))).toBeLessThan(CONTACT_M);
      for (const [end, kind, first] of [[9, 'native-y', 7], [18, 'g08-return-1', 16], [29, 'native-xy', 27], [40, 'g08-return-2', 38]] as const) if (elapsed === end) {
        const visit = g.native_visit_receipts[kind];
        if (!visit) throw new Error(`${kind}: actual2s dwell receipt absent`);
        expect(visit).toMatchObject({ first_elapsed_s: first, last_verified_elapsed_s: end, held_s: 2 });
        expect(visit.material_world_matrix).toEqual(sample.matrixWorld.toArray());
        const source = pinned.find(mesh => mesh.uuid === visit.mesh_uuid); if (!source) throw new Error('Dwell source must be actual original roll');
        expect(visit.geometry_uuid).toBe(source.geometry.uuid);
        const face = faces(source).find(row => row.index === visit.triangle); if (!face) throw new Error('Dwell triangle absent from actual source');
        expect(face.triangle.closestPointToPoint(v3(visit.point_m), new Vector3()).distanceTo(v3(visit.point_m))).toBeLessThan(CONTACT_M);
        expect(nearest(sample, v3(visit.point_m)).gap).toBeLessThan(CONTACT_M);
        expect(face.triangle.getNormal(new Vector3()).distanceTo(v3(visit.normal))).toBeLessThan(CONTACT_M);
      }
      if (elapsed === 9) {
        const paused = pauseCastStrand(state), before = matrices(l); l.apply(paused, true, 'source');
        expect(advanceCastStrand(paused, .1)).toBe(paused); expect(matrices(l)).toEqual(before);
        state = startCastStrandG08(paused, true, requireG08(l.observe())); expect(state.g08_receiver.status).toBe('running'); l.apply(state, true, 'guide');
        rejectsSafely(l, { ...state, epoch: epoch + 1 });
        rejectsSafely(l, { ...state, installation_profile: 'native-v5' });
        rejectsSafely(l, { ...state, g08_receiver: { ...state.g08_receiver, elapsed_s: elapsed + .2, total_elapsed_s: 59 + elapsed + .2 } });
      }
      trace.push({ elapsed_s: elapsed, total_elapsed_s: 59 + elapsed, material_world_matrix: sample.matrixWorld.toArray(), actual: g });
    }
    expect([...visited]).toEqual(STOPS);
    expect(state.g08_receiver.status).toBe('verifying');
    const final = requireG08(actual);
    expect(final).toMatchObject({ status: 'held', elapsed_s: 40, prefix_receipt_verified: true, receipt: null, receipt_verified: false, full_receiver_transfer_receipt: null });
    expect(final.prefix_receipt).toMatchObject({ kind: 'native-roundtrips-held', binding_key: key, epoch, source_sample_uuid: l.receipt.source_sample_uuid,
      source_receiver_uuid: uuid, source_geometry_uuid: geometryUuid, program_revision: prepared.program.revision, program_sha256: DIGEST, elapsed_s: 40, total_elapsed_s: 99 });
    expect(Object.keys(final.prefix_receipt!.dwell_receipts).sort()).toEqual(['native-y', 'g08-return-1', 'native-xy', 'g08-return-2'].sort());
    state = confirmCastStrand(state, { bindingKey: key, epoch, supported: false, g08_receiver: final });
    expect(state.g08_receiver).toMatchObject({ status: 'held', elapsed_s: 40, total_elapsed_s: 99, receipt_verified: false, prefix_receipt_verified: true });
    actual = l.apply(state, true, 'guide');
    expect(actual.current_owner).toBe('local_receiver_guide'); expect(actual.support.valid).toBe(true);
    expect(actual.physical_handoff).toBe('ORIGINAL_GUIDE_NATIVE_ROUNDTRIPS_HELD');
    expect(sample.matrixWorld.equals(homeMatrix)).toBe(true);
    const held = matrices(l); expect(advanceCastStrand(state, 100)).toBe(state);
    for (let repeat = 0; repeat < 3; repeat++) { l.apply(state, true, 'guide'); expect(matrices(l)).toEqual(held); absent(); }
    rejectsSafely(l, { ...state, g08_receiver: { ...state.g08_receiver, status: 'running', elapsed_s: 40.1, total_elapsed_s: 99.1 } });
    rejectsSafely(l, { ...state, g08_receiver: { ...state.g08_receiver, status: 'finished', receipt_verified: true } });
    const output = process.env.ASSET_LOADER_EVIDENCE_ROOT;
    if (output) writeFileSync(join(dirname(output), 'cast-strand-g08-guide-roundtrips-source.json'), JSON.stringify({ kind: 'actual-original-guide-only-source-scene',
      actual_source_sha256: sha, source_initial: sourceBefore, source_guide59: source59, source_after: originalSources(), nativeBuffers, first31: JSON.parse(firstHistory), post34: JSON.parse(postHistory),
      guide59: JSON.parse(guideHistory), trace, final: requireG08(actual), state: state.g08_receiver, new_hardware_installed: false,
      independent_browser_qa: false, industrial_stiffness_or_foundation_claimed: false }, null, 2));
    // Last destructive negative: mutating the real original source must revoke
    // current receipts and reject forward motion with all accepted poses restored.
    const positions = remote.geometry.getAttribute('position'), beforeX = positions.getX(0), safe = matrices(l);
    try {
      positions.setX(0, beforeX + .001);
      rejectsSafely(l, state);
      expect(matrices(l)).toEqual(safe);
    } finally { positions.setX(0, beforeX); }
  } finally { layer?.dispose(); f.cleanup(); }
}, 240000);
