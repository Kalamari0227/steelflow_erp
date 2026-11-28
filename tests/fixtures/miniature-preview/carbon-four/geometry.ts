import { Mesh, Triangle, Vector3 } from 'three';
import type { Object3D } from 'three';
import type { FourContact, FourWitness } from './contract';
import type { FourCase } from './schema';
import { FourError } from './schema';

export function nearestWitness(node: Object3D, point: Vector3): FourWitness {
  for (
    let ancestor: Object3D | null = node;
    ancestor;
    ancestor = ancestor.parent
  )
    if (!ancestor.visible)
      throw new FourError(
        'missing_surface',
        node.userData.semantic_id ?? node.name,
      );
  if (!(node instanceof Mesh))
    throw new FourError(
      'missing_surface',
      node.userData.semantic_id ?? node.name,
    );
  const positions = node.geometry.getAttribute('position'),
    indices = node.geometry.index;
  if (!positions) throw new FourError('missing_triangles', node.name);
  const count = indices ? indices.count : positions.count;
  if (count % 3 !== 0) throw new FourError('non_triangles', node.name);
  let minimum = Infinity,
    best: FourWitness | undefined;
  const a = new Vector3(),
    b = new Vector3(),
    c = new Vector3(),
    hit = new Vector3(),
    normal = new Vector3(),
    triangle = new Triangle();
  for (let i = 0; i < count; i += 3) {
    const vi = [
      indices ? indices.getX(i) : i,
      indices ? indices.getX(i + 1) : i + 1,
      indices ? indices.getX(i + 2) : i + 2,
    ];
    a.fromBufferAttribute(positions, vi[0] ?? 0).applyMatrix4(node.matrixWorld);
    b.fromBufferAttribute(positions, vi[1] ?? 0).applyMatrix4(node.matrixWorld);
    c.fromBufferAttribute(positions, vi[2] ?? 0).applyMatrix4(node.matrixWorld);
    triangle.set(a, b, c);
    if (triangle.getArea() < 1e-15) continue;
    triangle.closestPointToPoint(point, hit);
    const distance = point.distanceToSquared(hit);
    if (distance < minimum) {
      minimum = distance;
      triangle.getNormal(normal);
      best = {
        id: String(node.userData.semantic_id),
        triangleIndex: i / 3,
        vertexIndices: vi,
        vertices: [a.toArray(), b.toArray(), c.toArray()],
        point: hit.toArray(),
        normal: normal.toArray(),
        matrixWorld: node.matrixWorld.toArray(),
        triangles: count / 3,
      };
    }
  }
  if (!best) throw new FourError('empty_surface', node.name);
  return best;
}
export function measureContacts(
  asset: FourCase,
  ids: ReadonlyMap<string, Object3D>,
  nativeFrame: number,
): FourContact[] {
  return asset.contacts.map((rule) => {
    const machine = ids.get(rule.machine),
      stock = ids.get(rule.stock);
    if (!machine || !stock) throw new FourError('contact_identity', rule.id);
    const nominal = new Vector3(...rule.local).applyMatrix4(
        machine.matrixWorld,
      ),
      a = nearestWitness(machine, nominal),
      b = nearestWitness(stock, new Vector3(...a.point));
    const machineErrorM = nominal.distanceTo(new Vector3(...a.point)),
      gapM = new Vector3(...a.point).distanceTo(new Vector3(...b.point));
    const active =
      rule.kind === 'support' ||
      (nativeFrame >= rule.frames[0] - 1e-5 &&
        nativeFrame <= rule.frames[1] + 1e-5);
    const accepted =
      !active ||
      (machineErrorM <= rule.maxGap &&
        gapM <= rule.maxGap &&
        (rule.kind !== 'support' ||
          ((a.normal[1] ?? 0) >= 0.97 &&
            (b.normal[1] ?? 0) <= -0.99 &&
            (b.point[1] ?? 0) - (a.point[1] ?? 0) >= -0.0001)));
    return {
      signedSupportGapM: (b.point[1] ?? 0) - (a.point[1] ?? 0),
      id: rule.id,
      kind: rule.kind,
      active,
      rule:
        rule.kind === 'support'
          ? 'actual-support'
          : active
            ? rule.kind === 'authored-tool-contact'
              ? 'authored-nozzle-touch-pose'
              : 'authored-working-contact'
            : asset.slug === 'wire-shears' &&
                nativeFrame > 37 &&
                nativeFrame < 61
              ? 'center-f37-is-not-first-entry-f25.53-no-fracture-claim'
              : 'authored-retraction-clearance',
      nominal: nominal.toArray(),
      machine: a,
      stock: b,
      machineErrorM,
      gapM,
      limitM: active ? rule.maxGap : null,
      accepted,
    };
  });
}
export function assertContacts(contacts: readonly FourContact[]) {
  for (const c of contacts)
    if (!c.accepted)
      throw new FourError(
        'actual_contact',
        `${c.id}: machine=${c.machineErrorM}, stock=${c.gapM}, rule=${c.rule}`,
      );
}
