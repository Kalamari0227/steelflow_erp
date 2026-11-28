from hashlib import sha256
from math import cos, pi, sin
from pathlib import Path
from struct import pack, unpack
from typing import Final

from app.operations.world_types import Point, require
from .charge_bypass_models import HistoricalSource, Source
from .miniature_caster_geometry import array, json_object, object_value, point
from .miniature_roller_links import bounds
from .ore_loader_models import MaterialMesh, SourceBox, Stockpile
from .ore_loader_material import prepare_material

PINS: Final = {
    'shared/factory-layout.json': '6f399dba3052095d78ac6a9c458f0c8cb5790b413a868892a99ccbe8a5d3dc01',
    'shared/factory-campus.json': 'd7cabebb025b461ce84e3e4229b877e17191ffb1239f8862597bc842b5ec6035',
    'src/operations/scene/FactoryGround.tsx': 'e206e9e138cd44861c44ea4be01f4cb6cea7559c680b1891544740e07797b1df',
    'src/operations/scene/SceneParts.tsx': '7c4227ac6e79b5fd51552d5d4572952ec01c1bf8f832154287976cfe9748d592',
    'src/operations/scene/layout.ts': '21c7ac991338e1fb5c51ae114d4f211619564d8dd5fe18ee9ed3b7df92e3414a',
    'src/operations/scene/IndustrialHalls.tsx': '76b6b3dcf2f23f741b5f61dda760bdba4f237b6a8aaa26cbd5a83d27c0296be7',
    'src/operations/scene/SiteInfrastructure.tsx': '9f0f1b83816f6a9bfa536938de034afc8e86c2e1c3f9cfd3e73b9d03f190b998',
    'backend/app/data/operations_routes.json': '249afb25771f6b4659e7e7cb681f947cce1a095241af9bfe82800f4acd1f1d25',
}
THREE_PATH: Final = 'node_modules/three/src/geometries/CylinderGeometry.js'
THREE_SHA: Final = '8567a543874775608aa6ab4d3dd76b7ab522070bc33135f0822159c705912600'


def read_source(root: Path, relative: str) -> bytes:
    path = root / relative
    require(not any(p.is_symlink() for p in (path, *path.parents)), 'ore_source_symlink', relative)
    return path.read_bytes()


def verified_sources(root: Path) -> tuple[Source, ...]:
    result = []
    for relative, expected in PINS.items():
        require(sha256(read_source(root, relative)).hexdigest() == expected, 'ore_source_hash', relative)
        result.append(Source(path=relative, sha256=expected))
    return tuple(result)


def external_source(root: Path) -> HistoricalSource:
    path = root.parents[1] / THREE_PATH
    require(not any(p.is_symlink() for p in (path, *path.parents)) and path.is_file()
        and sha256(path.read_bytes()).hexdigest() == THREE_SHA, 'ore_external_primitive_source', str(path))
    require((root / THREE_PATH).resolve() == path, 'ore_primitive_resolution', THREE_PATH)
    return HistoricalSource(source_path=THREE_PATH, resolved_path=str(path), sha256=THREE_SHA)


def registered_stockpile(root: Path) -> Stockpile:
    layout = json_object(read_source(root, 'shared/factory-layout.json'))
    equipment = [object_value(v) for v in array(layout['equipment']) if object_value(v)['id'] == 'ORE-SOURCE']
    require(len(equipment) == 1, 'ore_original_owner', 'ORE-SOURCE')
    ore = equipment[0]
    stage = next(object_value(v) for v in array(layout['stages']) if object_value(v)['id'] == ore['stage_id'])
    require(ore['kind'] == 'stock' and ore['rotation'] == stage['rotation'] == 0.
        and point(ore['position']) == (-305., 0., -100.) and point(stage['position']) == (0., 0., 0.)
        and ore['capacity_kg'] == 25000, 'ore_original_pose', 'original source datum')
    work = object_value(object_value(ore['anchors'])['work'])
    require(point(work['position']) == (0., .94, 0.), 'ore_original_slot', 'work')
    original = (-305., .94, -100.)
    miniature = (82.5, 2., -390.)
    translation = (miniature[0] - original[0], 0., miniature[2] - original[2])
    campus = json_object(read_source(root, 'shared/factory-campus.json'))
    hall = next(object_value(v) for v in array(campus['halls']) if object_value(v)['id'] == 'facility-ore-source')
    require(hall['kind'] == 'yard' and point(hall['center']) == (-305., 0., -93.)
        and point(hall['size']) == (58., 1., 28.) and hall['rotation'] == 0., 'ore_original_yard', 'source shell')
    meshes, boxes = [], []
    f32 = lambda value: unpack('<f', pack('<f', value))[0]
    for index in range(5):
        center = (miniature[0] - 18. + index * 8., 2., miniature[2] - 12.)
        vertices: tuple[Point, ...] = ((center[0], 4., center[2]), *tuple(
            (center[0] + 8. * f32(.5 * sin(i * 2. * pi / 12.)), 0.,
                center[2] + 12. * f32(.5 * cos(i * 2. * pi / 12.))) for i in range(12)),
            (center[0], 0., center[2]))
        triangles = tuple((i + 1, (i + 1) % 12 + 1, 0) for i in range(12)) + tuple(
            ((i + 1) % 12 + 1, i + 1, 13) for i in range(12))
        meshes.append(MaterialMesh(id=f'ore-source:pile:{index}', material='ORE' if index < 3 else 'UNIDENTIFIED_GREY',
            color='#a97450' if index < 3 else '#525958', vertices_m=vertices, triangles=triangles, bounds_m=bounds(vertices)))
        boxes.append(SourceBox(id=f'ore-source:frame:{index}', position_m=(center[0], 4., miniature[2] - 20.), size_m=(7.8, .6, 1.5)))
    yard = point(hall['center'])
    width, _, depth = point(hall['size'])
    yard_x, yard_z = yard[0] + translation[0], yard[2] + translation[2]
    boxes.append(SourceBox(id='ore-source:apron', role='apron', position_m=(yard_x, -.04, yard_z), size_m=(width + 5., .06, depth + 9.)))
    for index in range(8):
        boxes.append(SourceBox(id=f'ore-source:lane-marker:{index}', role='lane_marker',
            position_m=(yard_x - width / 2 + 3. + index * 7., .06, yard_z + 2.), size_m=(.12, .05, depth - 4.)))
    prepared, preparation = prepare_material(meshes[2])
    return Stockpile(original_work_m=original, miniature_work_m=miniature, registration_translation_m=translation,
        replaced_proxy_ids=('fp:facility-ore-source', 'fp:ORE-SOURCE'), selected_pile_id='ore-source:pile:2',
        pickup_material_m=(80.5, 3.98, -402.), piles=tuple(meshes), fixed_boxes=tuple(boxes),
        prepared_meshes=prepared, preparation=preparation,
        active_material_mesh_ids=tuple(m.id for m in meshes if m.id != 'ore-source:pile:2') + tuple(m.id for m in prepared))
