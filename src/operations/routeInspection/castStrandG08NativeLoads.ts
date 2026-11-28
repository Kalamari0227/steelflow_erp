import { Vector3 } from 'three';
import type { Mesh } from 'three';
import type { CastStrandG08NativeAnchorBodies } from './castStrandG08NativeAnchor';
import { G08_NATIVE_SOURCE_ROLES } from './castStrandG08NativeBinding';
import { CastStrandGeometryError } from './castStrandDesign';
import { createCastStrandG08Coupled } from './castStrandG08Coupled';
import { createCastStrandG08Loads } from './castStrandG08Loads';
import { createCastStrandG08NativeMount } from './castStrandG08NativeMount';
import type { G08NativeMountContact } from './castStrandG08NativeMount';
import { castStrandG08Mass, solveCastStrandG08Wrench } from './castStrandG08Solver';
import { CAST_STRAND_G08_PROGRAM as program } from './castStrandG08Program';

type Assembly = {
  readonly anchor: CastStrandG08NativeAnchorBodies; readonly receiverDynamic: readonly Mesh[]; readonly senderParts: readonly Mesh[];
  readonly stemInterfaces: readonly { readonly side: number; readonly point: () => Vector3 }[]; readonly senderMassEnvelopeKg: ReadonlyMap<Mesh, number>; readonly specimen: Mesh; readonly pose: (time: number) => unknown;
};
type Segment = { readonly start: number; readonly end: number; readonly delta: ReadonlyMap<Mesh, Vector3> };
/** Installs no fixture and moves no source. Only the already mounted real native package can supply contact handles. */
export function prepareCastStrandG08NativeLoads(a: Assembly) {
  const actual = a.anchor.observe();
  if (!actual.geometry_valid || !actual.native_bearing_valid || !actual.support_path_valid || !actual.material_union_final) throw new CastStrandGeometryError('Final actual native source/stem material path is required; discovery geometry cannot qualify loads');
  const normalize = (row: typeof actual.contacts[number], index: number): G08NativeMountContact => {
    const source = a.anchor.source_handles.find(h => h.mesh.uuid === row.source_mesh_uuid && (h.instanceIndex ?? null) === row.source_instance_index)?.mesh;
    const fixture = a.anchor.parts.find(mesh => mesh.uuid === row.body_mesh_uuid);
    if (!row.valid || !source || !fixture || !row.source_normal || row.source_triangle === null || row.body_triangle === null) throw new CastStrandGeometryError('Actual native source/body triangle contact is incomplete');
    const role = G08_NATIVE_SOURCE_ROLES[row.source_semantic];
    if (row.boundary === 'original-native' && !role) throw new CastStrandGeometryError('Actual original support source has no approved explicit role');
    return { key: `${row.name}:${index}`, point: new Vector3(...row.point_m), normal: new Vector3(...row.source_normal), source,
      source_semantic: row.source_semantic, source_role: role ?? 'structural-boss', source_instance_index: row.source_instance_index, fixture, source_triangle: row.source_triangle, fixture_triangle: row.body_triangle };
  };
  const contacts = actual.contacts.filter(row => row.boundary === 'original-native').map(normalize), mount = createCastStrandG08NativeMount(contacts);
  const oldContacts = actual.contacts.filter(row => row.boundary === 'retained-old-cap').map(normalize);
  if (!oldContacts.length) throw new CastStrandGeometryError('Actual native-to-retained-old-cap positive bearing path is required');
  const oldColumns = oldContacts.map(c => { const force = c.normal.clone().negate(); return [...force.toArray(), ...c.point.clone().sub(mount.reference).cross(force).toArray()]; });
  const oldBasis = [0, 1, 2, 3, 4, 5].flatMap(axis => [-1, 1].map(sign => {
    const proof = solveCastStrandG08Wrench(oldColumns, Array.from({ length: 6 }, (_, i) => i === axis ? sign : 0));
    return { axis, sign, valid: proof.valid && proof.rank === 6, magnitudes_N_per_unit: proof.magnitudes, residual: proof.residual };
  }));
  if (!mount.positive_span.valid || oldBasis.some(row => !row.valid)) throw new CastStrandGeometryError('Actual native/old-cap positive bearing cone lacks independent six-axis restraint');
  const coupled = createCastStrandG08Coupled({ carriers: a.anchor.stems, native: contacts, caps: oldContacts, reference: mount.reference });
  const fixedTargets = coupled.carriers.map(({ mesh }) => {
    const facts = castStrandG08Mass(mesh), force = new Vector3(0, facts.volume_m3 * 7850 * 9.81, 0);
    return [...force.toArray(), ...facts.center.sub(mount.reference).cross(force).toArray()];
  });
  const loaded = [...a.receiverDynamic, ...a.senderParts], masses = new Map<Mesh, number>(a.senderMassEnvelopeKg), segments: Segment[] = [];
  let previousTime = 0, previous = new Map<Mesh, Vector3>();
  try {
    for (const time of [0, ...program.stops_s]) {
      a.pose(time); const current = new Map<Mesh, Vector3>();
      for (const mesh of loaded) {
        const facts = castStrandG08Mass(mesh); current.set(mesh, facts.center);
        masses.set(mesh, Math.max(masses.get(mesh) ?? 0, facts.volume_m3 * 7850));
      }
      current.set(a.specimen, castStrandG08Mass(a.specimen).center);
      if (time > previousTime) {
        const delta = new Map<Mesh, Vector3>();
        for (const [mesh, point] of current) { const before = previous.get(mesh); if (!before) throw new CastStrandGeometryError('Actual native load body disappears between phases'); delta.set(mesh, point.clone().sub(before)); }
        segments.push({ start: previousTime, end: time, delta });
      }
      previous = current; previousTime = time;
    }
  } finally { a.pose(0); }
  const receiverMasses = new Map([...masses].filter(([mesh]) => a.receiverDynamic.includes(mesh))), senderMasses = new Map([...masses].filter(([mesh]) => a.senderParts.includes(mesh)));
  const common = { densityKgM3: 7850, reference: mount.reference, specimenWeightN: 1, gravity: 9.81 };
  const receiver = createCastStrandG08Loads({ ...common, fixed: a.anchor.fixed, loaded: a.receiverDynamic, massEnvelopeKg: receiverMasses });
  const sender = createCastStrandG08Loads({ ...common, fixed: [], loaded: a.senderParts, massEnvelopeKg: senderMasses });
  const acceleration = (time: number) => {
    const segment = segments.find(row => time > row.start && time < row.end), out = new Map<Mesh, Vector3>(); if (!segment) return out;
    const duration = segment.end - segment.start, u = (time - segment.start) / duration;
    for (const [mesh, delta] of segment.delta) out.set(mesh, delta.clone().multiplyScalar((6 - 12 * u) / duration ** 2)); return out;
  };
  const evaluate = ({ fraction, accelerations, extensionEnds = new Map(), payload = 1 }: { readonly fraction: number; readonly accelerations: ReadonlyMap<Mesh, Vector3>; readonly extensionEnds?: ReadonlyMap<Mesh, number>; readonly payload?: number }) => {
    const receiverRequired = receiver.required(a.specimen, fraction * payload, accelerations, extensionEnds), senderRequired = sender.required(a.specimen, (1 - fraction) * payload, accelerations, extensionEnds);
    const nodes = [...a.stemInterfaces].sort((x, y) => x.side - y.side).map(row => row.point());
    const moving = receiverRequired.wrench.map((value, axis) => value - fixedTargets.reduce((sum, target) => sum + (target[axis] ?? 0), 0));
    const zero = [0, 0, 0, 0, 0, 0], receiverCoupled = coupled.evaluate({ fixed: fixedTargets, old: zero, moving, nodes });
    const senderCoupled = coupled.evaluate({ fixed: [zero, zero], old: senderRequired.wrench, moving: zero, nodes });
    const receiverProof = mount.evaluate(receiverRequired.wrench, 'receiver-frame', receiverCoupled.native_magnitudes_N), senderProof = mount.evaluate(senderRequired.wrench, 'old-guide-frame', senderCoupled.native_magnitudes_N);
    const cap = solveCastStrandG08Wrench(oldColumns, senderRequired.wrench);
    return { valid: receiverProof.valid && senderProof.valid && receiverCoupled.valid && senderCoupled.valid, receiver: receiverProof, sender: senderProof,
      coupled_receiver: receiverCoupled, coupled_sender: senderCoupled, old_cap_positive_bearing: { valid: receiverCoupled.valid && senderCoupled.valid, rank: cap.rank, contact_count: oldContacts.length, force_residual_N: cap.force_residual_W, moment_residual_Nm: cap.moment_residual_Wm, magnitudes_N: cap.magnitudes },
      anchors: [...receiverProof.anchors, ...senderProof.anchors], force_residual_N: Math.max(receiverProof.force_residual_N, senderProof.force_residual_N, receiverCoupled.force_residual_N, senderCoupled.force_residual_N), moment_residual_Nm: Math.max(receiverProof.moment_residual_Nm, senderProof.moment_residual_Nm, receiverCoupled.moment_residual_Nm, senderCoupled.moment_residual_Nm),
      receiver_mass_kg: receiverRequired.total_mass_kg, sender_mass_kg: senderRequired.total_mass_kg, required_source_wrench_N_Nm: receiverRequired.wrench.map((value, i) => value + (senderRequired.wrench[i] ?? 0)),
      measured: false, semantics: 'admissible reaction family on the actual native contact graph; specimen split is a witness parameter, not sensed allocation' };
  };
  return { mount, receiver, sender, evaluate, acceleration, segments, loaded, masses, old_cap_positive_basis: oldBasis, coupled_certificate: coupled.certificate, package_sha256: actual.geometry_sha256, asset_sha256: actual.asset_sha256 };
}
