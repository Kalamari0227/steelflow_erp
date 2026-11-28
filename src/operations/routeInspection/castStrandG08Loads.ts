import { Box3, Vector3 } from 'three';
import type { Mesh } from 'three';
import { CastStrandGeometryError } from './castStrandDesign';
import { castStrandG08Mass } from './castStrandG08Solver';

type Body = { readonly mesh: Mesh; readonly mass_kg: number; readonly center: Vector3 };
type Assembly = {
  readonly fixed: readonly Mesh[]; readonly loaded: readonly Mesh[]; readonly massEnvelopeKg: ReadonlyMap<Mesh, number>;
  readonly densityKgM3: number; readonly reference: Vector3; readonly specimenWeightN: number; readonly gravity: number;
};
/** Signed external wrench required from the source. Mass comes from actual current closed triangles, with authored constant telescoping mass envelopes. */
export function createCastStrandG08Loads(assembly: Assembly) {
  const fixed: Body[] = assembly.fixed.map(mesh => {
    const actual = castStrandG08Mass(mesh);
    if (!(actual.volume_m3 > 0) || !actual.center.toArray().every(Number.isFinite)) throw new CastStrandGeometryError('G08 actual fixed body has no finite triangle mass');
    return { mesh, mass_kg: actual.volume_m3 * assembly.densityKgM3, center: actual.center };
  });
  const required = (sample: Mesh, payloadFraction: number, accelerations: ReadonlyMap<Mesh, Vector3> = new Map(), extensionEnds: ReadonlyMap<Mesh, number> = new Map()) => {
    const wrench = [0, 0, 0, 0, 0, 0], rows: { mesh_uuid: string; mass_kg: number; center_m: number[]; force_N: number[]; moment_Nm: number[] }[] = [];
    const add = (mesh: Mesh, mass: number, center: Vector3) => {
      const force = new Vector3(0, assembly.gravity, 0).add(accelerations.get(mesh) ?? new Vector3()).multiplyScalar(mass), moment = center.clone().sub(assembly.reference).cross(force);
      [...force.toArray(), ...moment.toArray()].forEach((value, i) => { const previous = wrench[i]; if (previous !== undefined) wrench[i] = previous + value; });
      rows.push({ mesh_uuid: mesh.uuid, mass_kg: mass, center_m: center.toArray(), force_N: force.toArray(), moment_Nm: moment.toArray() });
    };
    for (const row of fixed) add(row.mesh, row.mass_kg, row.center);
    for (const mesh of assembly.loaded) {
      const mass = assembly.massEnvelopeKg.get(mesh);
      if (mass === undefined || !(mass > 0)) throw new CastStrandGeometryError('G08 actual loaded body mass envelope absent');
      const actual = castStrandG08Mass(mesh), choice = extensionEnds.get(mesh);
      if (choice !== undefined) { const bounds = new Box3().setFromObject(mesh, true); actual.center.x = choice < 0 ? bounds.min.x : bounds.max.x; }
      add(mesh, mass, actual.center);
    }
    add(sample, payloadFraction * assembly.specimenWeightN / assembly.gravity, castStrandG08Mass(sample).center);
    return { wrench, bodies: rows, reference_world_m: assembly.reference.toArray(), total_mass_kg: rows.reduce((sum, row) => sum + row.mass_kg, 0), measured: false };
  };
  return { required, fixed_mass_kg: fixed.reduce((sum, row) => sum + row.mass_kg, 0), moving_mass_bound_kg: [...assembly.massEnvelopeKg.values()].reduce((sum, mass) => sum + mass, 0) };
}
