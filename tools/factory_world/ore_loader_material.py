from collections import Counter
from math import atan2, ulp

from app.operations.world_types import Point, require
from .miniature_roller_links import Bounds, bounds
from .ore_loader_models import MaterialMesh, MaterialPreparation


def cross(a: Point, b: Point) -> Point:
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def clipped_polygon(poly: tuple[Point, ...], axis: int, level: float, sign: int) -> tuple[Point, ...]:
    result = []
    for a, b in zip(poly, (*poly[1:], poly[0])):
        da, db = sign * (a[axis] - level), sign * (b[axis] - level)
        if da <= 0.:
            result.append(a)
        if (da <= 0.) != (db <= 0.):
            lo, hi = sorted((a, b))
            f = (level - lo[axis]) / (hi[axis] - lo[axis])
            point = [lo[i] + f * (hi[i] - lo[i]) for i in range(3)]
            point[axis] = level
            result.append(tuple(point))
    return tuple(dict.fromkeys(result))


def prepared_mesh(source: MaterialMesh, name: str, planes: tuple[tuple[int, float, int], ...]) -> MaterialMesh:
    faces = tuple(tuple(source.vertices_m[i] for i in t) for t in source.triangles)
    for axis, level, sign in planes:
        cut = tuple(clipped_polygon(face, axis, level, sign) for face in faces)
        faces = tuple(face for face in cut if len(face) >= 3)
        cap = tuple({p for face in faces for p in face if p[axis] == level})
        require(len(cap) >= 3, 'ore_material_cut', name)
        axes = tuple(i for i in range(3) if i != axis)
        center = tuple(sum(p[i] for p in cap) / len(cap) for i in range(3))
        ordered = tuple(sorted(cap, key=lambda p: atan2(p[axes[1]] - center[axes[1]], p[axes[0]] - center[axes[0]])))
        if (-1 if axis == 1 else 1) != sign:
            ordered = tuple(reversed(ordered))
        faces = (*faces, ordered)
    vertices = tuple(dict.fromkeys(p for face in faces for p in face))
    indices = {p: i for i, p in enumerate(vertices)}
    triangles = []
    for face in faces:
        for a, b in zip(face[1:], face[2:]):
            u, v = tuple(a[i] - face[0][i] for i in range(3)), tuple(b[i] - face[0][i] for i in range(3))
            if any(c != 0. for c in cross(u, v)):
                triangles.append((indices[face[0]], indices[a], indices[b]))
    return MaterialMesh(id=name, material='ORE', color=source.color, vertices_m=vertices,
        triangles=tuple(triangles), bounds_m=bounds(vertices), origin='project_prepared_source_material')


def volume(mesh: MaterialMesh) -> float:
    origin = tuple((a + b) / 2 for a, b in zip(mesh.bounds_m.min, mesh.bounds_m.max))
    total = 0.
    for triangle in mesh.triangles:
        a, b, c = (tuple(mesh.vertices_m[v][i] - origin[i] for i in range(3)) for v in triangle)
        normal = cross(b, c)
        total += sum(a[i] * normal[i] for i in range(3))
    return abs(total) / 6.


def prepare_material(source: MaterialMesh) -> tuple[tuple[MaterialMesh, MaterialMesh], MaterialPreparation]:
    body = prepared_mesh(source, 'ore-source:prepared:body', ((1, 3.977, 1),))
    ridge = prepared_mesh(source, 'ore-source:prepared:ridge', ((1, 3.977, -1), (1, 3.980, 1),
        (0, 80.497, -1), (0, 80.503, 1)))
    original_volume = volume(source)
    retained = volume(body) + volume(ridge)
    require(0. < retained < original_volume, 'ore_preparation_volume', 'bounded removal, no extruded material')
    preparation = MaterialPreparation(source_pile_id=source.id, body_top_m=3.977, ridge_top_m=3.980,
        ridge_half_width_m=.003, original_volume_m3=original_volume, retained_volume_m3=retained,
        removed_volume_m3=original_volume - retained)
    return (body, ridge), preparation


def bearing_area(mesh: MaterialMesh, footprint: Bounds, level: float) -> float:
    area = 0.
    for triangle in mesh.triangles:
        face = tuple(mesh.vertices_m[i] for i in triangle)
        if not all(p[1] == level for p in face):
            continue
        for axis in (0, 2):
            if not face:
                break
            face = clipped_polygon(face, axis, footprint.min[axis], -1)
            if face:
                face = clipped_polygon(face, axis, footprint.max[axis], 1)
        if len(face) >= 3:
            x, z = face[0][0], face[0][2]
            area += abs(sum((a[0] - x) * (b[2] - z) - (b[0] - x) * (a[2] - z)
                for a, b in zip(face, (*face[1:], face[0])))) / 2.
    return area


def material_contains(mesh: MaterialMesh, position: Point) -> bool:
    for triangle in mesh.triangles:
        a, b, c = (mesh.vertices_m[i] for i in triangle)
        normal = cross(tuple(b[i] - a[i] for i in range(3)), tuple(c[i] - a[i] for i in range(3)))
        error = 8 * sum(abs(normal[i]) * max(ulp(a[i]), ulp(position[i])) for i in range(3))
        if sum(normal[i] * (position[i] - a[i]) for i in range(3)) > error:
            return False
    return True


def verify_preparation(original: MaterialMesh, prepared: tuple[MaterialMesh, MaterialMesh], receipt: MaterialPreparation) -> None:
    for mesh in (original, *prepared):
        require(len(mesh.vertices_m) >= 4 and len(mesh.triangles) >= 4, 'ore_material_solid', mesh.id)
        require(mesh.bounds_m == bounds(mesh.vertices_m), 'ore_material_bounds', mesh.id)
        edges = Counter((a, b) for tri in mesh.triangles for a, b in zip(tri, (*tri[1:], tri[0])))
        require(all(count == 1 and edges[(b, a)] == 1 for (a, b), count in edges.items()),
            'ore_material_closed_manifold', mesh.id)
        center = tuple(sum(p[i] for p in mesh.vertices_m) / len(mesh.vertices_m) for i in range(3))
        require(material_contains(mesh, center) and volume(mesh) > 0., 'ore_material_orientation', mesh.id)
    body, ridge = prepared
    require(receipt.source_pile_id == original.id and body.bounds_m.min[1] == original.bounds_m.min[1] == 0.
        and body.bounds_m.max[1] == ridge.bounds_m.min[1] == receipt.body_top_m
        and ridge.bounds_m.max[1] == receipt.ridge_top_m and receipt.body_top_m < receipt.ridge_top_m < original.bounds_m.max[1],
        'ore_material_ground_connection', 'body→ridge')
    require(all(material_contains(original, v) for mesh in prepared for v in mesh.vertices_m),
        'ore_material_extrusion', 'all retained vertices remain in original solid')
    require(all(material_contains(body, v) for v in ridge.vertices_m if v[1] == receipt.body_top_m)
        and bearing_area(ridge, ridge.bounds_m, receipt.body_top_m) > 0.,
        'ore_material_interface', 'positive grounded material patch')
    center_x = (original.bounds_m.min[0] + original.bounds_m.max[0]) / 2
    require(abs(ridge.bounds_m.min[0] - (center_x - receipt.ridge_half_width_m)) <= 8 * ulp(center_x)
        and abs(ridge.bounds_m.max[0] - (center_x + receipt.ridge_half_width_m)) <= 8 * ulp(center_x),
        'ore_material_ridge_width', 'exact prepared slot')
    original_volume, retained = volume(original), sum(volume(m) for m in prepared)
    require(0. < retained < original_volume and abs(receipt.original_volume_m3 - original_volume) <= 8 * ulp(original_volume)
        and abs(receipt.retained_volume_m3 - retained) <= 8 * ulp(retained)
        and abs(receipt.removed_volume_m3 - (original_volume - retained)) <= 8 * ulp(original_volume),
        'ore_material_volume_receipt', 'no duplicate or missing geometric volume')
