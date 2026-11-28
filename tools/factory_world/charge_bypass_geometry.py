from math import cos, sin, ulp

from app.operations.world_types import Footprint, Point, require
from .charge_bypass_models import Box, Frame, PartPose, Phase
from .miniature_roller_links import Bounds, NativeMesh


def box_bounds(box: Box | PartPose) -> Bounds:
    return Bounds(min=tuple(c - s / 2 for c, s in zip(box.position_m, box.size_m)),
        max=tuple(c + s / 2 for c, s in zip(box.position_m, box.size_m)))


def footprint_bounds(box: Footprint) -> Bounds:
    c, s = abs(cos(box.pose.yaw_rad)), abs(sin(box.pose.yaw_rad))
    half = ((c * box.size_m[0] + s * box.size_m[2]) / 2,
        box.size_m[1] / 2, (s * box.size_m[0] + c * box.size_m[2]) / 2)
    return Bounds(min=tuple(v - h for v, h in zip(box.pose.position, half)),
        max=tuple(v + h for v, h in zip(box.pose.position, half)))


def overlap(a: Bounds, b: Bounds) -> bool:
    return all(min(a.max[i], b.max[i]) - max(a.min[i], b.min[i]) > 8 * max(
        ulp(a.min[i]), ulp(a.max[i]), ulp(b.min[i]), ulp(b.max[i])) for i in range(3))


def contains(outer: Bounds, inner: Bounds) -> bool:
    return all(outer.min[i] <= inner.min[i] and inner.max[i] <= outer.max[i] for i in range(3))


def sweep(a: Bounds, b: Bounds) -> Bounds:
    return Bounds(min=tuple(min(x, y) for x, y in zip(a.min, b.min)),
        max=tuple(max(x, y) for x, y in zip(a.max, b.max)))


def sample_bounds(position: Point, size: Point) -> Bounds:
    return Bounds(min=tuple(p - s / 2 for p, s in zip(position, size)),
        max=tuple(p + s / 2 for p, s in zip(position, size)))


def frame_at(phase: Phase, fraction: float) -> Frame:
    require(0. <= fraction <= 1., 'bypass_phase_fraction', phase.id)
    a, b = phase.frames
    require(tuple(p.id for p in a.parts) == tuple(p.id for p in b.parts), 'bypass_part_frames', phase.id)
    u = fraction * fraction if phase.interpolation == 'gravity' else fraction
    return Frame(at_s=a.at_s + fraction * phase.duration_s,
        sample_position_m=tuple(x + u * (y - x) for x, y in zip(a.sample_position_m, b.sample_position_m)),
        parts=tuple(PartPose(id=x.id, position_m=tuple(v + fraction * (w - v)
            for v, w in zip(x.position_m, y.position_m)), size_m=tuple(v + fraction * (w - v)
            for v, w in zip(x.size_m, y.size_m)), yaw_rad=0.) for x, y in zip(a.parts, b.parts)))


def contact_area(sample: Bounds, supports: tuple[Bounds, ...], bracket: bool) -> float:
    require(bool(supports), 'bypass_sample_support', str(sample.min))
    rectangles = []
    tolerance = 8 * max(ulp(sample.min[1]), *(ulp(p.max[1]) for p in supports))
    for p in supports:
        if abs(p.max[1] - sample.min[1]) > tolerance:
            continue
        lo = (max(p.min[0], sample.min[0]), max(p.min[2], sample.min[2]))
        hi = (min(p.max[0], sample.max[0]), min(p.max[2], sample.max[2]))
        if all(a < b for a, b in zip(lo, hi)):
            rectangles.append((lo, hi))
    require(bool(rectangles), 'bypass_sample_support', str(sample.min))
    xs = sorted({sample.min[0], sample.max[0], *(v for lo, hi in rectangles for v in (lo[0], hi[0]))})
    zs = sorted({sample.min[2], sample.max[2], *(v for lo, hi in rectangles for v in (lo[1], hi[1]))})
    area = sum((b - a) * (d - c) for a, b in zip(xs, xs[1:]) for c, d in zip(zs, zs[1:])
        if any(lo[0] <= (a + b) / 2 <= hi[0] and lo[1] <= (c + d) / 2 <= hi[1] for lo, hi in rectangles))
    if bracket:
        cx, cz = (sample.min[i] + sample.max[i] for i in (0, 2))
        cx, cz = cx / 2, cz / 2
        points = sorted({p for lo, hi in rectangles for p in ((lo[0], lo[1]), (lo[0], hi[1]), (hi[0], lo[1]), (hi[0], hi[1]))})
        def turn(a, b, c):
            return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
        lower, upper = [], []
        for p in points:
            while len(lower) >= 2 and turn(lower[-2], lower[-1], p) <= 0.:
                lower.pop()
            lower.append(p)
        for p in reversed(points):
            while len(upper) >= 2 and turn(upper[-2], upper[-1], p) <= 0.:
                upper.pop()
            upper.append(p)
        hull = lower[:-1] + upper[:-1]
        require(area > 0. and len(hull) >= 3 and all(turn(a, b, (cx, cz)) >= 0.
            for a, b in zip(hull, (*hull[1:], hull[0]))), 'bypass_sample_com', str(sample.min))
    else:
        expected = (sample.max[0] - sample.min[0]) * (sample.max[2] - sample.min[2])
        coordinate_error = 8 * sum(max(ulp(sample.min[i]), ulp(sample.max[i]),
            *(ulp(v) for p in supports for v in (p.min[i], p.max[i])))
            * (sample.max[2 - i] - sample.min[2 - i]) for i in (0, 2))
        require(abs(area - expected) <= coordinate_error + 32 * max(ulp(expected), ulp(area)),
            'bypass_sample_support_gap', f'{area}:{expected}:{sample.min}')
    return area


def triangle_hits(box: Bounds, vertices: tuple[Point, Point, Point]) -> bool:
    center = tuple((a + b) / 2 for a, b in zip(box.min, box.max))
    half = tuple((b - a) / 2 for a, b in zip(box.min, box.max))
    tri = tuple(tuple(v[i] - center[i] for i in range(3)) for v in vertices)
    edges = tuple(tuple(b[i] - a[i] for i in range(3)) for a, b in zip(tri, (*tri[1:], tri[0])))
    cross = lambda a, b: (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])
    axes = ((1., 0., 0.), (0., 1., 0.), (0., 0., 1.))
    for axis in (*axes, cross(edges[0], edges[1]), *(cross(e, a) for e in edges for a in axes)):
        if axis == (0., 0., 0.):
            continue
        values = tuple(sum(v[i] * axis[i] for i in range(3)) for v in tri)
        radius = sum(abs(axis[i]) * half[i] for i in range(3))
        if min(values) > radius or max(values) < -radius:
            return False
    return True


def mesh_hits(box: Bounds, mesh: NativeMesh, shift: Point = (54., 0., 10.)) -> tuple[int, ...]:
    local = Bounds(min=tuple(a - s for a, s in zip(box.min, shift)),
        max=tuple(a - s for a, s in zip(box.max, shift)))
    if not all(local.min[k] <= mesh.bounds.max[k] and mesh.bounds.min[k] <= local.max[k] for k in range(3)):
        return ()
    result = []
    for i, triangle in enumerate(mesh.triangles):
        vertices = tuple(mesh.vertices[v] for v in triangle)
        lo = tuple(min(v[k] for v in vertices) for k in range(3))
        hi = tuple(max(v[k] for v in vertices) for k in range(3))
        if all(local.min[k] <= hi[k] and lo[k] <= local.max[k] for k in range(3)) and triangle_hits(local, vertices):
            result.append(i)
    return tuple(result)
