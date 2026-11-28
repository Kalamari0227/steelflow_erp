from math import atan2, dist, ulp
from typing import TYPE_CHECKING

from app.operations.world_types import Footprint, Pose, require
from app.operations.world_geometry import transform_point
from .charge_bypass_geometry import box_bounds, contact_area, footprint_bounds, frame_at, mesh_hits, overlap, sample_bounds, sweep
from .charge_bypass_models import Aperture, Box, GateScenario, Mechanism, Proof, Sample
from .miniature_roller_links import Bounds

if TYPE_CHECKING:
    from .miniature_charge_bypass import Context


def moving_overlap(a: Bounds, aa: Bounds, b: Bounds, bb: Bounds) -> bool:
    lower, upper = 0., 1.
    for i in range(3):
        for x, xx, y, yy in ((a.max[i], aa.max[i], b.min[i], bb.min[i]),
                (b.max[i], bb.max[i], a.min[i], aa.min[i])):
            tolerance = 8 * max(ulp(v) for v in (x, xx, y, yy))
            start, end = x - y - tolerance, xx - yy - tolerance
            if start <= 0 and end <= 0:
                return False
            if start <= 0:
                lower = max(lower, -start / (end - start))
            elif end <= 0:
                upper = min(upper, start / (start - end))
    return lower < upper


def face_contact(a: Bounds, b: Bounds) -> float:
    result = 0.
    for i in range(3):
        tolerance = 8 * max(ulp(v) for v in (a.min[i], a.max[i], b.min[i], b.max[i]))
        if min(abs(a.min[i] - b.max[i]), abs(a.max[i] - b.min[i])) <= tolerance:
            other = tuple(k for k in range(3) if k != i)
            area = 1.
            for k in other:
                width = min(a.max[k], b.max[k]) - max(a.min[k], b.min[k])
                threshold = 8 * max(ulp(v) for v in (a.min[k], a.max[k], b.min[k], b.max[k]))
                area *= width if width > threshold else 0.
            result = max(result, area)
    return result


def support_graph(parts: tuple[tuple[str, Bounds], ...], anchors: tuple[tuple[str, Bounds], ...]) -> tuple[set[str], float]:
    neighbours = {identity: set() for identity, _ in parts}
    reached = set()
    minimum = float('inf')
    for i, (identity, bound) in enumerate(parts):
        if bound.min[1] == 0.:
            reached.add(identity)
        for _, anchor in anchors:
            area = face_contact(bound, anchor)
            if area > 0.:
                reached.add(identity)
                minimum = min(minimum, area)
        for other, target in parts[i + 1:]:
            area = face_contact(bound, target)
            if area > 0.:
                neighbours[identity].add(other)
                neighbours[other].add(identity)
                minimum = min(minimum, area)
    pending = list(reached)
    while pending:
        identity = pending.pop()
        for other in neighbours[identity] - reached:
            reached.add(other)
            pending.append(other)
    return reached, minimum


def wall_panels(ctx: 'Context', aperture: Aperture) -> tuple[tuple[str, Bounds], ...]:
    result = []
    require(ctx.world.spatial is not None, 'bypass_spatial', 'world')
    footprints = {p.id: p for p in ctx.world.footprints}
    nodes = {n.id: n.position for n in ctx.world.nodes}
    for hall in ctx.world.spatial.halls:
        hull = footprint_bounds(footprints[hall.footprint_id])
        thickness = aperture.wall_thickness_m
        for axis in (0, 2):
            transverse = 2 - axis
            for sign in (-1, 1):
                edge = hull.min[axis] if sign < 0 else hull.max[axis]
                cuts = []
                for opening in ctx.world.spatial.openings:
                    position = nodes[opening.node_id]
                    if opening.hall_id == hall.id and abs(position[axis] - edge) < 1e-8:
                        cuts.append((position[transverse] - opening.width_m / 2,
                            position[transverse] + opening.width_m / 2, 0., opening.height_m))
                if hall.id == aperture.source_hall_id and axis == 2 and sign == -1:
                    a = aperture.outer_bounds_m
                    require(a.min[2] == edge - thickness / 2 and a.max[2] == edge + thickness / 2,
                        'bypass_wall_orientation', aperture.id)
                    cuts.append((a.min[0], a.max[0], a.min[1], a.max[1]))
                xs = sorted({hull.min[transverse], hull.max[transverse], *(v for cut in cuts for v in cut[:2])})
                ys = sorted({0., hull.max[1], *(v for cut in cuts for v in cut[2:])})
                for left, right in zip(xs, xs[1:]):
                    for bottom, top in zip(ys, ys[1:]):
                        if any(c[0] <= (left + right) / 2 <= c[1] and c[2] <= (bottom + top) / 2 <= c[3] for c in cuts):
                            continue
                        lo, hi = [0., bottom, 0.], [0., top, 0.]
                        lo[axis], hi[axis] = edge - thickness / 2, edge + thickness / 2
                        lo[transverse], hi[transverse] = left, right
                        result.append((f'{hall.id}:wall:{axis}:{sign}:{left}:{bottom}', Bounds(min=tuple(lo), max=tuple(hi))))
        result.append((hall.id + ':roof', Bounds(min=(hull.min[0], hull.max[1], hull.min[2]),
            max=(hull.max[0], hull.max[1] + thickness, hull.max[2]))))
    return tuple(result)


def profile_boxes(ctx: 'Context') -> tuple[tuple[str, Bounds], ...]:
    require(ctx.world.spatial is not None, 'bypass_spatial', 'world')
    profiles = {p.id: p for p in ctx.world.spatial.profiles}
    policies = {p.segment_id: p for p in ctx.world.spatial.segment_policies}
    result = []
    for segment in ctx.world.segments:
        if segment.mode == 'conveyor':
            continue
        for pid in policies[segment.id].profile_ids:
            p = profiles[pid]
            for index, (a, b) in enumerate(zip(segment.points, segment.points[1:])):
                require(a[1] == b[1], 'bypass_profile_grade', segment.id)
                yaw = atan2(-(b[2] - a[2]), b[0] - a[0])
                pose = Pose(position=tuple((a[i] + b[i]) / 2 for i in range(3)), yaw_rad=yaw)
                for label, size, offset in (
                    ('body', (max(p.size_m[0], p.consist_length_m), *p.size_m[1:]), p.body_offset_m),
                    ('load', p.load_size_m, p.load_offset_m)):
                    center = transform_point((offset[0], offset[1] + p.clearance_m / 2, offset[2]), pose)
                    fp = Footprint(id='bypass-profile', owner_id='bypass-profile', pose=Pose(position=center, yaw_rad=yaw),
                        size_m=(dist(a, b) + size[0] + 2 * p.clearance_m, size[1] + p.clearance_m, size[2] + 2 * p.clearance_m))
                    result.append((f'{segment.id}:{pid}:{index}:{label}', footprint_bounds(fp)))
    return tuple(result)


def inspect_design(ctx: 'Context', geometry: tuple[Box, ...], mechanisms: tuple[Mechanism, ...],
        apertures: tuple[Aperture, ...], gates: tuple[GateScenario, GateScenario], sample: Sample) -> Proof:
    require(sample.size_m == (.02, .02, .02), 'bypass_sample_size', '20mm declared design')
    require(len(apertures) == 1 and len(mechanisms) == 3, 'bypass_roster', 'aperture/mechanisms')
    parts = {p.id: p for p in geometry}
    require(len(parts) == len(geometry), 'bypass_part_duplicate', 'parts')
    assembly_bounds = []
    for mechanism in mechanisms:
        bounds = [box_bounds(p) for p in geometry if p.assembly_id == mechanism.id]
        bounds.extend(box_bounds(p) for phase in mechanism.phases for frame in phase.frames for p in frame.parts)
        require(bool(bounds), 'bypass_empty_assembly', mechanism.id)
        assembly_bounds.append((mechanism.id, Bounds(min=tuple(min(b.min[i] for b in bounds) for i in range(3)),
            max=tuple(max(b.max[i] for b in bounds) for i in range(3)))))
    for i, (identity, bound) in enumerate(assembly_bounds):
        for other, target in assembly_bounds[i + 1:]:
            require(not overlap(bound, target), 'bypass_assembly_sweep_collision', identity + ':' + other)
    static = tuple((p.id, box_bounds(p)) for p in geometry if p.motion_group is None)
    original = tuple((p.id, footprint_bounds(Footprint(id='baseline-part', owner_id='baseline-part',
        pose=Pose(position=p.position_m, yaw_rad=p.yaw_rad), size_m=p.size_m))) for p in ctx.original)
    require(ctx.world.spatial is not None, 'bypass_spatial', 'world')
    halls = {h.footprint_id for h in ctx.world.spatial.halls}
    proxy = [p for p in ctx.world.footprints if p.id == 'fp:CHARGE-A']
    require(len(proxy) == 1 and proxy[0].owner_id == 'CHARGE-A' and proxy[0].pose.position == (54., 11., 10.)
        and proxy[0].pose.yaw_rad == 0. and proxy[0].size_m == (28., 22., 20.), 'bypass_exact_source_proxy', 'CHARGE-A')
    footprints = tuple((p.id, footprint_bounds(p)) for p in ctx.world.footprints
        if p.id not in halls and p.id != 'fp:CHARGE-A')
    profiles = profile_boxes(ctx)
    walls = wall_panels(ctx, apertures[0])
    foreign = (*original, *footprints, *profiles, *walls)
    all_bounds = tuple(box_bounds(p) for p in geometry)
    envelope = Bounds(min=tuple(min(b.min[i] for b in all_bounds) for i in range(3)),
        max=tuple(max(b.max[i] for b in all_bounds) for i in range(3)))
    nearby = tuple((identity, b) for identity, b in foreign if overlap(envelope, b))
    meshes = tuple(m for m in ctx.source.meshes if not m.name.startswith('axis_'))
    gate_shift = ctx.source.translations_m[36][2] - ctx.source.translations_m[0][2]
    require(ctx.source.times_s[36] == 1.5 and abs(gate_shift + 1.12) < 1e-6, 'bypass_native_pose', 'open1.5s')
    def foreign_hits(identity: str, bound: Bounds, open_gate: bool = False, landing: bool = False) -> None:
        for other, target in nearby:
            require(not overlap(bound, target), 'bypass_collision', identity + ' <> ' + other)
        for mesh in meshes:
            shift = (54., 0., 10. + (gate_shift if open_gate and mesh.name == 'metering_slide' else 0.))
            hit = mesh_hits(bound, mesh, shift)
            if landing and mesh.name == 'feed_chute':
                hit = tuple(i for i in hit if i != 184)
            require(not hit, 'bypass_native_collision', f'{identity} <> {mesh.name}:{hit[:4]}')
    for index, (identity, bound) in enumerate(static):
        foreign_hits(identity, bound)
        for other, target in static[index + 1:]:
            require(not overlap(bound, target), 'bypass_self_collision', identity + ' <> ' + other)
    supported, hardware_area = support_graph(static, (*original, *walls))
    require(supported == {identity for identity, _ in static}, 'bypass_static_support',
        ','.join(identity for identity, _ in static if identity not in supported))
    shaft_separation = min((max(*(max(a.min[i] - b.max[i], b.min[i] - a.max[i], 0.) for i in range(3))))
        for identity, a in static if ':lift:guide:' in identity for other, b in original if other.endswith('shaft'))
    phase_count = 0
    min_area = float('inf')
    for mechanism in mechanisms:
        roster = tuple(p.id for p in geometry if p.assembly_id == mechanism.id and p.motion_group is not None)
        require(set(mechanism.part_ids) == {p.id for p in geometry if p.assembly_id == mechanism.id}, 'bypass_assembly_parts', mechanism.id)
        previous = None
        require(bool(mechanism.phases) and tuple(p.id for p in mechanism.phases[0].frames[0].parts) == roster,
            'bypass_motion_roster', mechanism.id)
        require(all(p.position_m == parts[p.id].position_m and p.size_m == parts[p.id].size_m
            for p in mechanism.phases[0].frames[0].parts), 'bypass_initial_part_poses', mechanism.id)
        for phase_index, phase in enumerate(mechanism.phases):
            a, b = phase.frames
            require(phase.duration_s > 0. and abs(b.at_s - a.at_s - phase.duration_s) <= 8 * ulp(b.at_s),
                'bypass_phase_time', phase.id)
            require((previous == a if previous is not None else a.at_s == 0.), 'bypass_phase_continuity', phase.id)
            previous = b
            require(tuple(p.id for p in a.parts) == tuple(p.id for p in b.parts) == roster,
                'bypass_motion_roster', phase.id)
            sweeps = tuple((p.id, sweep(box_bounds(p), box_bounds(q))) for p, q in zip(a.parts, b.parts))
            for identity, bound in sweeps:
                foreign_hits(identity + ':' + phase.id, bound)
                for other, target in static:
                    require(not overlap(bound, target), 'bypass_motion_collision', phase.id + ':' + identity + ' <> ' + other)
            for i, (p, q) in enumerate(zip(a.parts, b.parts)):
                for r, s in zip(a.parts[i + 1:], b.parts[i + 1:]):
                    require(not moving_overlap(box_bounds(p), box_bounds(q), box_bounds(r), box_bounds(s)),
                        'bypass_moving_pair', phase.id + ':' + p.id + ' <> ' + r.id)
            sb = sweep(sample_bounds(a.sample_position_m, sample.size_m), sample_bounds(b.sample_position_m, sample.size_m))
            if phase.kind == 'gravity':
                require(b.sample_position_m == gates[1].stop_m
                    and b.sample_position_m[0] == 53.95 and b.sample_position_m[2] == 10.11
                    and abs(b.sample_position_m[1] - .01 - ctx.landing_y) <= 8 * ulp(ctx.landing_y),
                    'bypass_gravity_landing', phase.id)
            foreign_hits(phase.id + ':sample', sb, phase.open_only, phase.kind == 'gravity')
            for other, target in static:
                require(not overlap(sb, target), 'bypass_sample_collision', phase.id + ' <> ' + other)
            for p, q in zip(a.parts, b.parts):
                if phase.kind == 'gravity':
                    conflict = overlap(sb, sweep(box_bounds(p), box_bounds(q)))
                else:
                    conflict = moving_overlap(sample_bounds(a.sample_position_m, sample.size_m),
                        sample_bounds(b.sample_position_m, sample.size_m), box_bounds(p), box_bounds(q))
                require(not conflict, 'bypass_sample_moving_collision', phase.id + ' <> ' + p.id)
            if phase.kind != 'gravity':
                contacts = {**dict(original), **dict(static)}
                fractions = {0., 1.}
                for contact in phase.contact_ids:
                    if contact not in contacts:
                        continue
                    target = contacts[contact]
                    for axis in (0, 2):
                        delta = b.sample_position_m[axis] - a.sample_position_m[axis]
                        if delta:
                            for edge in (target.min[axis], target.max[axis]):
                                for sign in (-1, 1):
                                    f = (edge - sign * sample.size_m[axis] / 2 - a.sample_position_m[axis]) / delta
                                    if 0. < f < 1.:
                                        fractions.add(f)
                ordered = sorted(fractions)
                fractions.update((x + y) / 2 for x, y in zip(ordered, ordered[1:]))
                for fraction in sorted(fractions):
                    frame = frame_at(phase, fraction)
                    supports = {**contacts, **{p.id: box_bounds(p) for p in frame.parts}}
                    if phase.kind == 'split_release' and fraction == 1.:
                        require(phase_index + 1 < len(mechanism.phases)
                            and mechanism.phases[phase_index + 1].kind == 'gravity'
                            and mechanism.phases[phase_index + 1].frames[0] == frame,
                            'bypass_release_boundary', phase.id)
                        continue
                    area = contact_area(sample_bounds(frame.sample_position_m, sample.size_m),
                        tuple(supports[c] for c in phase.contact_ids), phase.support_mode == 'com_bracket')
                    min_area = min(min_area, area)
            fractions = {0., 1.}
            for p, q in zip(a.parts, b.parts):
                start_bound, end_bound = box_bounds(p), box_bounds(q)
                full = sweep(start_bound, end_bound)
                for _, target in static:
                    if all(full.min[i] <= target.max[i] and target.min[i] <= full.max[i] for i in range(3)):
                        for axis in range(3):
                            for v, w in ((start_bound.min[axis], end_bound.min[axis]), (start_bound.max[axis], end_bound.max[axis])):
                                if w != v:
                                    for edge in (target.min[axis], target.max[axis]):
                                        fraction = (edge - v) / (w - v)
                                        if 0. < fraction < 1.:
                                            fractions.add(fraction)
            ordered = sorted(fractions)
            fractions.update((x + y) / 2 for x, y in zip(ordered, ordered[1:]))
            for fraction in fractions:
                frame = frame_at(phase, fraction)
                moving = tuple((p.id, box_bounds(p)) for p in frame.parts)
                platens = tuple(box_bounds(p) for p in frame.parts if parts[p.id].role == 'lift_platen')
                cables = tuple(box_bounds(p) for p in frame.parts if parts[p.id].role == 'cable')
                for platen in platens:
                    patches = tuple(Bounds(min=(c.min[0], platen.max[1] - .01, c.min[2]),
                        max=(c.max[0], c.min[1], c.max[2])) for c in cables
                        if abs(c.min[1] - platen.max[1]) <= 8 * ulp(platen.max[1]))
                    target = Bounds(min=(platen.min[0], platen.max[1], platen.min[2]),
                        max=(platen.max[0], platen.max[1] + .01, platen.max[2]))
                    contact_area(target, patches, True)
                reached, area = support_graph(moving, static)
                require(reached == set(roster), 'bypass_moving_support', phase.id + ':' + str(fraction) + ':'
                    + ','.join(p for p in roster if p not in reached))
                hardware_area = min(hardware_area, area)
            phase_count += len(sweeps) + 1
    require(gates[0].id == 'closed' and gates[0].source_time_s == 0. and gates[1].id == 'open'
        and gates[1].source_time_s == 1.5 and gates[1].hold_source_pose, 'bypass_gate_scenarios', 'native hold')
    rows = sorted(p.position_m[2] for p in geometry if p.id.startswith('bypass:terminal:gallery:header:'))
    maximum_span = max(b - a for a, b in zip(rows, rows[1:]))
    throat = apertures[0].clear_bounds_m
    passage = [b for identity, b in static if ':wall:' not in identity and b.min[2] < throat.max[2] and throat.min[2] < b.max[2]]
    for mechanism in mechanisms:
        for phase in mechanism.phases:
            for a, b in zip(phase.frames[0].parts, phase.frames[1].parts):
                full = sweep(box_bounds(a), box_bounds(b))
                if full.min[2] < throat.max[2] and throat.min[2] < full.max[2]:
                    passage.append(full)
    aperture_clearance = min(min(b.min[i] - throat.min[i], throat.max[i] - b.max[i]) for b in passage for i in (0, 1))
    require(aperture_clearance > 0., 'bypass_aperture_clearance', str(aperture_clearance))
    return Proof(source_triangle_count=sum(len(m.triangles) for m in meshes), checked_original_parts=len(original),
        checked_world_footprints=len(ctx.world.footprints), checked_profile_boxes=len(profiles), checked_phase_bounds=phase_count,
        support_contact_min_area_m2=hardware_area, maximum_support_span_m=maximum_span, original_shaft_separation_m=shaft_separation,
        aperture_min_clearance_m=aperture_clearance, landing_contact_residual_m=ctx.landing_residual)
