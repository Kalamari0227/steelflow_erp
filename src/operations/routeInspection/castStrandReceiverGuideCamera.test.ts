import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Box3, DoubleSide, Mesh, MeshBasicMaterial, OrthographicCamera, Raycaster, Scene, Triangle, Vector2, Vector3 } from 'three';
import type { Object3D } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { expect, it } from 'vitest';
import { castStrandFixture } from './castStrandTestFixture';
import { createCastStrandViewport } from './castStrandViewport';
import { castStrandBindingKey } from './castStrandBinding';
import type { CastStrandReceipt } from './castStrandBinding';
import { advanceCastStrand, confirmCastStrand, initialCastStrandState, startCastStrand, startCastStrandPostFinish, startCastStrandReceiverGuide } from './castStrandState';
import type { CastStrandCompletionProof, CastStrandState, CastStrandView } from './castStrandState';

it('keeps the guide path in front of native columns without clipping or hiding original geometry', async () => {
  const f = await castStrandFixture(), scene = new Scene(); scene.add(f.world);
  const camera = new OrthographicCamera(), canvas = document.createElement('canvas'), controls = new OrbitControls(camera, canvas);
  let receipt: CastStrandReceipt | null = null, proof: CastStrandCompletionProof | null = null;
  const errors: string[] = [];
  const viewport = createCastStrandViewport({ scene, camera, canvas, controls }, {
    onReceipt: (value, reason) => { if (value) receipt = value; if (reason) errors.push(reason); }, onComplete: value => { proof = value; },
  });
  const apply = (state: CastStrandState, view: CastStrandView = 'follow') => viewport.apply({ mold: f.mold, moldState: f.receivedMold, active: true, width: 1037, height: 512,
    snapshot: { state, view, focused: true } });
  const getReceipt = (): CastStrandReceipt => { if (!receipt) throw new Error('Actual strand receipt required'); return receipt; };
  const getProof = (): CastStrandCompletionProof => { if (!proof) throw new Error('Actual completion proof required'); return proof; };
  const visible = (object: Object3D): boolean => object.visible && (!object.parent || visible(object.parent));
  try {
    apply(initialCastStrandState());
    const key = castStrandBindingKey(getReceipt()), pending = advanceCastStrand(startCastStrand(initialCastStrandState(key, 10), true), 31);
    apply(pending); const first = confirmCastStrand(pending, getProof()); apply(first);
    const extra = startCastStrandPostFinish(first, true); apply(extra);
    const end = advanceCastStrand(extra, 3); apply(end); const finished = confirmCastStrand(end, getProof()); apply(finished);
    expect(errors).toEqual([]);
    const originals: Mesh[] = []; f.caster.traverse(object => { if (object instanceof Mesh && visible(object)) originals.push(object); });
    const visibility = originals.map(mesh => [mesh.uuid, visible(mesh)]), ray = new Raycaster();
    apply(finished, 'guide');
    expect(originals.map(mesh => [mesh.uuid, visible(mesh)])).toEqual(visibility);
    const route = [[538.45393027653, 4.204376438052, 10], [538.486902966769, 4.007113157895, 10],
      [538.664439918911, 4.03678857911, 10], [538.762453612566, 3.450409288531, 10], [538.71300099013, 3.442143249358071, 10]];
    const points = route.slice(1).flatMap((end, index) => {
      const start = route[index]; if (!start) throw new Error('Previous guide route anchor required');
      return Array.from({ length: 17 }, (_, step) => new Vector3().fromArray(start).lerp(new Vector3().fromArray(end), step / 16).add(new Vector3(.0004, 0, 0)));
    });
    const blockers = () => points.map(point => {
      const ndc = point.clone().project(camera); ray.setFromCamera(new Vector2(ndc.x, ndc.y), camera);
      return ray.intersectObjects(originals, false).filter(hit => hit.distance < ray.ray.origin.distanceTo(point) - .001).map(hit => hit.object.name);
    });
    const actual = { offset: camera.position.clone().sub(controls.target).toArray(), blockers: blockers() };
    const output = process.env.ASSET_LOADER_EVIDENCE_ROOT;
    if (output) writeFileSync(join(dirname(output), 'guide-camera-occlusion.json'), JSON.stringify({ actual, original_mesh_count: originals.length, method: 'orthographic rays through actual sample center path to visible native GLB triangles; no renderer proof' }, null, 2));
    expect(actual.blockers.filter(row => row.length > 0).length, 'Native geometry must not occlude the 68 sampled path centers').toBe(0);
    for (const point of points) { const ndc = point.clone().project(camera); expect(Math.abs(ndc.x)).toBeLessThan(1); expect(Math.abs(ndc.y)).toBeLessThan(1); expect(Math.abs(ndc.z)).toBeLessThan(1); }
    expect(camera.near).toBe(.001); expect(camera.far).toBe(20);
  } finally { viewport.dispose(); controls.dispose(); f.cleanup(); }
}, 120000);


it('keeps the broad specimen face, both pockets/stops and crossbar visible throughout guide-contact including G06', async () => {
  const f = await castStrandFixture(), scene = new Scene(); scene.add(f.world);
  const camera = new OrthographicCamera(), canvas = document.createElement('canvas'), controls = new OrbitControls(camera, canvas);
  const host = document.createElement('div'), caption = document.createElement('div');
  caption.dataset.testid = 'ore-journey-caption'; host.append(canvas, caption); document.body.append(host);
  Object.defineProperties(caption, { offsetTop: { value: 12 }, offsetHeight: { value: 80 } });
  let receipt: CastStrandReceipt | null = null, proof: CastStrandCompletionProof | null = null;
  const errors: string[] = [];
  const viewport = createCastStrandViewport({ scene, camera, canvas, controls }, {
    onReceipt: (value, reason) => { if (value) receipt = value; if (reason) errors.push(reason); }, onComplete: value => { proof = value; },
  });
  const apply = (state: CastStrandState) => viewport.apply({ mold: f.mold, moldState: f.receivedMold, active: true, width: 1037, height: 512,
    snapshot: { state, view: 'guide-contact', focused: true } });
  const getReceipt = (): CastStrandReceipt => { if (!receipt) throw new Error('Actual strand receipt required'); return receipt; };
  const getProof = (): CastStrandCompletionProof => { if (!proof) throw new Error('Actual completion proof required'); return proof; };
  const visible = (object: Object3D): boolean => object.visible && (!object.parent || visible(object.parent));
  const required = (name: string): Mesh => { const mesh = scene.getObjectByName(name); if (!(mesh instanceof Mesh)) throw new Error('Actual mesh required: ' + name); return mesh; };
  const surface = (mesh: Mesh, u: readonly number[], w: readonly number[], face: 'front' | 'stop' | 'crossbar' = 'front') => {
    const position = mesh.geometry.getAttribute('position'), box = new Box3();
    for (let i = 0; i < position.count; i++) box.expandByPoint(new Vector3().fromBufferAttribute(position, i));
    return u.flatMap(x => w.map(z => new Vector3(box.min.x + (x + .5) * (box.max.x - box.min.x), face === 'stop' ? box.min.y + (z + .5) * (box.max.y - box.min.y) : box.max.y,
      face === 'stop' ? box.max.z : face === 'crossbar' ? z : box.min.z + (z + .5) * (box.max.z - box.min.z)).applyMatrix4(mesh.matrixWorld)));
  };
  const ray = new Raycaster(), widths = [1037, 512] as const, doubleSide = new MeshBasicMaterial({ side: DoubleSide });
  const boxes = new WeakMap<Mesh, { matrix: readonly number[]; box: Box3 }>();
  const meshBox = (mesh: Mesh) => {
    const cached = boxes.get(mesh);
    if (cached && cached.matrix.every((value, index) => value === mesh.matrixWorld.elements[index])) return cached.box;
    const box = new Box3().setFromObject(mesh, true); boxes.set(mesh, { matrix: mesh.matrixWorld.toArray(), box }); return box;
  };
  const inside = (point: Vector3, meshes: readonly Mesh[]) => meshes.filter(mesh => {
    if (!meshBox(mesh).containsPoint(point)) return false;
    // Separate double-sided copies test solid containment without changing any product material.
    const copy = mesh.clone(false); copy.material = doubleSide; copy.matrixWorld.copy(mesh.matrixWorld);
    ray.set(point, new Vector3(.811173, .313417, .492713).normalize()); ray.near = 1e-7; ray.far = 20;
    const distances: number[] = [];
    for (const hit of ray.intersectObject(copy, false)) if (!distances.some(d => Math.abs(d - hit.distance) < 1e-7)) distances.push(hit.distance);
    return distances.length % 2 !== 0;
  }).map(mesh => mesh.name);
  const pixels = (point: Vector3) => { const p = point.clone().project(camera); return { x: (p.x + 1) * widths[0] / 2, y: (1 - p.y) * widths[1] / 2, depth: p.z }; };
  const inspect = (points: readonly Vector3[], own: Mesh, meshes: readonly Mesh[], stencil = false) => {
    const blockers: string[] = []; let clear = 0, surface_misses = 0;
    for (const point of points) {
      const p = point.clone().project(camera); let blocked = false;
      ray.setFromCamera(new Vector2(p.x, p.y), camera); ray.near = camera.near; ray.far = point.clone().sub(ray.ray.origin).dot(ray.ray.direction) + 1e-6;
      const ownHit = ray.intersectObject(own, false)[0];
      if (!ownHit || ownHit.point.distanceTo(point) > 1e-6) surface_misses++;
      // A real 0.15mm transverse ray stencil also protects exposed patches from edge-only clearance.
      const step = .00015 / (camera.right - camera.left) * 2;
      const offsets: readonly (readonly [number, number])[] = stencil ? [[0, 0], [step, 0], [-step, 0], [0, step * 1037 / 512], [0, -step * 1037 / 512]] : [[0, 0]];
      for (const [dx, dy] of offsets) {
        ray.setFromCamera(new Vector2(p.x + dx, p.y + dy), camera);
        ray.near = camera.near; ray.far = point.clone().sub(ray.ray.origin).dot(ray.ray.direction) - 1e-7;
        const hit = ray.intersectObjects(meshes.filter(mesh => mesh !== own), false)[0];
        if (hit) { blocked = true; blockers.push(hit.object.name); break; }
      }
      if (!blocked) clear++;
    }
    return { clear, count: points.length, surface_misses, blockers: [...new Set(blockers)] };
  };
  const rows: { t: number; body: ReturnType<typeof inspect>; patches: { name: string; result: ReturnType<typeof inspect> }[];
    top: number; edge: number; area_px2: number; face_cos: number; near_depth: number; camera_inside: string[]; critical_origins_inside: string[]; target?: ReturnType<typeof inspect> }[] = [];
  try {
    apply(initialCastStrandState());
    const key = castStrandBindingKey(getReceipt()), pending = advanceCastStrand(startCastStrand(initialCastStrandState(key, 10), true), 31);
    apply(pending); const first = confirmCastStrand(pending, getProof()); apply(first);
    const extra = startCastStrandPostFinish(first, true); apply(extra);
    const end = advanceCastStrand(extra, 3); apply(end); const finished = confirmCastStrand(end, getProof()); apply(finished);
    let state = startCastStrandReceiverGuide(finished, true);
    const boundaries = [2, 4, 5, 6, 8, 12, 15, 21, 24];
    const times = [...new Set([0, ...Array.from({ length: 1000 }, (_, i) => (i + 1) / 40),
      ...boundaries.flatMap(t => [t - .000001, t, t + .000001]), 17.6418, 18.56, 18.55709999999938, 19.4733])].sort((a, b) => a - b);
    const originalMaterials = new Map<Mesh, { visible: boolean; geometry: Mesh['geometry']; material: Mesh['material']; matrix: number[] }>();
    f.caster.traverse(object => { if (object instanceof Mesh) originalMaterials.set(object, { visible: object.visible, geometry: object.geometry, material: object.material, matrix: object.matrixWorld.toArray() }); });
    for (const time of times) {
      state = advanceCastStrand(state, time - state.receiver_guide.elapsed_s); apply(state);
      if (errors.length) throw new Error(errors.join('; '));
      const allMeshes: Mesh[] = []; scene.traverse(object => { if (object instanceof Mesh && visible(object) && (Array.isArray(object.material) ? object.material : [object.material]).some(material => material.visible && material.opacity > 0)) allMeshes.push(object); });
      const sample = f.mold.receiver;
      const body = surface(sample, Array.from({ length: 9 }, (_, i) => -.44 + i * .11), Array.from({ length: 9 }, (_, i) => -.44 + i * .11));
      const patches = [{ name: 'sample exposed front patches', mesh: sample, points: surface(sample, [-.32, -.16, .16, .32], [-.15, 0, .15]) },
        ...[-1, 1].flatMap(side => ['frontBrace', 'bottomStop'].map(name => { const mesh = required(`castStrandGuide:${name}:${side}`); return { name: mesh.name, mesh, points: surface(mesh, [-.2, .2], name === 'bottomStop' ? [-.4, -.35] : [-.2, .2], name === 'bottomStop' ? 'stop' : 'front') }; })),
        { name: 'central loadCrossbar', mesh: required('castStrandGuide:loadCrossbar'), points: surface(required('castStrandGuide:loadCrossbar'), [-.2, .2], [-.03, 0, .03], 'crossbar') }];
      const criticalPoints = [...surface(sample, [-.5, .5], [-.5, .5]), ...patches.flatMap(p => p.points)];
      const origins = criticalPoints.map(point => { const p = point.clone().project(camera); ray.setFromCamera(new Vector2(p.x, p.y), camera); return ray.ray.at(camera.near, new Vector3()); });
      const rayVolume = new Box3().setFromPoints([...criticalPoints, ...origins, camera.position]).expandByScalar(.0002);
      // Conservative AABB broad phase only; every admitted occluder still uses its actual triangles/material sides.
      const meshes = allMeshes.filter(mesh => meshBox(mesh).intersectsBox(rayVolume));
      const silhouette = surface(sample, [-.5, .5], [-.5, .5]).map(pixels), critical = criticalPoints.map(pixels);
      const a = silhouette[0], b = silhouette[1], c = silhouette[2];
      if (!a || !b || !c) throw new Error('Actual projected sample quad required');
      const normal = new Vector3(0, 1, 0).transformDirection(sample.matrixWorld), direction = camera.position.clone().sub(controls.target).normalize();
      const row: typeof rows[number] = { t: time, body: inspect(body, sample, meshes), patches: patches.map(p => ({ name: p.name, result: inspect(p.points, p.mesh, meshes, true) })),
        top: Math.min(...critical.map(p => p.y)), edge: Math.min(...critical.map(p => Math.min(p.x, 1037 - p.x, 512 - p.y))),
        area_px2: Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)), face_cos: normal.dot(direction),
        near_depth: Math.min(...critical.map(p => (p.depth + 1) * (camera.far - camera.near) / 2 + camera.near)),
        camera_inside: inside(camera.position, meshes), critical_origins_inside: [...new Set(origins.flatMap(point => inside(point, meshes)))] };
      if (time === 25) {
        const actual = JSON.parse(canvas.dataset.castStrandObservation ?? '{}');
        const contact = actual.receiver_guide.target_contact.contact, target = allMeshes.find(mesh => mesh.uuid === contact.target_mesh_uuid);
        if (!target) throw new Error('Actual terminal native target required');
        const position = target.geometry.getAttribute('position'), index = target.geometry.index;
        const vertex = (corner: number) => new Vector3().fromBufferAttribute(position, index ? index.getX(contact.target_triangle * 3 + corner) : contact.target_triangle * 3 + corner).applyMatrix4(target.matrixWorld);
        const face = new Triangle(vertex(0), vertex(1), vertex(2));
        const adjacent = [.004, .008, .012].map(dz => face.closestPointToPoint(new Vector3().fromArray(contact.point_m).add(new Vector3(0, 0, -dz)), new Vector3()));
        row.target = inspect(adjacent, target, allMeshes);
        expect(adjacent.every(p => { const q = pixels(p); return q.x > 0 && q.x < 1037 && q.y > 100 && q.y < 512; })).toBe(true);
      }
      rows.push(row);
      expect(camera.near).toBe(.001); expect(camera.far).toBe(20);
    }
    for (const [mesh, before] of originalMaterials) { expect(mesh.visible).toBe(before.visible); expect(mesh.geometry).toBe(before.geometry); expect(mesh.material).toBe(before.material); expect(mesh.matrixWorld.toArray()).toEqual(before.matrix); }
    const output = process.env.ASSET_LOADER_EVIDENCE_ROOT;
    if (output) writeFileSync(join(dirname(output), 'guide-contact-visibility.json'), JSON.stringify({ offset: camera.position.clone().sub(controls.target).toArray(), times, rows,
      method: 'Actual GLB + live viewport product meshes; material-sided orthographic rays on 81 broad-face grid points and exposed specimen/pocket/stop/crossbar patches; five-ray 0.15mm stencil. Dense samples, not a continuous or GPU-render proof.' }, null, 2));
    const g06 = rows.find(row => row.t === 18.56);
    expect(g06?.body.clear, 'G06 broad gray specimen face must be visible').toBe(81);
    expect(rows.filter(row => row.body.clear / row.body.count < .7).map(row => row.t), 'Recognizable specimen body throughout 0..25').toEqual([]);
    expect(rows.flatMap(row => row.patches.filter(p => p.result.clear < (p.name === 'sample exposed front patches' ? 9 : p.result.count)).map(p => ({ t: row.t, ...p }))).slice(0, 8), 'Exposed specimen patches retain 75% coverage during physical wrist passage; pockets/stops/crossbar clear ALL geometry').toEqual([]);
    expect(rows.flatMap(row => [row.body, ...row.patches.map(p => p.result), ...(row.target ? [row.target] : [])]).reduce((sum, result) => sum + result.surface_misses, 0), 'Every central ray must hit its own actual triangle surface at the selected patch').toBe(0);
    expect([...new Set(rows.flatMap(row => [...row.camera_inside, ...row.critical_origins_inside]))], 'Camera and critical near-plane rays must stay outside actual solids').toEqual([]);
    expect([...new Set(rows.flatMap(row => row.body.blockers))].filter(name => !/^castStrand:pickup(VacuumShoe:[-1]+|WristHeader)$/.test(name)), 'Only the actual retained pickup may mask body pixels').toEqual([]);
    expect(Math.min(...rows.map(row => row.top)), '100px caption must clear critical sample/support').toBeGreaterThan(105);
    expect(Math.min(...rows.map(row => row.edge))).toBeGreaterThan(12);
    expect(Math.min(...rows.map(row => row.area_px2))).toBeGreaterThan(35000);
    expect(Math.min(...rows.map(row => row.face_cos))).toBeGreaterThan(.75);
    expect(Math.min(...rows.map(row => row.near_depth))).toBeGreaterThan(.01);
    expect(rows.at(-1)?.target?.clear, 'Original target surface adjacent to terminal contact must remain visible').toBe(3);
  } finally { viewport.dispose(); controls.dispose(); f.cleanup(); host.remove(); doubleSide.dispose(); }
}, 120000);
