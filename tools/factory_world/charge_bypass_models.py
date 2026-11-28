from typing import Literal, get_args, get_origin

from pydantic import ConfigDict, StrictBool, model_validator

from app.operations.world_types import NonNegativeInteger, Number, Point, Record, Size, require
from .miniature_roller_links import Bounds


class DesignRecord(Record):
    model_config = ConfigDict(revalidate_instances='always')

    @model_validator(mode='before')
    @classmethod
    def literal_wire_types(cls, value: object) -> object:
        if isinstance(value, dict):
            for name, field in cls.model_fields.items():
                if name not in value or get_origin(field.annotation) is not Literal:
                    continue
                choices = get_args(field.annotation)
                if all(type(v) is bool for v in choices):
                    require(type(value[name]) is bool, 'bypass_boolean_wire_type', name)
                elif all(type(v) in (int, float) for v in choices):
                    require(type(value[name]) in (int, float), 'bypass_number_wire_type', name)
        return value


class Source(DesignRecord):
    path: str
    sha256: str


class HistoricalSource(DesignRecord):
    source_path: str
    resolved_path: str
    sha256: str


class Box(DesignRecord):
    id: str
    assembly_id: str
    role: Literal['foot', 'post', 'deck', 'girder', 'header', 'finger', 'motor', 'tray_skid',
        'tray_frame', 'guide', 'gate_leaf', 'gate_carriage', 'gate_hanger', 'lift_guide', 'lift_platen',
        'cable', 'funnel_wall', 'frame']
    shape: Literal['box'] = 'box'
    position_m: Point
    size_m: Size
    yaw_rad: Literal[0.] = 0.
    radius_m: None = None
    length_m: None = None
    axis_m: None = None
    origin: Literal['new_project_design'] = 'new_project_design'
    motion_group: str | None = None


class PartPose(DesignRecord):
    id: str
    position_m: Point
    size_m: Size
    yaw_rad: Literal[0.] = 0.


class Frame(DesignRecord):
    at_s: Number
    sample_position_m: Point
    parts: tuple[PartPose, ...]


class Phase(DesignRecord):
    id: str
    kind: Literal['driven_feed', 'carrier_slide', 'powered_lift', 'split_release', 'gravity']
    duration_s: Number
    interpolation: Literal['linear', 'gravity'] = 'linear'
    frames: tuple[Frame, Frame]
    contact_ids: tuple[str, ...]
    support_mode: Literal['full_footprint', 'com_bracket', 'gravity'] = 'full_footprint'
    open_only: StrictBool = False


class Mechanism(DesignRecord):
    id: Literal['corner0', 'corner1', 'terminal']
    kind: str
    part_ids: tuple[str, ...]
    support_ids: tuple[str, ...]
    source_start_m: Point
    source_end_m: Point
    phases: tuple[Phase, ...]
    closed_wait_s: Number | None = None
    closed_wait_m: Point | None = None
    qualification: Literal['CONDITIONAL_PROJECT_DESIGN'] = 'CONDITIONAL_PROJECT_DESIGN'


class Sample(DesignRecord):
    size_m: Size = (.02, .02, .02)
    mass_kg: None = None
    scope: Literal['representative_design_granule'] = 'representative_design_granule'


class Occurrence(DesignRecord):
    id: str
    product_id: str
    branch_id: str
    source_connection_id: str
    from_stage_id: str
    to_stage_id: str


class Aperture(DesignRecord):
    id: str
    source_hall_id: str
    wall_face: Literal['north'] = 'north'
    wall_thickness_m: Number
    outer_bounds_m: Bounds
    clear_bounds_m: Bounds
    frame_ids: tuple[str, ...]
    structural_status: Literal['PENDING'] = 'PENDING'


class Equipment(DesignRecord):
    owner_id: Literal['CHARGE-A'] = 'CHARGE-A'
    asset_id: Literal['steelflow:charge:CHARGE-A'] = 'steelflow:charge:CHARGE-A'
    source_glb_path: str
    source_glb_sha256: str
    position_m: Point
    yaw_rad: Literal[0.] = 0.
    scale: Point = (1., 1., 1.)


class Baseline(DesignRecord):
    status: Literal['REJECTED'] = 'REJECTED'
    terminal_gap_m: Number
    corner_gaps_m: tuple[Number, Number]
    blockers: tuple[str, ...]
    detail: str


class GateScenario(DesignRecord):
    id: Literal['closed', 'open']
    source_time_s: Number
    hold_source_pose: Literal[True] = True
    stop_m: Point
    source_contact_node_id: str
    source_triangle_ids: tuple[NonNegativeInteger, ...]
    held_part_ids: tuple[str, ...]
    detail: str


class Proof(DesignRecord):
    geometry_status: Literal['VERIFIED_CONDITIONAL'] = 'VERIFIED_CONDITIONAL'
    static_collisions: Literal[0] = 0
    sample_collisions: Literal[0] = 0
    support_failures: Literal[0] = 0
    phase_gaps: Literal[0] = 0
    source_triangle_count: NonNegativeInteger
    checked_original_parts: NonNegativeInteger
    checked_world_footprints: NonNegativeInteger
    checked_profile_boxes: NonNegativeInteger
    checked_phase_bounds: NonNegativeInteger
    support_contact_min_area_m2: Number
    maximum_support_span_m: Number
    allowable_structural_span_m: None = None
    original_shaft_separation_m: Number
    aperture_min_clearance_m: Number
    landing_contact_residual_m: Number
    structural_admission: Literal['PENDING'] = 'PENDING'


class ChargeBypass(DesignRecord):
    schema_version: Literal[1] = 1
    revision: Literal['task7-charge-bypass-v1'] = 'task7-charge-bypass-v1'
    units: Literal['m'] = 'm'
    up_axis: Literal['Y'] = 'Y'
    status: Literal['CONDITIONAL_PROJECT_DESIGN'] = 'CONDITIONAL_PROJECT_DESIGN'
    path_admitted: Literal[False] = False
    physical_admitted: Literal[False] = False
    world_publications: Literal[0] = 0
    material_admission: Literal['PENDING'] = 'PENDING'
    wll_kg: None = None
    throughput_kg_s: None = None
    timing_scope: Literal['design_kinematic_example_not_throughput'] = 'design_kinematic_example_not_throughput'
    baseline_sha256: str
    world_sha256: str
    sources: tuple[Source, ...]
    historical_sources: tuple[HistoricalSource, ...]
    source_connection_ids: tuple[str, ...]
    occurrences: tuple[Occurrence, ...]
    source_equipment: Equipment
    sample: Sample
    baseline: Baseline
    geometry: tuple[Box, ...]
    mechanisms: tuple[Mechanism, ...]
    apertures: tuple[Aperture, ...]
    gate_scenarios: tuple[GateScenario, GateScenario]
    proof: Proof
    limitations: tuple[str, ...]
