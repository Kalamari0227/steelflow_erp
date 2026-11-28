import json
from hashlib import sha256
from math import dist
from itertools import product
from pathlib import Path

from app.operations.world_contract import FactoryWorld, parse_world
from app.operations.world_geometry import compose_pose, transform_point, inside_envelope
from app.operations.world_types import Footprint, Node, Point, Pose, Segment, WorldContractError, require
from app.operations.world_spatial_types import DesignProfile, SegmentPolicy
from app.operations.world_trajectory import Trajectory
from app.operations.world_layout_physics import validate_sweeps
from app.operations.world_clearance import sweep_height
from tools.qa.coverage_models import Registry
from .miniature_receiver_models import (FrozenManifest, LegacyMatrix, LiquidConnection, MappedState,
    MappedSurface, NativeReport, PhysicalIssue, ReceiverAlignment, ReceiverDiagnostic,
    ReceiverDiagnostics, ReceiverDocuments, SourceApproval)


SOURCE_PATHS = (
    'assets/source/transport/recipe.json', 'assets/source/transport/handling.py',
    'assets/source/transport/bulk.py', 'assets/source/transport/rail.py',
    'assets/source/transport/ships.py', 'shared/transport-mechanics.json',
    'shared/coverage-registry.json', 'backend/app/data/operations_routes.json',
    'tools/factory_world/design.py',
)


def contact_matrix(world: FactoryWorld, root: Path) -> dict[str, object]:
    require(world.spatial is not None, 'spatial_required', 'world')
    registry = json.loads((root / 'shared/coverage-registry.json').read_bytes())
    recipes = json.loads((root / 'backend/app/data/operations_routes.json').read_bytes())
    recipe_by_product = {row['product_id']: row for row in recipes['recipes']}
    source_recipe = json.loads((root / 'assets/source/transport/recipe.json').read_bytes())
    models = {row['variant']: row for row in source_recipe['models']}
    owners = {row.id: row for row in world.owners}
    nodes = {row.id: row for row in world.nodes}
    ports = {row.id: row for row in world.ports}
    rows = []
    for reach in world.spatial.crane_reaches:
        port_ids = tuple(dict.fromkeys((*reach.pick_port_ids, *reach.drop_port_ids)))
        target_owners = {ports[identity].owner_id for identity in port_ids}
        steps = [row for row in registry['observed_inventory']['compiled_steps']
                 if row['equipment_id'] in target_owners]
        bindings = [row for row in world.spatial.coverage
                    if row.owner_id in target_owners and row.kind != 'asset_kind']
        products = sorted({row['product_id'] for row in steps}
                          | {product for row in bindings for product in row.product_ids})
        forms = sorted({row[key] for row in steps for key in ('input_form', 'output_form')})
        contact_rows = []
        for identity in port_ids:
            port = ports[identity]
            owner = owners[port.owner_id]
            socket = next(row for row in owner.sockets if row.id == port.socket_id)
            contact_rows.append({
                'port_id': identity, 'owner_id': owner.id, 'socket_id': socket.id,
                'owner_pose': owner.pose.model_dump(), 'local_pose': socket.pose.model_dump(),
                'world_position_m': nodes[port.node_id].position,
                'fixed_work_datum': socket.id in ('work', 'hold'),
                'transport_relocation_allowed': socket.id not in ('work', 'hold'),
                'incident_segment_ids': [row.id for row in world.segments
                    if port.node_id in (row.from_node_id, row.to_node_id)],
            })
        if reach.owner_id.startswith('gantry:'):
            variants = ['variant:fleet:crane:standard', 'variant:fleet:crane:overhead']
            proposed = 'adjacent supported transfer; continuous carrier/roller to external dock'
            gap = ('No exact placement-to-source binding. COIL eye tool cannot establish '
                   'strip-process, slab, bloom, billet, plate or molten-metal custody.')
        elif 'reclaimer' in reach.owner_id:
            variants = ['variant:fleet:reclaimer:standard']
            proposed = 'source-supported boom contact to a continuous raw-material conveyor'
            gap = 'Exact boom/grab contact, bulk material envelope and source root state unbound.'
        elif reach.owner_id.startswith('port-crane:'):
            variants = ['variant:fleet:crane:port']
            proposed = 'separate short quay-to-hold transfer within 20m source jib workspace'
            gap = 'Exact pedestal/slew/hoist/material contact unbound; raw bulk needs grab variant.'
        else:
            variants = []
            proposed = 'form-specific supported rail/ladle/customer transfer; source contract required'
            gap = 'No exact source hardware/contact contract for this transfer owner and material.'
        rows.append({
            'owner_id': reach.owner_id, 'reach_id': reach.id, 'status': 'PENDING',
            'pick_port_ids': reach.pick_port_ids, 'drop_port_ids': reach.drop_port_ids,
            'product_ids': products, 'requirement_ids': sorted({row.source_id for row in bindings}),
            'compiled_step_ids': [row['id'] for row in steps], 'transported_forms': forms,
            'form_basis': 'exact compiled steps on endpoint owners; additional source-function forms unresolved',
            'mass_basis': [{'product_id': product, 'initial_kg': recipe_by_product[product]['initial_kg'],
                'note': 'recipe initial mass; per-step transformed/split load requires material-version contract'}
                for product in products if product in recipe_by_product],
            'dimensions_m': None,
            'dimensions_pending_reason': 'Future material-instance dimensions are unknown; this alone is not a layout blocker. Declared family design envelopes may bound admission.',
            'transport_design_envelopes': [profile.model_dump() for profile in world.spatial.profiles
                if any(profile.mode in ports[identity].modes for identity in port_ids)],
            'contacts': contact_rows,
            'material_contact_convention': source_recipe['physical_priority'],
            'candidate_variants': [{'variant': variant, 'registered': models[variant]['registered']}
                for variant in variants if variant in models],
            'source_binding': None, 'pending_reason': gap,
            'required_joint_contact_states': None,
            'joint_state_pending_reason': 'Requires actual material-local support/grip transform and exact hardware root pose.',
            'broad_phase_radius_m': reach.max_radius_m,
            'maximum_endpoint_separation_m': max((dist(nodes[ports[a].node_id].position,
                nodes[ports[b].node_id].position) for a in port_ids for b in port_ids), default=0),
            'proposed_supported_path': proposed,
        })
    require({row['reach_id'] for row in rows} == {row.id for row in world.spatial.crane_reaches}
            and len(rows) == len(world.spatial.crane_reaches), 'contact_matrix_coverage', 'crane_reaches')
    return {
        'schema_version': 1, 'status': 'PENDING_HARDWARE_CONTACTS',
        'world_sha256': sha256(world.model_dump_json().encode()).hexdigest(),
        'world_hash_convention': 'canonical parsed serialization; input raw hash recorded separately by caller',
        'source_sha256': {path: sha256((root / path).read_bytes()).hexdigest() for path in SOURCE_PATHS},
        'rows': rows, 'reach_count': len(rows),
        'source_geometry_limits': {
            'gantry_bridge_z_m': [0, 6], 'gantry_trolley_x_m': [-1.6, 0],
            'gantry_hoist_y_m': [0, 2], 'gantry_eye_grip_y_m': [2.9, 4.9],
            'gantry_eye_forms': ['COIL'], 'port_jib_length_m': 20,
            'port_slew_rad': [0, .6], 'port_hoist_y_m': [0, 2],
        },
        'admission_boundary': 'Inventory and hardware requests only; no custody edge admitted.',
    }


def inverse_pose(pose: Pose) -> Pose:
    rotation = Pose(position=(0, 0, 0), yaw_rad=-pose.yaw_rad)
    return Pose(position=transform_point(tuple(-x for x in pose.position), rotation), yaw_rad=-pose.yaw_rad)


def receiver_approach(world: FactoryWorld, identity: str, points: tuple[Point, ...]) -> PhysicalIssue | None:
    require(world.spatial is not None, 'spatial_required', 'receiver approach')
    profile = next(p for p in world.spatial.profiles if p.id == 'ladle-car')
    box = next(f for f in world.footprints if f.owner_id == identity)
    start, end = 'v2:receiver:'+identity+':entry', 'v2:receiver:'+identity+':stop'
    segment = Segment(id='probe:'+identity+':ladle:approach', from_node_id=start, to_node_id=end,
        mode='ladle', points=points, conflict_zone_ids=(), speed_m_per_sim_s=1)
    policy = SegmentPolicy(id='policy:'+segment.id, segment_id=segment.id,
        width_m=max(profile.size_m[2],profile.load_size_m[2])+2*profile.clearance_m,
        height_m=2*sweep_height(profile), profile_ids=(profile.id,), stop_ids=(), rail_block_ids=(), berth_ids=())
    candidate = world.model_copy(update={'nodes': (Node(id=start,position=points[0],modes=('ladle',)),
        Node(id=end,position=points[-1],modes=('ladle',)),*world.nodes), 'segments':(segment,*world.segments),
        'footprints':(box,*(f for f in world.footprints if f.id != box.id)),
        'spatial':world.spatial.model_copy(update={'segment_policies':(policy,*world.spatial.segment_policies)})})
    hit: tuple[Trajectory,DesignProfile,tuple[str,...],Footprint] | None = None
    def observed(trajectory: Trajectory, actual_profile: DesignProfile, ids: tuple[str,...], actual_box: Footprint) -> None:
        nonlocal hit
        hit = (trajectory,actual_profile,ids,actual_box)
    try:
        validate_sweeps(parse_world(candidate.model_dump_json()),on_obstruction=observed)
    except WorldContractError as error:
        if hit is None:
            raise
        trajectory,actual_profile,ids,actual_box = hit
        if error.code != 'swept_obstruction' or ids[0] != segment.id or actual_profile.id != profile.id:
            raise
        endpoints = (p for part in reversed(trajectory.primitives) for p in (part.end,part.start))
        witness = next((p for p in endpoints if inside_envelope(p,actual_box.pose,actual_box.size_m)),None)
        return PhysicalIssue(code=error.code,reference=error.reference,segment_id=ids[0],
            footprint_id=actual_box.id,interference_witness_m=witness,profile_id=actual_profile.id,
            interference_witness_basis='trajectory_reference_point_inside_original_footprint' if witness else
                'conservative_envelope_hit_no_verified_inside_point')
    return None


def receiver_diagnostics(documents: ReceiverDocuments, alignments: tuple[ReceiverAlignment, ...]) -> ReceiverDiagnostics:
    world = parse_world(documents.draft.verified('draft'))
    registry = Registry.model_validate_json(documents.registry.verified('registry'))
    report = NativeReport.model_validate_json(documents.report.verified('report'))
    manifest = FrozenManifest.model_validate_json(documents.manifest.verified('manifest'))
    approval = SourceApproval.model_validate_json(documents.approval.verified('approval'))
    legacy = LegacyMatrix.model_validate_json(documents.legacy.verified('legacy'))
    require(approval.release.manifest_sha256 == documents.manifest.expected_sha256 and any(
        p.sha256 == documents.report.expected_sha256 and p.path.endswith('/ladle-transfer-source/source-geometry.json')
        for p in approval.manualQa.artifactRefs), 'receiver_source_approval', 'R4 manifest/report')
    expected = {Path(r.path).name:r.after_sha256 for r in manifest.source_changes
                if r.path.startswith('assets/source/transport/miniature/') and r.path.endswith('.py')}
    require(report.source_hashes == expected and report.external_inputs_sha256 == manifest.raw_inputs_sha256,
        'receiver_source_closure', 'R4 source/input hashes')
    require(world.spatial is not None and not world.spatial.crane_reaches, 'receiver_draft_profile', 'new draft')
    require(len(legacy.rows) == legacy.reach_count == len({r.reach_id for r in legacy.rows}) == 230,
        'receiver_legacy_matrix', '230 independent pending requests')
    require(set(report.receivers) == {'CAST-SLAB','CAST-BLOOM','CAST-BILLET'} and
        len(alignments) == len({a.owner_id for a in alignments}) == 3 and
        {a.owner_id for a in alignments} == set(report.receivers), 'receiver_alignment_coverage', 'three casters')
    steps = {(s.product_id,s.ordinal):s for s in registry.observed_inventory.compiled_steps}
    connections = []; ids = set()
    for destination in registry.observed_inventory.compiled_steps:
        if destination.equipment_id not in report.receivers:
            continue
        source = steps.get((destination.product_id,destination.ordinal-1))
        require(source is not None and source.equipment_id == 'LF-A', 'receiver_source_step', destination.id)
        matches = [c for c in registry.observed_inventory.compiled_connections
                   if c.product_id == destination.product_id and c.ordinal == destination.ordinal]
        require(len(matches) == 1, 'receiver_connection_missing', destination.id)
        connection = matches[0]
        require(connection.id not in ids and connection.from_equipment_id == source.equipment_id
            and connection.to_equipment_id == destination.equipment_id, 'receiver_connection_direction', connection.id)
        require(source.output_form == destination.input_form == 'LIQUID_STEEL', 'receiver_connection_form', connection.id)
        ids.add(connection.id)
        connections.append(LiquidConnection(id=connection.id,product_id=destination.product_id,
            source_step_id=source.id,receiver_step_id=destination.id,source_owner_id='LF-A',
            receiver_owner_id=destination.equipment_id,source_output_form='LIQUID_STEEL',receiver_input_form='LIQUID_STEEL'))
    rows = []; owners = {o.id:o for o in world.owners}; profile = next(p for p in world.spatial.profiles if p.id == 'ladle-car')
    for alignment in sorted(alignments,key=lambda a:a.owner_id):
        identity = alignment.owner_id; source = report.receivers[identity]; owner = owners[identity]
        require(alignment.receiver_id == source.receiver == identity, 'receiver_identity', identity)
        source_path = 'assets/source/steelmaking/'+identity+'.blend'
        require(alignment.asset_sha256 == source.receiver_sha256 == manifest.raw_inputs_sha256.get(source_path),
            'receiver_source_hash', identity)
        source_root = Pose(position=source.receiver_root_position_m,yaw_rad=0)
        placed = compose_pose(alignment.owner_from_receiver_root,owner.pose)
        transform = compose_pose(inverse_pose(source_root),placed); rotation = Pose(position=(0,0,0),yaw_rad=transform.yaw_rad)
        car = source.support_states[0]
        require(any(c.lower == 'car_seat' for c in car.supports), 'receiver_car_datum', identity)
        track = (car.vessel_position_m[0],source_root.position[1]+profile.size_m[1]/2-profile.body_offset_m[1],car.vessel_position_m[2])
        approach = alignment.source_approach_points or ((track[0]-100,track[1],track[2]),track)
        require(len(approach)>=2 and dist(approach[-1],track)<=.01, 'receiver_approach_disconnected', identity)
        points = tuple(transform_point(p,transform)for p in approach)
        mapped = []
        for state in source.support_states:
            surfaces = tuple(MappedSurface(name=s.name,world_corners_m=tuple(transform_point(tuple(
                state.vessel_position_m[i]+corner[i]+(state.gate_opening_m if s.name=='outlet_gate' and i==0 else 0)
                for i in range(3)),transform)for corner in product(*zip(s.bounds_relative_to_vessel_m.lower,s.bounds_relative_to_vessel_m.upper))))
                for s in source.vessel_local_surfaces)
            mapped.append(MappedState(frame=state.frame,vessel_world_m=transform_point(state.vessel_position_m,transform),
                support_pairs=tuple((c.upper,c.lower)for c in state.supports),
                upper_normals_world=tuple(transform_point(c.upper_normal,rotation)for c in state.supports),
                lower_normals_world=tuple(transform_point(c.lower_normal,rotation)for c in state.supports),surfaces=surfaces))
        work = next(s for s in owner.sockets if s.id=='work')
        connected = any(dist(n.position,points[0])<=.01 and 'ladle' in n.modes and any(
            s.mode=='ladle' and n.id in (s.from_node_id,s.to_node_id)for s in world.segments)for n in world.nodes)
        rows.append(ReceiverDiagnostic(receiver_id=identity,source_asset_sha256=source.receiver_sha256,
            legacy_receiver_request_id=next(r.reach_id for r in legacy.rows if r.reach_id=='reach:station-crane:ladle:'+identity),
            connections=tuple(c for c in connections if c.receiver_owner_id==identity),source_from_receiver_root=source_root,
            owner_from_receiver_root=alignment.owner_from_receiver_root,world_from_source=transform,source_from_world=inverse_pose(transform),
            world_lip_m=transform_point((source.receiver_aperture.center_x,source.receiver_aperture.lip_y,source.receiver_aperture.center_z),transform),
            world_target_vessel_m=transform_point(transform_point(source.target_vessel_root_receiver_local_m,source_root),transform),
            world_car_vessel_m=transform_point(car.vessel_position_m,transform),world_track_datum_m=points[-1],
            roller_work_m=transform_point(work.pose.position,owner.pose),mapped_states=tuple(mapped),local_joint_ranges=source.joint_ranges,
            joint_axes_world=tuple(transform_point(j.axis,rotation)for j in source.joint_ranges),
            physical_issue=receiver_approach(world,identity,points),approach_start_connected=connected,
            pending_reasons=('owner_asset_root_binding_unproved','LF_A_loading_source_missing',
                'fleet_track_seat_alignment_unqualified','loaded_empty_approach_return_clearance_pending')))
    return ReceiverDiagnostics(receivers=tuple(rows),input_sha256=tuple((name,getattr(documents,name).expected_sha256)
        for name in type(documents).model_fields),legacy_reach_count=legacy.reach_count,
        legacy_raw_world_sha256=legacy.input_raw_sha256,legacy_parsed_world_sha256=legacy.world_sha256,
        legacy_source_paths=tuple(sorted(legacy.source_sha256)),current_contact_source_paths=SOURCE_PATHS,
        draft_reach_count=len(world.spatial.crane_reaches))
