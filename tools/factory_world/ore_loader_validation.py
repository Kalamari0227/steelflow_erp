from math import ulp
from typing import TYPE_CHECKING

from app.operations.world_types import Footprint, Pose, require
from .charge_bypass_geometry import box_bounds, contact_area, footprint_bounds, frame_at, mesh_hits, overlap, sample_bounds, sweep
from .charge_bypass_validation import face_contact, moving_overlap, profile_boxes, support_graph, wall_panels
from .miniature_roller_links import Bounds, NativeMesh
from .ore_loader_models import LoaderBox, LoaderPhase, LoaderProof
from .ore_loader_material import bearing_area, verify_preparation

if TYPE_CHECKING:
    from .miniature_ore_loader import LoaderContext


def intersects_material(bound: Bounds, mesh: NativeMesh) -> bool:
    if not overlap(bound, mesh.bounds):
        return False
    if mesh_hits(bound, mesh, (0., 0., 0.)):
        return True
    center = tuple((a + b) / 2 for a, b in zip(bound.min, bound.max))
    for triangle in mesh.triangles:
        a, b, c = (mesh.vertices[i] for i in triangle)
        u, v = tuple(b[i] - a[i] for i in range(3)), tuple(c[i] - a[i] for i in range(3))
        normal = (u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0])
        if sum(normal[i] * (center[i] - a[i]) for i in range(3)) > 0.:
            return False
    return True


def tool_contacts(sample: Bounds, pads: tuple[Bounds, ...]) -> tuple[float, ...]:
    areas = []
    for pad in pads:
        if abs(pad.max[1] - sample.min[1]) > 8 * max(ulp(pad.max[1]), ulp(sample.min[1])):
            continue
        widths = tuple(min(sample.max[i], pad.max[i]) - max(sample.min[i], pad.min[i]) for i in (0, 2))
        if all(width > 8 * max(ulp(v) for v in (sample.min[i], sample.max[i], pad.min[i], pad.max[i]))
                for width, i in zip(widths, (0, 2))):
            areas.append(widths[0] * widths[1])
    return tuple(areas)


def inspect_loader(ctx: 'LoaderContext', geometry: tuple[LoaderBox, ...], phases: tuple[LoaderPhase, ...]) -> LoaderProof:
    verify_preparation(next(p for p in ctx.stockpile.piles if p.id == ctx.stockpile.selected_pile_id),
        ctx.stockpile.prepared_meshes, ctx.stockpile.preparation)
    parts = {p.id: p for p in geometry}
    require(len(parts) == len(geometry) and bool(geometry), 'ore_parts', 'unique finite parts')
    roster = tuple(p.id for p in geometry if p.motion_group is not None)
    static = tuple((p.id, box_bounds(p)) for p in geometry if p.motion_group is None)
    original = tuple((p.id, footprint_bounds(Footprint(id='original', owner_id='original',
        pose=Pose(position=p.position_m, yaw_rad=p.yaw_rad), size_m=p.size_m))) for p in ctx.base.original)
    inherited = tuple((p.id, box_bounds(p)) for p in ctx.frozen.geometry)
    require(ctx.base.world.spatial is not None, 'ore_spatial', 'world')
    proxies = {p.id: p for p in ctx.base.world.footprints}
    for identity, position, size in (
        ('fp:ORE-SOURCE', (82.5, 6., -390.), (85., 12., 36.)),
        ('fp:facility-ore-source', (94.5, 12., -400.), (189., 24., 120.))):
        p = proxies[identity]
        require(p.owner_id == identity.removeprefix('fp:') and p.pose.position == position
            and p.pose.yaw_rad == 0. and p.size_m == size, 'ore_proxy_registration', identity)
    require(ctx.stockpile.replaced_proxy_ids == ('fp:facility-ore-source', 'fp:ORE-SOURCE'), 'ore_proxy_scope', 'exact two')
    halls = {h.footprint_id for h in ctx.base.world.spatial.halls}
    footprints = tuple((p.id, footprint_bounds(p)) for p in ctx.base.world.footprints
        if p.id not in halls and p.id != 'fp:ORE-SOURCE')
    walls = tuple((identity, bound) for identity, bound in wall_panels(ctx.base, ctx.frozen.apertures[0])
        if not identity.startswith('facility-ore-source:'))
    profiles = profile_boxes(ctx.base)
    source_boxes = tuple((p.id, box_bounds(p)) for p in ctx.stockpile.fixed_boxes)
    foreign = (*original, *inherited, *footprints, *walls, *profiles, *source_boxes)
    active = tuple(m for m in (*ctx.stockpile.piles, *ctx.stockpile.prepared_meshes)
        if m.id in ctx.stockpile.active_material_mesh_ids)
    require({m.id for m in active} == {m.id for m in ctx.stockpile.piles if m.id != ctx.stockpile.selected_pile_id}
        | {m.id for m in ctx.stockpile.prepared_meshes}, 'ore_prepared_material_scope', 'no duplicated original pile')
    meshes = tuple(NativeMesh(name=m.id, vertices=m.vertices_m, triangles=m.triangles, bounds=m.bounds_m) for m in active)
    envelope = Bounds(min=tuple(min(box_bounds(p).min[i] for p in geometry) for i in range(3)),
        max=tuple(max(box_bounds(p).max[i] for p in geometry) for i in range(3)))
    nearby = tuple((identity, b) for identity, b in foreign if overlap(envelope, b))
    def check(identity: str, bound: Bounds) -> None:
        for other, target in nearby:
            require(not overlap(bound, target), 'ore_foreign_collision', identity + ' <> ' + other)
        for mesh in meshes:
            require(not intersects_material(bound, mesh), 'ore_source_material_collision', identity + ' <> ' + mesh.name)
    for i, (identity, bound) in enumerate(static):
        check(identity, bound)
        for other, target in static[i + 1:]:
            require(not overlap(bound, target), 'ore_static_collision', identity + ' <> ' + other)
    apron_anchors = tuple((p.id, box_bounds(p)) for p in ctx.stockpile.fixed_boxes if p.role == 'apron')
    reached, minimum = support_graph(static, apron_anchors)
    require(reached == {p for p, _ in static}, 'ore_static_support', str(sorted({p for p, _ in static} - reached)))
    expected_stages = ('acquire', 'hoist', 'travel', 'lower', 'release', 'fall', 'belt_travel')
    expected_owners = (('stockpile', 'loader'), *(('loader', 'loader'),) * 4, ('loader', 'belt'), ('belt', 'belt'))
    require(tuple(p.stage for p in phases) == expected_stages, 'ore_phase_order', 'source→loader→belt')
    require(tuple((p.ownership_before, p.ownership_after) for p in phases) == expected_owners, 'ore_ownership', 'one source grain')
    require(tuple(p.id for p in phases[0].frames[0].parts) == roster, 'ore_frame_roster', 'initial')
    require(all(p.position_m == parts[p.id].position_m and p.size_m == parts[p.id].size_m
        for p in phases[0].frames[0].parts), 'ore_initial_parts', 'WORLD registration')
    def tine_areas(frame) -> tuple[float, ...]:
        pads = tuple(box_bounds(p) for p in frame.parts if parts[p.id].role == 'fork_tine')
        return tool_contacts(sample_bounds(frame.sample_position_m, (.02, .02, .02)), pads)
    initial_tool_area = sum(tine_areas(phases[0].frames[0]))
    retained_areas = tine_areas(phases[0].frames[-1])
    require(initial_tool_area == 0. and len(retained_areas) == 2 and min(retained_areas) > 0.,
        'ore_actual_acquisition', 'disengaged→two finite positive supports')
    initial = phases[0].frames[0].sample_position_m
    body, ridge = ctx.stockpile.prepared_meshes
    initial_bounds = sample_bounds(initial, (.02, .02, .02))
    material_area = bearing_area(ridge, initial_bounds, ctx.stockpile.pickup_material_m[1])
    require(initial == (80.5, 3.99, -402.) and abs(initial_bounds.min[1] - 3.98) <= 8 * ulp(3.98)
        and ctx.stockpile.pickup_material_m == (80.5, 3.98, -402.) and material_area > 1e-4
        and body.bounds_m.min[1] == 0. and body.bounds_m.max[1] == ridge.bounds_m.min[1] == 3.977
        and ridge.bounds_m.max[1] == 3.98 and bearing_area(ridge, ridge.bounds_m, 3.977) > 0.,
        'ore_source_contact', 'grounded prepared original material, finite bearing')
    previous, checked = None, 0
    for index, phase in enumerate(phases):
        a, b = phase.frames
        require(a.at_s == 0. if previous is None else previous == a, 'ore_phase_gap', phase.id)
        require(phase.duration_s > 0. and abs(b.at_s - a.at_s - phase.duration_s) <= 8 * ulp(b.at_s), 'ore_phase_time', phase.id)
        require(tuple(p.id for p in a.parts) == tuple(p.id for p in b.parts) == roster, 'ore_frame_roster', phase.id)
        previous = b
        for i, (p, q) in enumerate(zip(a.parts, b.parts)):
            full = sweep(box_bounds(p), box_bounds(q))
            check(phase.id + ':' + p.id, full)
            for other, target in static:
                require(not overlap(full, target), 'ore_moving_collision', phase.id + ':' + p.id + ' <> ' + other)
            for r, s in zip(a.parts[i + 1:], b.parts[i + 1:]):
                require(not moving_overlap(box_bounds(p), box_bounds(q), box_bounds(r), box_bounds(s)), 'ore_moving_pair', p.id + ' <> ' + r.id)
        sa, sb = sample_bounds(a.sample_position_m, (.02, .02, .02)), sample_bounds(b.sample_position_m, (.02, .02, .02))
        full = sweep(sa, sb)
        check(phase.id + ':sample', full)
        for identity, bound in static:
            require(not overlap(full, bound), 'ore_sample_collision', phase.id + ' <> ' + identity)
        for p, q in zip(a.parts, b.parts):
            conflict = overlap(full, sweep(box_bounds(p), box_bounds(q))) if phase.stage == 'fall' else moving_overlap(sa, sb, box_bounds(p), box_bounds(q))
            require(not conflict, 'ore_sample_hardware_collision', phase.id + ' <> ' + p.id)
        fractions = {0., 1.}
        for p, q in zip(a.parts, b.parts):
            start, end = box_bounds(p), box_bounds(q)
            swept = sweep(start, end)
            for _, target in static:
                if all(swept.min[i] <= target.max[i] and target.min[i] <= swept.max[i] for i in range(3)):
                    for axis in range(3):
                        for v, w in ((start.min[axis], end.min[axis]), (start.max[axis], end.max[axis])):
                            if v != w:
                                for edge in (target.min[axis], target.max[axis]):
                                    f = (edge - v) / (w - v)
                                    if 0. < f < 1.:
                                        fractions.add(f)
        ordered = sorted(fractions)
        for p, q in zip(a.parts, b.parts):
            start, end = box_bounds(p), box_bounds(q)
            for axis in (0, 2):
                for v, w in ((start.min[axis] - sa.max[axis], end.min[axis] - sb.max[axis]),
                        (start.max[axis] - sa.min[axis], end.max[axis] - sb.min[axis])):
                    if v != w:
                        f = -v / (w - v)
                        if 0. < f < 1.:
                            fractions.add(f)
        ordered = sorted(fractions)
        fractions.update((x + y) / 2 for x, y in zip(ordered, ordered[1:]))
        for fraction in sorted(fractions):
            frame = frame_at(phase, fraction)
            moving = tuple((p.id, box_bounds(p)) for p in frame.parts)
            rooted, area = support_graph(moving, static)
            require(rooted == set(roster), 'ore_moving_support', phase.id + ':' + str(fraction) + ':' + str(sorted(set(roster) - rooted)))
            minimum = min(minimum, area)
            crosshead = next(box_bounds(p) for p in frame.parts if parts[p.id].role == 'fork_crosshead')
            cables = tuple(box_bounds(p) for p in frame.parts if parts[p.id].role == 'cable')
            upper = tuple(box_bounds(p) for p in frame.parts if parts[p.id].role == 'anchor_beam')
            for cable in cables:
                area = (cable.max[0] - cable.min[0]) * (cable.max[2] - cable.min[2])
                require(sum(face_contact(cable, anchor) for anchor in upper) >= area - 8 * ulp(area)
                    and face_contact(cable, crosshead) >= area - 8 * ulp(area),
                    'ore_full_cable_seating', phase.id)
            tension = tuple(Bounds(min=(c.min[0], crosshead.max[1] - .01, c.min[2]), max=(c.max[0], c.min[1], c.max[2]))
                for c in cables if abs(c.min[1] - crosshead.max[1]) <= 8 * ulp(crosshead.max[1]))
            contact_area(Bounds(min=(crosshead.min[0], crosshead.max[1], crosshead.min[2]),
                max=(crosshead.max[0], crosshead.max[1] + .01, crosshead.max[2])), tension, True)
            if phase.stage != 'fall' and not (phase.stage == 'release' and fraction == 1.):
                if phase.stage == 'acquire' and len(tine_areas(frame)) < 2:
                    require(frame.sample_position_m == initial and phase.ownership_before == 'stockpile',
                        'ore_acquire_source_contact', phase.id)
                    continue
                contacts = {**dict(original), **{p.id: box_bounds(p) for p in frame.parts}}
                contact_area(sample_bounds(frame.sample_position_m, (.02, .02, .02)),
                    tuple(contacts[c] for c in phase.contact_ids), phase.support_mode == 'com_bracket')
        if phase.stage == 'release':
            require(index + 1 < len(phases) and phases[index + 1].stage == 'fall'
                and phases[index + 1].frames[0] == b, 'ore_release_boundary', phase.id)
        checked += len(roster) + 1
    require(phases[-2].frames[-1].sample_position_m == ctx.receiver.handoff_m
        and phases[-1].frames[-1].sample_position_m == ctx.receiver.downstream_m,
        'ore_real_deck_continuation', ctx.receiver.deck_id)
    rows = sorted({p.position_m[2] for p in geometry if p.role == 'post'})
    retained_forks = tuple(box_bounds(p) for p in phases[0].frames[-1].parts if parts[p.id].role == 'fork_tine')
    body_gap = min(b.min[1] for b in retained_forks) - body.bounds_m.max[1]
    ridge_gap = min(max(b.min[0] - ridge.bounds_m.max[0], ridge.bounds_m.min[0] - b.max[0]) for b in retained_forks)
    require(body_gap > 0. and ridge_gap > 0., 'ore_fork_clearance', 'source removal slots')
    return LoaderProof(checked_original_parts=len(original) + len(inherited), checked_profile_boxes=len(profiles),
        checked_source_triangles=sum(len(m.triangles) for m in meshes), checked_phase_bounds=checked,
        minimum_hardware_contact_m2=minimum, maximum_gantry_bay_m=max(b - a for a, b in zip(rows, rows[1:])),
        surface_contact_residual_m=initial_bounds.min[1] - 3.98, belt_landing_residual_m=ctx.receiver.handoff_m[1] - .01 - ctx.receiver.deck_bounds_m.max[1],
        initial_tool_contact_m2=initial_tool_area, retained_tool_contact_m2=sum(retained_areas), initial_material_contact_m2=material_area,
        fork_body_clearance_m=body_gap, fork_ridge_clearance_m=ridge_gap)
