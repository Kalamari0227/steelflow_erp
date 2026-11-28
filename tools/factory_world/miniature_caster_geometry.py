import math
import struct
from collections import Counter
from dataclasses import dataclass
from fractions import Fraction

from pydantic import JsonValue, TypeAdapter, ValidationError

from app.operations.world_types import Point, WorldContractError, require


def object_value(value: JsonValue) -> dict[str, JsonValue]:
    if not isinstance(value, dict):
        raise WorldContractError('caster_glb_structure', 'expected object')
    return value


def array(value: JsonValue) -> list[JsonValue]:
    if not isinstance(value, list):
        raise WorldContractError('caster_glb_structure', 'expected array')
    return value


def integer(value: JsonValue) -> int:
    if type(value) is not int or value < 0:
        raise WorldContractError('caster_glb_structure', 'expected nonnegative integer')
    return value


def point(value: JsonValue) -> Point:
    values = array(value)
    require(len(values) == 3 and all(type(v) in (int, float) and math.isfinite(v) for v in values),
        'caster_glb_structure', 'finite point')
    return tuple(float(v) for v in values)


def identity_vector(value: JsonValue, expected: tuple[float, ...]) -> bool:
    return isinstance(value,list) and len(value)==len(expected) and all(
        type(v) in (int,float) and math.isfinite(v) and v==wanted for v,wanted in zip(value,expected))


def json_object(raw: bytes) -> dict[str, JsonValue]:
    try:
        return object_value(TypeAdapter(JsonValue).validate_json(raw))
    except ValidationError as error:
        raise WorldContractError('caster_glb_json', str(error)) from error


@dataclass(frozen=True)
class Mesh:
    vertices: tuple[Point, ...]
    triangles: tuple[tuple[int, int, int], ...]
    translation: Point


@dataclass(frozen=True)
class Glb:
    document: dict[str, JsonValue]
    binary: bytes

    @classmethod
    def read(cls, raw: bytes) -> 'Glb':
        require(len(raw) >= 28, 'caster_glb_binary', 'short header')
        magic, version, length = struct.unpack_from('<III', raw)
        require((magic, version, length) == (0x46546c67, 2, len(raw)), 'caster_glb_binary', 'header')
        chunks = []
        offset = 12
        while offset < len(raw):
            require(offset + 8 <= len(raw), 'caster_glb_binary', 'chunk header')
            size, kind = struct.unpack_from('<II', raw, offset)
            offset += 8
            require(size % 4 == 0 and offset + size <= len(raw), 'caster_glb_binary', 'chunk length')
            chunks.append((kind, raw[offset:offset + size]))
            offset += size
        require([kind for kind, _ in chunks] == [0x4e4f534a, 0x004e4942], 'caster_glb_binary', 'closed JSON/BIN format')
        doc = json_object(chunks[0][1])
        require(object_value(doc.get('asset')).get('version') == '2.0'
            and object_value(doc.get('asset')).get('minVersion', '2.0') == '2.0' and not doc.get('extensionsRequired'),
            'caster_glb_binary', 'unsupported asset version or required extension')
        buffers = array(doc.get('buffers'))
        require(len(buffers) == 1, 'caster_glb_binary', 'one embedded buffer')
        buffer = object_value(buffers[0])
        declared = integer(buffer.get('byteLength'))
        require('uri' not in buffer and 0 <= len(chunks[1][1]) - declared <= 3,
            'caster_glb_binary', 'embedded buffer length')
        return cls(doc, chunks[1][1][:declared])

    def accessor(self, index: int, positions: bool) -> tuple[tuple[float | int, ...], ...]:
        accessors, views = array(self.document.get('accessors')), array(self.document.get('bufferViews'))
        require(index < len(accessors), 'caster_glb_accessor', str(index))
        entry = object_value(accessors[index])
        component = integer(entry.get('componentType'))
        allowed = {5126: ('f', 4, 3)} if positions else {5121: ('B', 1, 1), 5123: ('H', 2, 1), 5125: ('I', 4, 1)}
        require(component in allowed and entry.get('type') == ('VEC3' if positions else 'SCALAR')
            and not any(entry.get(k) for k in ('sparse', 'normalized', 'extensions')),
            'caster_glb_accessor', str(index) + ':unsupported accessor')
        kind, size, width = allowed[component]
        count, view_index = integer(entry.get('count')), integer(entry.get('bufferView'))
        require(count > 0 and view_index < len(views), 'caster_glb_accessor', str(index))
        view = object_value(views[view_index])
        require(view.get('buffer') == 0 and not view.get('extensions'), 'caster_glb_accessor', str(index) + ':buffer')
        base, length = integer(view.get('byteOffset', 0)), integer(view.get('byteLength'))
        offset, stride = integer(entry.get('byteOffset', 0)), integer(view.get('byteStride', size * width))
        require(stride >= size * width and stride % size == 0 and offset % size == 0
            and base % size == 0 and base + length <= len(self.binary)
            and offset + stride * (count - 1) + size * width <= length
            and (not positions or ((base + offset) % 4 == 0 and stride <= 252))
            and (positions or 'byteStride' not in view),
            'caster_glb_accessor', str(index) + ':bounds or alignment')
        values = tuple(struct.unpack_from('<' + kind * width, self.binary, base + offset + i * stride) for i in range(count))
        require(all(math.isfinite(v) for row in values for v in row), 'caster_glb_accessor', str(index) + ':nonfinite')
        return values

    def mesh(self, semantic: str) -> Mesh:
        nodes, scenes = array(self.document.get('nodes')), array(self.document.get('scenes'))
        scene = integer(self.document.get('scene'))
        require(scene < len(scenes), 'caster_glb_hierarchy', 'scene')
        roots = array(object_value(scenes[scene]).get('nodes'))
        require(len(roots) == 1, 'caster_glb_hierarchy', 'single root')
        root = integer(roots[0])
        parents: dict[int, int | None] = {}
        def visit(index: int, parent: int | None) -> None:
            require(index < len(nodes) and index not in parents, 'caster_glb_hierarchy', 'cycle or duplicate parent')
            parents[index] = parent
            for child in array(object_value(nodes[index]).get('children', [])):
                visit(integer(child), index)
        visit(root, None)
        matches = [i for i in parents if object_value(object_value(nodes[i]).get('extras', {})).get('semantic_id') == semantic]
        require(len(matches) == 1, 'caster_glb_hierarchy', semantic + ':unique semantic')
        for locator in ('root', 'root/' + semantic):
            require(sum(object_value(object_value(nodes[i]).get('extras', {})).get('locator') == locator for i in parents) == 1,
                'caster_glb_hierarchy', locator + ':unique locator')
        index = matches[0]
        for i, expected in ((root, 'root'), (index, semantic)):
            node = object_value(nodes[i])
            extra = object_value(node.get('extras', {}))
            require(extra.get('asset_kind') == 'CAST-SLAB' and extra.get('locator') == ('root' if i == root else 'root/' + expected)
                and extra.get('semantic_id') == expected and node.get('name') == expected,
                'caster_glb_hierarchy', expected)
            require('matrix' not in node and identity_vector(node.get('rotation', [0, 0, 0, 1]), (0.,0.,0.,1.))
                and identity_vector(node.get('scale', [1, 1, 1]), (1.,1.,1.))
                and 'skin' not in node and not node.get('extensions'), 'caster_source_transform', expected)
        require(parents[index] == root and point(object_value(nodes[root]).get('translation', [0, 0, 0])) == (0, 0, 0),
            'caster_glb_hierarchy', semantic + ':direct identity root')
        for animation in array(self.document.get('animations', [])):
            for channel in array(object_value(animation).get('channels')):
                require(object_value(object_value(channel).get('target')).get('node') not in (root, index),
                    'caster_source_transform', semantic + ':animated datum')
        node = object_value(nodes[index])
        meshes = array(self.document.get('meshes'))
        mesh_index = integer(node.get('mesh'))
        require(mesh_index < len(meshes), 'caster_glb_mesh', semantic)
        primitives = array(object_value(meshes[mesh_index]).get('primitives'))
        require(len(primitives) == 1, 'caster_glb_mesh', semantic + ':single primitive')
        primitive = object_value(primitives[0])
        require(primitive.get('mode', 4) == 4 and not primitive.get('extensions') and not primitive.get('targets'),
            'caster_glb_mesh', semantic + ':triangles only')
        positions = self.accessor(integer(object_value(primitive.get('attributes')).get('POSITION')), True)
        indices = tuple(int(row[0]) for row in self.accessor(integer(primitive.get('indices')), False))
        require(len(indices) % 3 == 0 and all(i < len(positions) for i in indices), 'caster_glb_mesh', semantic + ':indices')
        return Mesh(tuple(tuple(float(v) for v in p) for p in positions),
            tuple(tuple(indices[i:i + 3]) for i in range(0, len(indices), 3)), point(node.get('translation', [0, 0, 0])))


def plate_top(mesh: Mesh) -> tuple[Point, tuple[int, ...]]:
    bounds = [(min(v[i] for v in mesh.vertices), max(v[i] for v in mesh.vertices)) for i in range(3)]
    require(all(abs(upper - lower - expected) <= .00001 for (lower, upper), expected in zip(bounds, (.32, .06, .32))),
        'caster_plate_surface', 'actual authored plate dimensions')
    directed = Counter((a, b) for triangle in mesh.triangles
        for a, b in zip(tuple(mesh.vertices[i] for i in triangle), tuple(mesh.vertices[i] for i in triangle[1:] + triangle[:1])))
    edges = Counter()
    for (a, b), count in directed.items():
        edges[tuple(sorted((a, b)))] += count
    require(bool(edges) and all(count == 2 for count in edges.values()), 'caster_plate_surface', 'closed actual plate')
    require(all(a != b and count == 1 and directed[(b, a)] == 1 for (a, b), count in directed.items()),
        'caster_plate_surface', 'opposite winding across each shared plate edge')
    volume = Fraction()
    for triangle in mesh.triangles:
        a,b,c = (tuple(Fraction(v) for v in mesh.vertices[i]) for i in triangle)
        volume += a[0]*(b[1]*c[2]-b[2]*c[1])+a[1]*(b[2]*c[0]-b[0]*c[2])+a[2]*(b[0]*c[1]-b[1]*c[0])
    require(volume > 0, 'caster_plate_surface', 'positive oriented plate volume')
    hits = []
    for index, triangle in enumerate(mesh.triangles):
        a, b, c = (tuple(Fraction(v) for v in mesh.vertices[i]) for i in triangle)
        area = (b[0] - a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (b[2] - a[2])
        if area >= 0:
            continue
        u = ((-a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (-a[2])) / area
        v = ((b[0] - a[0]) * (-a[2]) - (-a[0]) * (b[2] - a[2])) / area
        if u >= 0 and v >= 0 and u + v <= 1:
            y = a[1] + u * (b[1] - a[1]) + v * (c[1] - a[1])
            hits.append((index, float(y)))
    require(bool(hits) and max(y for _, y in hits) - min(y for _, y in hits) < 1e-8,
        'caster_plate_surface', 'center lacks one actual upward surface')
    return (0., hits[0][1], 0.), tuple(i for i, _ in hits)


def receiver_lip(mesh: Mesh) -> tuple[Point, float, int]:
    top = max(v[1] for v in mesh.vertices)
    faces = []
    face_ids = set()
    all_edges = Counter()
    owners: dict[tuple[Point, Point], list[int]] = {}
    for face_id, triangle in enumerate(mesh.triangles):
        points = tuple(mesh.vertices[i] for i in triangle)
        for a, b in zip(points, points[1:] + points[:1]):
            all_edges[tuple(sorted((a, b)))] += 1
            owners.setdefault(tuple(sorted((a, b))), []).append(face_id)
        a, b, c = points
        normal = ((b[1]-a[1])*(c[2]-a[2])-(b[2]-a[2])*(c[1]-a[1]),
            (b[2]-a[2])*(c[0]-a[0])-(b[0]-a[0])*(c[2]-a[2]),
            (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]))
        if min(v[1] for v in points) >= top - .00001 and normal[1] > .99 * math.sqrt(sum(v*v for v in normal)):
            faces.append(points)
            face_ids.add(face_id)
    edges = Counter(tuple(sorted((a, b))) for face in faces for a, b in zip(face, face[1:] + face[:1]))
    boundary = [edge for edge, count in edges.items() if count == 1]
    require(all(count in (1, 2) for count in all_edges.values()), 'caster_receiver_lip', 'manifold receiver edges')
    connected = {0}
    frontier = [0]
    neighbors = {i: set() for i in range(len(mesh.triangles))}
    for edge_faces in owners.values():
        if len(edge_faces) == 2:
            a, b = edge_faces
            neighbors[a].add(b)
            neighbors[b].add(a)
    while frontier:
        for other in neighbors[frontier.pop()] - connected:
            connected.add(other)
            frontier.append(other)
    require(len(connected) == len(mesh.triangles), 'caster_receiver_lip', 'edge-connected actual receiver')
    lower_loops = edge_cycles([edge for edge, count in all_edges.items() if count == 1])
    require(len(lower_loops) == 2 and all(len(loop) == 40 for loop in lower_loops),
        'caster_receiver_lip', 'only two authored lower openings')
    lower_loops.sort(key=lambda loop: sum(v[1] for v in loop))
    for loop, height in zip(lower_loops, (5.8, 5.98)):
        require(all(abs(v[1] - height) < .00001 and abs(math.hypot(v[0],v[2]) - .05) < .00001 for v in loop),
            'caster_receiver_lip', 'authored lower opening geometry')
    adjacent: dict[Point, set[Point]] = {}
    for a, b in boundary:
        require(all_edges[(a, b)] == 2, 'caster_receiver_lip', 'disconnected lip edge')
        require(sum(face_id in face_ids for face_id in owners[(a,b)]) == 1,
            'caster_receiver_lip', 'actual lip-to-wall shared edge')
        adjacent.setdefault(a, set()).add(b)
        adjacent.setdefault(b, set()).add(a)
    require(len(faces) == 80 and len(adjacent) == 80 and all(len(v) == 2 for v in adjacent.values()),
        'caster_receiver_lip', 'two connected forty-vertex rims')
    remaining = set(adjacent)
    loops = []
    while remaining:
        start = min(remaining)
        loop, previous, current = [start], start, min(adjacent[start])
        while current != start:
            require(current in remaining and current not in loop, 'caster_receiver_lip', 'closed ring')
            loop.append(current)
            previous, current = current, next(p for p in adjacent[current] if p != previous)
        remaining.difference_update(loop)
        loops.append(loop)
    require(len(loops) == 2 and all(len(loop) == 40 for loop in loops), 'caster_receiver_lip', 'rim topology')
    inner = min(loops, key=lambda loop: abs(sum(a[0]*b[2]-b[0]*a[2] for a,b in zip(loop,loop[1:]+loop[:1]))))
    center = tuple(sum(v[i] for v in inner)/len(inner) for i in range(3))
    for loop in loops:
        radius = .88 if loop is inner else 1.
        require(all(abs(math.hypot(v[0]-center[0],v[2]-center[2])-radius) < .00001 for v in loop),
            'caster_receiver_lip', 'authored inner and outer ring geometry')
    turns = [(b[0]-a[0])*(c[2]-b[2])-(b[2]-a[2])*(c[0]-b[0])
        for a,b,c in zip(inner,inner[1:]+inner[:1],inner[2:]+inner[:2])]
    require(all(v>0 for v in turns) or all(v<0 for v in turns), 'caster_receiver_lip', 'convex actual inner rim')
    distances = [abs((b[0]-a[0])*(center[2]-a[2])-(b[2]-a[2])*(center[0]-a[0])) / math.hypot(b[0]-a[0],b[2]-a[2])
        for a,b in zip(inner,inner[1:]+inner[:1])]
    return tuple(center[i] + mesh.translation[i] for i in range(3)), min(distances), len(inner)


def edge_cycles(edges: list[tuple[Point, Point]]) -> list[list[Point]]:
    adjacent: dict[Point, set[Point]] = {}
    for a,b in edges:
        adjacent.setdefault(a,set()).add(b)
        adjacent.setdefault(b,set()).add(a)
    require(bool(adjacent) and all(len(v)==2 for v in adjacent.values()), 'caster_receiver_lip', 'boundary cycles')
    remaining = set(adjacent)
    loops = []
    while remaining:
        start = min(remaining)
        loop, previous, current = [start], start, min(adjacent[start])
        while current != start:
            require(current in remaining and current not in loop, 'caster_receiver_lip', 'boundary topology')
            loop.append(current)
            previous,current = current,next(v for v in adjacent[current] if v != previous)
        remaining.difference_update(loop)
        loops.append(loop)
    return loops
