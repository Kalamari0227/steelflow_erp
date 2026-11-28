import { Box3, Matrix4, PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { z } from 'zod';
import type { FactorySceneFrame } from '../../src/operations/sceneFrame';
import type * as Reader from '../fixtures/miniature-preview/node-reader';
export class MiniatureOracleError extends Error {
    readonly name = 'MiniatureOracleError';
}
function need<T>(value: T | undefined, label: string): T {
    if (value === undefined)
        throw new MiniatureOracleError(label);
    return value;
}
const vector = z.tuple([z.number(), z.number(), z.number()]), rotation = z.tuple([z.number(), z.number(), z.number(), z.number()]);
const gltfSchema = z.object({
    nodes: z.array(z.object({ extras: z.object({ semantic_id: z.string() }), children: z.array(z.number()).optional(), translation: vector.optional(), rotation: rotation.optional(), scale: vector.optional(), mesh: z.number().optional() })),
    scenes: z.array(z.object({ nodes: z.array(z.number()) })), scene: z.number(),
    meshes: z.array(z.object({ primitives: z.array(z.object({ attributes: z.record(z.string(), z.number()) })) })),
    accessors: z.array(z.object({ bufferView: z.number(), byteOffset: z.number().optional(), componentType: z.number(), count: z.number(), type: z.string(), min: z.array(z.number()).optional(), max: z.array(z.number()).optional() })),
    bufferViews: z.array(z.object({ byteOffset: z.number().optional(), byteLength: z.number(), byteStride: z.number().optional() })),
    animations: z.array(z.object({ name: z.string(), channels: z.array(z.object({ sampler: z.number(), target: z.object({ node: z.number(), path: z.string() }) })), samplers: z.array(z.object({ input: z.number(), output: z.number(), interpolation: z.string() })) })),
});
/** Independent numerical oracle: reads GLB hierarchy/animation accessors, never rendered dataset matrices or evaluateMotion. */
export function miniatureOracle(frame: FactorySceneFrame, bytes: Buffer, manifestRaw: string, codec: Pick<typeof Reader, 'parseProductionAssetManifest' | 'recipes'>) {
    const { parseProductionAssetManifest, recipes } = codec;
    if (bytes.readUInt32LE(0) !== 0x46546c67 || bytes.readUInt32LE(4) !== 2 || bytes.readUInt32LE(8) !== bytes.length)
        throw new MiniatureOracleError('GLB header');
    const length = bytes.readUInt32LE(12), gltf = gltfSchema.parse(JSON.parse(bytes.subarray(20, 20 + length).toString('utf8'))), bin = bytes.subarray(28 + length);
    const manifest = parseProductionAssetManifest(manifestRaw), asset = need(manifest.assets.find(a => a.id === 'steelflow:shear:CUT-SLAB'), 'asset');
    const authorization = need(frame.authorizations[0], 'authorization'), progress = authorization.frozen_progress;
    if (progress === null)
        throw new MiniatureOracleError('Fixed preview must have a held phase');
    const clip = need(gltf.animations.find(c => c.name === 'shear.cutting_tool'), 'source clip'), channel = need(clip.channels.find(c => c.target.path === 'translation'), 'clip channel'), sampler = need(clip.samplers[channel.sampler], 'clip sampler');
    const read = (index: number, components: number) => {
        const accessor = need(gltf.accessors[index], 'accessor'), view = need(gltf.bufferViews[accessor.bufferView], 'view');
        if (accessor.componentType !== 5126)
            throw new MiniatureOracleError('Float source accessor required');
        return Array.from({ length: accessor.count }, (_, row) => Array.from({ length: components }, (_, column) => bin.readFloatLE((view.byteOffset ?? 0) + (accessor.byteOffset ?? 0) + row * (view.byteStride ?? components * 4) + column * 4)));
    };
    const times = read(sampler.input, 1).map(row => need(row[0], 'time')), values = read(sampler.output, 3);
    const sourcePart = need(asset.moving_parts.find(p => p.id === 'cutting_tool'), 'source part');
    const serverChannel = need(authorization.channels.find(c => c.function_id === 'cutting_tool'), 'server channel');
    const recipe = need(recipes.recipes.find(r => r.id === authorization.recipe_id), 'source recipe');
    const work = need(recipe.windows.find(w => w.id === serverChannel.window_id), 'source work window');
    if (sampler.interpolation !== 'LINEAR' || times.length !== 25 || values.length !== times.length || times.some((t, i) => !Number.isFinite(t) || i > 0 && t <= need(times[i - 1], 'previous time'))
        || clip.channels.length !== 1 || need(gltf.nodes[channel.target.node], 'target node').extras.semantic_id !== 'cutting_tool'
        || serverChannel.node_id !== 'cutting_tool' || serverChannel.kind !== 'translation' || serverChannel.window_id !== 'work'
        || sourcePart.axis.some((v, i) => Math.abs(v - need(serverChannel.axis[i], 'axis')) > 1e-5))
        throw new MiniatureOracleError('Fixed clip/authority relationship');
    const local = Math.min(1, Math.max(0, (progress - work.start) / (work.end - work.start)));
    const stroke = serverChannel.start_value + (serverChannel.end_value - serverChannel.start_value) * local - sourcePart.range.rest;
    const axis = new Vector3(...sourcePart.axis), rest = new Vector3(...vector.parse(need(values[0], 'clip rest')));
    const distances = values.map(v => new Vector3(...vector.parse(v)).sub(rest).dot(axis)), maximum = Math.max(...distances), peak = distances.indexOf(maximum);
    if (Math.abs(axis.length() - 1) > 1e-5 || peak < 1 || Math.abs(maximum - (sourcePart.range.max - sourcePart.range.rest)) > 1e-5 || stroke < -1e-5 || stroke > maximum + 1e-5
        || distances.slice(1, peak + 1).some((d, i) => d < need(distances[i], 'previous displacement') - 1e-5))
        throw new MiniatureOracleError('Source downstroke bounds');
    const high = Math.max(1, distances.slice(0, peak + 1).findIndex(d => d >= stroke - 1e-8)), low = high - 1;
    const lower = need(distances[low], 'lower displacement'), upper = need(distances[high], 'upper displacement');
    const fraction = (stroke - lower) / (upper - lower), a = need(values[low], 'lower XYZ'), b = need(values[high], 'upper XYZ');
    const translation = a.map((v, i) => v + (need(b[i], 'upper XYZ component') - v) * fraction);
    const owner = need(frame.layout.owners.find(o => o.id === 'CUT-SLAB'), 'layout owner'), root = new Matrix4().compose(new Vector3(...owner.pose.position), new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), owner.pose.yaw_rad), new Vector3(1, 1, 1));
    const matrices = new Map<number, Matrix4>();
    const visit = (index: number, parent: Matrix4): void => {
        const node = need(gltf.nodes[index], 'node'), position = index === channel.target.node ? new Vector3(...z.tuple([z.number(), z.number(), z.number()]).parse(translation)) : new Vector3(...(node.translation ?? [0, 0, 0]));
        const matrix = parent.clone().multiply(new Matrix4().compose(position, new Quaternion(...(node.rotation ?? [0, 0, 0, 1])), new Vector3(...(node.scale ?? [1, 1, 1]))));
        matrices.set(index, matrix);
        for (const child of node.children ?? [])
            visit(child, matrix);
    };
    for (const index of need(gltf.scenes[gltf.scene], 'scene').nodes)
        visit(index, root);
    const nodes = gltf.nodes.map((node, index) => ({ id: node.extras.semantic_id, matrixWorld: need(matrices.get(index), 'world matrix').toArray() }));
    const matrixById = (id: string) => new Matrix4().fromArray(need(nodes.find(n => n.id === id), 'semantic node').matrixWorld), socket = need(asset.sockets.find(s => s.id === 'work'), 'work socket'), socketMatrix = matrixById(socket.node_id).multiply(new Matrix4().compose(new Vector3(...socket.transform.position_m), new Quaternion(...socket.transform.rotation_xyzw), new Vector3(1, 1, 1)));
    const material = socketMatrix.clone().multiply(new Matrix4().compose(new Vector3(...authorization.material.support_local_mm).multiplyScalar(-.001), new Quaternion(...authorization.material.orientation_xyzw), new Vector3(1, 1, 1)));
    const box = new Box3();
    for (const [index, matrix] of matrices) {
        const node = need(gltf.nodes[index], 'node');
        if (node.mesh === undefined)
            continue;
        for (const primitive of need(gltf.meshes[node.mesh], 'mesh').primitives) {
            const accessor = need(gltf.accessors[need(primitive.attributes.POSITION, 'position accessor')], 'position bounds'), min = vector.parse(accessor.min), max = vector.parse(accessor.max);
            for (const x of [min[0], max[0]])
                for (const y of [min[1], max[1]])
                    for (const z of [min[2], max[2]])
                        box.expandByPoint(new Vector3(x, y, z).applyMatrix4(matrix));
        }
    }
    const camera = new PerspectiveCamera(42, 960 / 600, .1, 100);
    camera.position.set(7, 4.5, 8);
    camera.lookAt(0, 1.3, 0);
    camera.updateMatrixWorld(true);
    const points = [];
    for (const x of [box.min.x, box.max.x])
        for (const y of [box.min.y, box.max.y])
            for (const z of [box.min.z, box.max.z])
                points.push(new Vector3(x, y, z).project(camera));
    const projected = { left: Math.max(0, Math.floor(Math.min(...points.map(p => (p.x + 1) * 480)))), right: Math.min(960, Math.ceil(Math.max(...points.map(p => (p.x + 1) * 480)))), top: Math.max(0, Math.floor(Math.min(...points.map(p => (1 - p.y) * 300)))), bottom: Math.min(600, Math.ceil(Math.max(...points.map(p => (1 - p.y) * 300)))) };
    return { stroke, clipTime: need(times[low], 'lower clip time') + (need(times[high], 'upper clip time') - need(times[low], 'lower clip time')) * fraction, workWindow: work, sourceKeyInterval: [low, high], nodes, root: root.toArray(), part: matrixById('cutting_tool').toArray(), socket: socketMatrix.toArray(), material: material.toArray(), camera: { matrixWorld: camera.matrixWorld.toArray(), projectionMatrix: camera.projectionMatrix.toArray() }, bodyBounds: { min: box.min.toArray(), max: box.max.toArray() }, projected, tolerance: 1e-5 };
}
