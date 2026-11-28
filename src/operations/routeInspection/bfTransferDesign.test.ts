// @vitest-environment node
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { AnimationMixer, Box3, Group, LoopOnce, Mesh, Ray, Triangle, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { expect, it } from 'vitest';
import { BF_TRANSFER_DESIGN, bfTransferBox, buildBFTransferMeshes } from './bfTransferDesign';
import type { BFTransferPrimitive } from './bfTransferDesign';
import { BF_TRANSFER_DURATION_S, BF_TRANSFER_END_M, BF_TRANSFER_PHASES, sampleBFTransfer } from './bfTransferMotion';

type Obstacle = { id: string; bounds: Box3; triangles: Triangle[]; solidBox?: Box3 };
const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
async function native(id: 'CHARGE-A' | 'BF-A') {
  const path = `public/assets/steelworks/steelmaking/${id}-lod0.glb`;
  expect(sha(path)).toBe(id === 'CHARGE-A' ? BF_TRANSFER_DESIGN.sources.charge_sha256 : BF_TRANSFER_DESIGN.sources.bf_sha256);
  const bytes = readFileSync(path);
  const gltf = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
  const root = new Group(); root.position.set(id === 'CHARGE-A' ? 54 : 115, 0, 10); root.add(gltf.scene);
  const mixer = new AnimationMixer(root);
  const clip = gltf.animations.find(item => item.tracks.some(track => track.name.startsWith(id === 'CHARGE-A' ? 'charge_feed.' : 'charge_gate.')));
  if (!clip) throw new Error(`missing native gate clip ${id}`);
  const action = mixer.clipAction(clip); action.setLoop(LoopOnce, 1); action.clampWhenFinished = true; action.play();
  return {
    root,
    setTime(time: number) { action.reset().play(); mixer.setTime(time); root.updateMatrixWorld(true); },
    obstacles(): Obstacle[] {
      const result: Obstacle[] = [];
      root.traverse(node => {
        if (!(node instanceof Mesh)) return;
        const geometry = node.geometry, position = geometry.getAttribute('position'), index = geometry.index;
        const triangles: Triangle[] = [];
        for (let i = 0; i < (index?.count ?? position.count); i += 3) {
          const points = [0, 1, 2].map(k => new Vector3().fromBufferAttribute(position, index ? index.getX(i + k) : i + k).applyMatrix4(node.matrixWorld));
          triangles.push(new Triangle(points[0]!, points[1]!, points[2]!));
        }
        const bounds = new Box3().setFromPoints(triangles.flatMap(triangle => [triangle.a, triangle.b, triangle.c]));
        result.push({ id: `${id}:${node.name}`, bounds, triangles });
      });
      return result;
    },
  };
}

function partBounds(part: BFTransferPrimitive) {
  const c = Math.cos(part.rotation_xyz_rad[1]), s = Math.sin(part.rotation_xyz_rad[1]);
  const [x, y, z] = part.position_m, [sx, sy, sz] = part.size_m;
  const half = new Vector3((Math.abs(c) * sx + Math.abs(s) * sz) / 2, sy / 2, (Math.abs(s) * sx + Math.abs(c) * sz) / 2);
  return new Box3(new Vector3(x, y, z).sub(half), new Vector3(x, y, z).add(half));
}
function boxObstacle(part: BFTransferPrimitive): Obstacle {
  const b = partBounds(part);
  const vertices = [0, 1, 2, 3, 4, 5, 6, 7].map(index => new Vector3(index & 1 ? b.max.x : b.min.x, index & 2 ? b.max.y : b.min.y, index & 4 ? b.max.z : b.min.z));
  const faces = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  return { id: part.id, bounds: b, solidBox: b, triangles: faces.flatMap(([a, b, c, d]) => [new Triangle(vertices[a!]!, vertices[b!]!, vertices[c!]!), new Triangle(vertices[a!]!, vertices[c!]!, vertices[d!]!)]) };
}
function parkedHardware(): Obstacle[] {
  const design = JSON.parse(readFileSync('shared/miniature-charge-bypass.json', 'utf8')) as {
    geometry: { id: string; role: string; position_m: [number, number, number]; size_m: [number, number, number]; yaw_rad: number; motion_group: string | null }[];
    mechanisms: { phases: { frames: { parts: { id: string; position_m: [number, number, number]; size_m: [number, number, number]; yaw_rad: number }[] }[] }[] }[];
  };
  const parked = new Map(design.mechanisms.flatMap(mechanism => mechanism.phases.at(-1)!.frames.at(-1)!.parts.map(part => [part.id, part] as const)));
  return design.geometry.map(part => {
    const pose = part.motion_group ? parked.get(part.id) : part;
    if (!pose) throw new Error(`missing parked original part ${part.id}`);
    expect(Math.abs(Math.sin(pose.yaw_rad))).toBeLessThan(1e-10);
    return boxObstacle({ ...bfTransferBox('unused', part.role, pose.position_m, pose.size_m), id: part.id });
  });
}

function collision(bounds: Box3, obstacle: Obstacle) {
  const box = bounds.clone().expandByScalar(-1e-7);
  if (!box.intersectsBox(obstacle.bounds)) return false;
  if (obstacle.solidBox) return box.intersectsBox(obstacle.solidBox);
  if (obstacle.triangles.some(triangle => box.intersectsTriangle(triangle))) return true;
  const center = box.getCenter(new Vector3());
  const ray = new Ray(center, new Vector3(1, .0000031, .0000017).normalize()), hits: number[] = [];
  for (const triangle of obstacle.triangles) {
    const point = ray.intersectTriangle(triangle.a, triangle.b, triangle.c, false, new Vector3());
    if (point) hits.push(point.distanceTo(center));
  }
  return hits.sort((a, b) => a - b).filter((distance, index, values) => index === 0 || distance - values[index - 1]! > 1e-7).length % 2 === 1;
}

it('sweeps every finite part and the unchanged 20mm sample against native geometry and all parked apparatus', async () => {
  const [charge, bf] = await Promise.all([native('CHARGE-A'), native('BF-A')]);
  const parked = parkedHardware(), staticParts = buildBFTransferMeshes(sampleBFTransfer(0)).static;
  const failures: string[] = [];
  let checked = 0;
  for (const phase of BF_TRANSFER_PHASES) {
    const start = sampleBFTransfer(phase.start_s), end = sampleBFTransfer(phase.end_s);
    charge.setTime(start.charge_clip_time_s); bf.setTime(start.gate_clip_time_s);
    const obstacles = [...charge.obstacles(), ...bf.obstacles(), ...parked];
    charge.setTime(end.charge_clip_time_s); bf.setTime(end.gate_clip_time_s);
    const endpoints = [...charge.obstacles(), ...bf.obstacles()];
    for (const obstacle of obstacles) {
      const endpoint = endpoints.find(item => item.id === obstacle.id);
      if (endpoint && !obstacle.bounds.equals(endpoint.bounds)) {
        obstacle.bounds.union(endpoint.bounds);
        obstacle.triangles.push(...endpoint.triangles);
        obstacle.solidBox = obstacle.bounds.clone();
      }
    }
    const sweep = new Map<string, Box3>();
    const rotating = phase.start_pose.yaw_rad !== phase.end_pose.yaw_rad;
    const steps = rotating ? 128 : 1;
    for (let step = 0; step <= steps; step++) {
      const state = sampleBFTransfer(phase.start_s + phase.duration_s * step / steps);
      const parts = [...state.parts, bfTransferBox('sample', 'same_sample', state.position_m, [.02, .02, .02], state.rotation_xyz_rad[1])];
      for (const part of parts) {
        const bounds = partBounds(part), prior = sweep.get(part.id);
        if (prior) prior.union(bounds); else sweep.set(part.id, bounds);
      }
    }
    for (const [id, bounds] of sweep) {
      const rotates = id === 'bf-transfer:sample'
        ? start.rotation_xyz_rad[1] !== end.rotation_xyz_rad[1]
        : start.parts.find(part => part.id === id)!.rotation_xyz_rad[1] !== end.parts.find(part => part.id === id)!.rotation_xyz_rad[1];
      if (rotating && rotates) bounds.expandByScalar(.001);
      for (const part of staticParts) {
        checked++;
        if (collision(bounds, boxObstacle(part))) failures.push(`${phase.id} ${id} -> new ${part.id}`);
      }
      for (const obstacle of obstacles) {
        checked++;
        if (collision(bounds, obstacle)) failures.push(`${phase.id} ${id} -> ${obstacle.id}`);
      }
    }
    for (const part of staticParts) {
      for (const obstacle of obstacles) {
        checked++;
        if (collision(partBounds(part), obstacle)) failures.push(`static ${part.id} -> ${obstacle.id}`);
      }
    }
  }
  const receipt = { status: failures.length ? 'FAIL' : 'PASS', checked, phases: BF_TRANSFER_PHASES.length, native_and_parked: parked.length, failures: [...new Set(failures)], duration_s: BF_TRANSFER_DURATION_S, static_parts: staticParts.length, dynamic_parts: sampleBFTransfer(0).parts.length };
  if (process.env.TMPDIR) writeFileSync(join(dirname(process.env.TMPDIR), 'evidence', 'bf-transfer-sweep.json'), JSON.stringify(receipt, null, 2));
  expect(receipt.failures).toEqual([]);
}, 30_000);

it('uses the actual BF mixer travel, blocked closed seal, and complete annular floor footprint', async () => {
  const bf = await native('BF-A');
  bf.setTime(0);
  const seal = bf.root.getObjectByName('top_charge_seal')!;
  const closed = new Box3().setFromObject(seal);
  bf.setTime(1.5);
  const open = new Box3().setFromObject(seal);
  expect(open.min.y - closed.min.y).toBeCloseTo(.45, 6);
  expect(open.min.y).toBeGreaterThan(9.70);
  const fall = new Box3(new Vector3(114.34, .6100000238418579, 10.10), new Vector3(114.36, 9.59, 10.12));
  expect(closed.intersectsBox(fall)).toBe(true);
  expect(open.intersectsBox(fall)).toBe(false);
  const shell = bf.obstacles().find(item => item.id === 'BF-A:furnace_shell')!;
  let area = 0;
  const floor: { triangle: number; area_m2: number; y: number }[] = [];
  for (const [index, triangle] of shell.triangles.entries()) {
    if (triangle.getNormal(new Vector3()).y < .999 || Math.abs(triangle.a.y - (BF_TRANSFER_END_M[1] - .01)) > 1e-8) continue;
    let polygon = [triangle.a, triangle.b, triangle.c];
    for (const [axis, edge, sign] of [['x', 114.34, 1], ['x', 114.36, -1], ['z', 10.10, 1], ['z', 10.12, -1]] as const) {
      const clipped: Vector3[] = [];
      let last = polygon.at(-1);
      if (!last) break;
      for (const point of polygon) {
        const lv = sign * (last[axis] - edge), value = sign * (point[axis] - edge);
        if ((lv >= 0) !== (value >= 0)) clipped.push(last.clone().lerp(point, lv / (lv - value)));
        if (value >= 0) clipped.push(point);
        last = point;
      }
      polygon = clipped;
    }
    const origin = polygon[0];
    if (!origin) continue;
    let clippedArea = 0;
    for (let i = 1; i + 1 < polygon.length; i++) clippedArea += new Triangle(origin, polygon[i]!, polygon[i + 1]!).getArea();
    if (clippedArea > 1e-12) { area += clippedArea; floor.push({ triangle: index, area_m2: clippedArea, y: triangle.a.y }); }
  }
  expect(area).toBeCloseTo(.0004, 12);
  expect(floor.map(row => row.triangle)).toEqual([995, 996]);
  if (process.env.TMPDIR) writeFileSync(join(dirname(process.env.TMPDIR), 'evidence', 'bf-transfer-floor.json'), JSON.stringify({ closed: { min: closed.min.toArray(), max: closed.max.toArray() }, open: { min: open.min.toArray(), max: open.max.toArray() }, floor, area_m2: area }, null, 2));
});

it('parks clear of the previous terminal drop and connects all supports to ground and the rail', () => {
  const { static: parts, dynamic } = buildBFTransferMeshes(sampleBFTransfer(0));
  const priorDrop = new Box3(new Vector3(53.94, 1.52, 10.10), new Vector3(53.96, 16.02, 10.12));
  for (const part of [...parts, ...dynamic]) expect(partBounds(part).intersectsBox(priorDrop), part.id).toBe(false);
  const rail = parts.find(part => part.id === 'bf-transfer:rail')!;
  for (let index = 0; index < 7; index++) {
    const find = (suffix: string) => partBounds(parts.find(part => part.id === `bf-transfer:support:${index}:${suffix}`)!);
    const foot = find('foot'), column = find('column'), beam = find('crossmember'), lug = find('rail-lug');
    expect(foot.min.y).toBe(0);
    expect(foot.intersectsBox(column)).toBe(true);
    expect(column.intersectsBox(beam)).toBe(true);
    expect(beam.intersectsBox(lug)).toBe(true);
    expect(lug.intersectsBox(partBounds(rail))).toBe(true);
  }
});

it('supports the finite ram between four closer ropes and joins the open clamp guide and trolley drive by face contact', () => {
  const rail = partBounds(buildBFTransferMeshes(sampleBFTransfer(0)).static.find(part => part.id === 'bf-transfer:rail')!);
  for (const phase of BF_TRANSFER_PHASES) for (const fraction of [0, .5, 1]) {
    const state = sampleBFTransfer(phase.start_s + phase.duration_s * fraction);
    const part = (id: string) => partBounds(state.parts.find(row => row.id === `bf-transfer:${id}`)!);
    const ropes = state.parts.filter(row => row.role === 'reeled_taut_hoist_line').map(row => row.position_m[0]);
    const ramCenter = part('ram').getCenter(new Vector3()).x;
    expect(ramCenter).toBeGreaterThan(Math.min(...ropes)); expect(ramCenter).toBeLessThan(Math.max(...ropes));
    expect(Math.max(...ropes) - Math.min(...ropes)).toBeCloseTo(5.4, 10);
    expect(part('trolley-drive-mount').min.y).toBeCloseTo(part('trolley').max.y, 10);
    expect(part('trolley-drive-mount').max.y).toBeCloseTo(part('trolley-drive').min.y, 10);
    expect(part('head-connection').max.x).toBeCloseTo(part('ram').min.x, 10);
    expect(part('head-connection').min.y).toBeCloseTo(part('jaw-guide').max.y, 10);
    for (const sign of [-1, 1]) {
      expect(part(`rail-top-shoe:${sign}`).min.y).toBeCloseTo(rail.max.y, 10);
      expect(part(`rail-top-shoe:${sign}`).intersectsBox(rail.clone().expandByScalar(1e-9))).toBe(true);
      expect(part(`rail-bottom-shoe:${sign}`).max.y).toBeCloseTo(rail.min.y, 10);
      const nut = part(`jaw-nut:${sign}`), link = part(`jaw-link:${sign}`);
      expect(nut.getCenter(new Vector3()).x).toBeCloseTo(part('clamp-screw').getCenter(new Vector3()).x, 10);
      expect(nut.getCenter(new Vector3()).y).toBeCloseTo(part('clamp-screw').getCenter(new Vector3()).y, 10);
      expect(nut.min.x).toBeCloseTo(part('jaw-guide').max.x, 10);
      expect(nut.min.y).toBeCloseTo(link.max.y, 10);
      expect(collision(nut, boxObstacle(state.parts.find(row => row.id === 'bf-transfer:jaw-guide')!))).toBe(false);
      expect(collision(nut, boxObstacle(state.parts.find(row => row.id === 'bf-transfer:head-connection')!))).toBe(false);
      expect(collision(nut, boxObstacle(state.parts.find(row => row.id === `bf-transfer:jaw-link:${sign}`)!))).toBe(false);
    }
  }
});
