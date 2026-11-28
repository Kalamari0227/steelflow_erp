from typing import Literal, Self

from pydantic import model_validator

from app.operations.world_types import NonNegativeInteger, Number, Point, require
from .charge_bypass_models import DesignRecord, HistoricalSource, Occurrence, PartPose, Phase, Sample, Source
from .miniature_roller_links import Bounds

LoaderRole = Literal['foot', 'post', 'cap', 'girder', 'rail', 'trolley_frame', 'anchor_beam',
    'winch', 'cable', 'fork_tine', 'fork_hanger', 'fork_crosshead', 'fork_drive']
MotionGroup = Literal['trolley', 'cable', 'fork', 'left', 'right']
LoaderStage = Literal['acquire', 'hoist', 'travel', 'lower', 'release', 'fall', 'belt_travel']
Custodian = Literal['stockpile', 'loader', 'belt']


class LoaderBox(PartPose):
    assembly_id: Literal['ore-loader'] = 'ore-loader'
    role: LoaderRole
    shape: Literal['box'] = 'box'
    radius_m: None = None
    length_m: None = None
    axis_m: None = None
    origin: Literal['new_project_design'] = 'new_project_design'
    motion_group: MotionGroup | None = None


class MaterialMesh(DesignRecord):
    id: str
    material: Literal['ORE', 'UNIDENTIFIED_GREY']
    color: str
    vertices_m: tuple[Point, ...]
    triangles: tuple[tuple[NonNegativeInteger, NonNegativeInteger, NonNegativeInteger], ...]
    bounds_m: Bounds
    origin: Literal['registered_original_scene_geometry', 'project_prepared_source_material'] = 'registered_original_scene_geometry'

    @model_validator(mode='after')
    def indexed_geometry_agrees(self) -> Self:
        require(len(self.vertices_m) >= 4 and len(self.triangles) >= 4
            and all(i < len(self.vertices_m) for tri in self.triangles for i in tri), 'ore_mesh_indices', self.id)
        require(self.bounds_m.min == tuple(min(p[i] for p in self.vertices_m) for i in range(3))
            and self.bounds_m.max == tuple(max(p[i] for p in self.vertices_m) for i in range(3)),
            'ore_mesh_bounds', self.id)
        return self


class SourceBox(PartPose):
    shape: Literal['box'] = 'box'
    role: Literal['retaining_frame', 'apron', 'lane_marker'] = 'retaining_frame'
    origin: Literal['registered_original_scene_geometry'] = 'registered_original_scene_geometry'


class MaterialPreparation(DesignRecord):
    kind: Literal['BOUNDED_ORIGINAL_MATERIAL_PREPARATION'] = 'BOUNDED_ORIGINAL_MATERIAL_PREPARATION'
    source_pile_id: str
    body_top_m: Number
    ridge_top_m: Number
    ridge_half_width_m: Number
    original_volume_m3: Number
    retained_volume_m3: Number
    removed_volume_m3: Number
    approval: Literal['PENDING'] = 'PENDING'


class Stockpile(DesignRecord):
    owner_id: Literal['ORE-SOURCE'] = 'ORE-SOURCE'
    original_work_m: Point
    miniature_work_m: Point
    registration_translation_m: Point
    source_type: Literal['REGISTERED_SOURCE_SCENE_GEOMETRY'] = 'REGISTERED_SOURCE_SCENE_GEOMETRY'
    shell_representation: Literal['REGISTER_SOURCE_OPEN_YARD'] = 'REGISTER_SOURCE_OPEN_YARD'
    replaced_proxy_ids: tuple[str, str]
    selected_pile_id: str
    pickup_material_m: Point
    pickup_contact: Literal['prepared_original_material_finite_bearing'] = 'prepared_original_material_finite_bearing'
    piles: tuple[MaterialMesh, ...]
    prepared_meshes: tuple[MaterialMesh, MaterialMesh]
    active_material_mesh_ids: tuple[str, ...]
    preparation: MaterialPreparation
    fixed_boxes: tuple[SourceBox, ...]
    qualification: Literal['PROJECT_REGISTRATION_NOT_NATIVE_CUSTODY'] = 'PROJECT_REGISTRATION_NOT_NATIVE_CUSTODY'
    initial_source_stability: Literal['FINITE_PREPARED_BEARING_VERIFIED'] = 'FINITE_PREPARED_BEARING_VERIFIED'


class LoaderPhase(Phase):
    stage: LoaderStage
    ownership_before: Custodian
    ownership_after: Custodian


class Receiver(DesignRecord):
    edge_id: str
    deck_id: str
    entry_m: Point
    direction_m: Point
    deck_bounds_m: Bounds
    handoff_m: Point
    downstream_m: Point
    downstream_distance_m: Number
    release_height_m: Number


class Ratings(DesignRecord):
    planned_tracked_metal_kg: NonNegativeInteger
    planned_mass_basis: Literal['tracked_metal_not_ore_gross_or_loader_rating'] = 'tracked_metal_not_ore_gross_or_loader_rating'
    original_stock_capacity_kg: NonNegativeInteger
    generic_port_capacity_kg: NonNegativeInteger
    conveyor_socket_rating_kg: NonNegativeInteger
    source_custody: Literal['PENDING'] = 'PENDING'
    loader_rating: None = None


class LoaderProof(DesignRecord):
    geometry_status: Literal['VERIFIED_CONDITIONAL'] = 'VERIFIED_CONDITIONAL'
    collisions: Literal[0] = 0
    support_failures: Literal[0] = 0
    phase_gaps: Literal[0] = 0
    checked_original_parts: NonNegativeInteger
    checked_profile_boxes: NonNegativeInteger
    checked_source_triangles: NonNegativeInteger
    checked_phase_bounds: NonNegativeInteger
    minimum_hardware_contact_m2: Number
    maximum_gantry_bay_m: Number
    allowable_structural_span_m: None = None
    surface_contact_residual_m: Number
    belt_landing_residual_m: Number
    initial_tool_contact_m2: Number
    retained_tool_contact_m2: Number
    initial_material_contact_m2: Number
    fork_body_clearance_m: Number
    fork_ridge_clearance_m: Number
    structural_admission: Literal['PENDING'] = 'PENDING'


class OreLoader(DesignRecord):
    schema_version: Literal[1] = 1
    revision: Literal['task7-ore-loader-v1'] = 'task7-ore-loader-v1'
    units: Literal['m'] = 'm'
    up_axis: Literal['Y'] = 'Y'
    status: Literal['CONDITIONAL_PROJECT_DESIGN'] = 'CONDITIONAL_PROJECT_DESIGN'
    baseline_sha256: str
    charge_bypass_sha256: str
    world_sha256: str
    sources: tuple[Source, ...]
    external_sources: tuple[HistoricalSource, ...]
    source_connection_ids: tuple[str, ...]
    occurrences: tuple[Occurrence, ...]
    source: Stockpile
    sample: Sample
    sample_id: Literal['ore-loader:sample:20mm'] = 'ore-loader:sample:20mm'
    geometry: tuple[LoaderBox, ...]
    phases: tuple[LoaderPhase, ...]
    receiver: Receiver
    ratings: Ratings
    proof: LoaderProof
    path_admitted: Literal[False] = False
    physical_admitted: Literal[False] = False
    world_publications: Literal[0] = 0
    material_admission: Literal['PENDING'] = 'PENDING'
    wll_kg: None = None
    throughput_kg_s: None = None
    limitations: tuple[str, ...]
