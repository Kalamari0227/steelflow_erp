import json
import subprocess
from hashlib import sha256
from pathlib import Path

import pytest

from test_miniature_handling import ROOT, blender, evidence, run_probe


SOURCE = ROOT / 'assets/source/steelmaking/miniature'


def probe(body: str, label: str) -> None:
    run_probe('import sys,json,struct\nfrom pathlib import Path\nimport bpy\n'
        f'sys.path.insert(0, {str(SOURCE)!r})\n'
        'from cast_slab_approach import build_station\n'
        'from evaluate_cast_slab_approach import *\n'
        + body, evidence() / (label + '.py'), label)


@pytest.fixture(scope='module')
def candidate() -> Path:
    output = evidence() / 'asset-pipeline'
    result = subprocess.run([str(blender()), '--background', '--factory-startup', '--python-exit-code', '9',
        '--python', str(SOURCE / 'cast_slab_approach.py')], capture_output=True, text=True, timeout=120)
    (evidence() / 'cast-builder.log').write_text(result.stdout + result.stderr)
    assert result.returncode == 0, result.stdout + result.stderr
    return output


def test_cast_gate_checks_generated_native_and_matching_clip(candidate: Path) -> None:
    output = candidate
    target = evidence() / 'cast-native-gate'
    result = subprocess.run([str(blender()), '--background', '--factory-startup', '--python-exit-code', '9',
        '--python', str(SOURCE / 'evaluate_cast_slab_approach.py'), '--', str(ROOT),
        str(output / 'CAST_APPROACH_RETURN.blend'), str(target), '--glb',
        str(output / 'CAST_APPROACH_RETURN.glb')], capture_output=True, text=True, timeout=180)
    (evidence() / 'cast-native-gate.log').write_text(result.stdout + result.stderr)
    assert result.returncode == 0, result.stdout + result.stderr
    report = json.loads((target / 'cast-approach.json').read_bytes())
    assert report == {'schema': 'steelflow.cast-approach.v1',
        'assetSha256': sha256((output / 'CAST_APPROACH_RETURN.glb').read_bytes()).hexdigest(),
        'station': 'CAST-SLAB', 'worldFromR4M': [530, 0, 10], 'status': 'verified-local',
        'clip': 'CAST_APPROACH_RETURN', 'travelM': 12, 'obstruction': None,
        'scope': report['scope']}
    native = json.loads((target / 'native-diagnostics.json').read_bytes())
    assert native['markers']['empty_return_start'] < native['markers']['empty_return_arrival']
    assert len(native['glb']['native_frames_matched']) == 20


@pytest.mark.parametrize('direction', (1, -1), ids=('approach', 'return'))
def test_cast_gate_rejects_80um_mid_leg_obstruction_with_clear_endpoints(direction: int) -> None:
    probe(f'''station = build_station()
from geometry import Model, pos
from ladle_observation import observed, at
seat = station.objects['car_seat']
car = station.objects['car_root']
car.animation_data_clear()
for frame,x in ((1,{-20 if direction == 1 else -8}),(25,{-8 if direction == 1 else -20})):
    car.location.x=x
    car.keyframe_insert(data_path='location',frame=frame)
for curve in curves(car):
    for point in curve.keyframe_points: point.interpolation='LINEAR'
mesh = bpy.data.meshes.new('qa_panel_mesh')
mesh.from_pydata([(x,y,z) for x in (-14.00004,-13.99996) for y in (-.5,.5) for z in (1.9,2.9)],[],
    [(0,1,3,2),(4,6,7,5),(0,4,5,1),(2,3,7,6),(0,2,6,4),(1,5,7,3)])
panel=bpy.data.objects.new('qa_mid_panel',mesh);bpy.context.collection.objects.link(panel)
snapshots=[]
for frame in (1,25):
    at(frame)
    assert not observed('car_seat').tree.overlap(observed('qa_mid_panel').tree)
    snapshots.append({{n:native_solid(n) for n in ('car_seat','qa_mid_panel')}})
segment=Segment(1,25,*snapshots)
try:
    swept_pair(('car_seat','qa_mid_panel'),segment)
except SourceGeometryError as error:
    assert error.code in ('cast_collision','cast_clearance_unproved'),(error.code,error.reference)
    assert 'qa_mid_panel' in error.reference
else:
    raise AssertionError('Actual 80um obstruction admitted between clear endpoints')
''', 'cast-mid-panel-' + str(direction))


@pytest.mark.parametrize('case', ('rail_gap', 'loaded_return', 'open_gate', 'nonlinear', 'missing_support'))
def test_cast_gate_rejects_narrow_actual_source_damage(case: str) -> None:
    mutations = {
        'rail_gap': "station.objects['rail_head_2.4'].location.z -= .001",
        'loaded_return': "o=station.objects['vessel_root'];o.location.x=-20;o.keyframe_insert(data_path='location',frame=745)",
        'open_gate': "o=station.objects['outlet_gate'];o.location.x=.8;o.keyframe_insert(data_path='location',frame=337)",
        'nonlinear': "curves(station.objects['car_root'])[0].keyframe_points[1].interpolation='BEZIER'",
        'missing_support': "bpy.data.objects.remove(station.objects['stand_right_bearing'],do_unlink=True)",
    }
    codes = {'rail_gap': ('cast_rail_support',), 'loaded_return': ('cast_kinematics',),
        'open_gate': ('cast_identity', 'cast_gate_open'), 'nonlinear': ('cast_affine',),
        'missing_support': ('cast_roster',)}
    probe(f'''station = build_station()
bpy.ops.wm.save_as_mainfile(filepath=str(Path(__file__).parent.parent/'runtime'/'{case}.blend'))
{mutations[case]}
try:
    inspect_native(Path({str(ROOT)!r}))
except SourceGeometryError as error:
    assert error.code in {codes[case]!r},(error.code,error.reference)
else:
    raise AssertionError('Actual damaged source admitted: {case}')
''', 'cast-damage-' + case)


def test_cast_gate_rejects_original_underframe_ladder_containment() -> None:
    probe('''station = build_station()
o=station.objects['car_root'];o.animation_data_clear();o.location.x=0
names=('main_underframe','receiver:CAST-SLAB:casting_service_ladder_rung_4')
at(1);pose={n:native_solid(n) for n in names}
try:
    swept_pair(names,Segment(1,1,pose,pose))
except SourceGeometryError as error:
    assert error.code in ('cast_collision','cast_clearance_unproved'),(error.code,error.reference)
else:
    raise AssertionError('Original ladder contained inside underframe was admitted')
''', 'cast-old-ladder')


def test_cast_gate_rejects_wrong_output_clip_name(candidate: Path) -> None:
    probe(f'''path=Path({str(candidate / 'CAST_APPROACH_RETURN.glb')!r})
raw=path.read_bytes()
bad=raw.replace(b'CAST_APPROACH_RETURN',b'CAST_APPROACH_RETURX')
assert bad != raw
try:
    glb_channels(bad)
except SourceGeometryError as error:
    assert error.code=='cast_glb_clip',(error.code,error.reference)
else:
    raise AssertionError('Wrong output clip admitted')
''', 'cast-wrong-clip')


def test_cast_gate_rejects_mid_leg_rail_gap_despite_supported_endpoint_wheels() -> None:
    probe('''station=build_station()
rail=station.objects['rail_head_2.4']
vertices=[tuple(v.co) for v in rail.data.vertices]
faces=[tuple(p.vertices) for p in rail.data.polygons]
split=[];polygons=[]
for left,right in ((-32,-14.00004),(-13.99996,4)):
    base=len(split)
    split.extend((left if v[0]<0 else right,v[1],v[2]) for v in vertices)
    polygons.extend(tuple(i+base for i in face) for face in faces)
mesh=bpy.data.meshes.new('qa_split_rail');mesh.from_pydata(split,[],polygons);rail.data=mesh
wheel=next(n for n in station.objects if n.startswith('rear_bogie_wheel') and n.endswith('_2.4000000000000004'))
snapshots=[]
for frame in (25,121):
    at(frame)
    pose={n:native_solid(n) for n in (wheel,rail.name)}
    support=pose[rail.name]
    base=0 if frame==25 else len(vertices)
    points=support.vertices[base:base+len(vertices)]
    triangles=tuple(tuple(i-base for i in t) for t in support.triangles if all(base<=i<base+len(vertices) for i in t))
    component=NativeSolid(points,triangles,NativeBounds(tuple(min(p[i] for p in points) for i in range(3)),
        tuple(max(p[i] for p in points) for i in range(3))))
    endpoint={wheel:pose[wheel],rail.name:component}
    wheel_interface((wheel,rail.name),Segment(frame,frame,endpoint,endpoint))
    snapshots.append(pose)
try:
    wheel_interface((wheel,rail.name),Segment(25,121,*snapshots))
except SourceGeometryError as error:
    assert error.code=='cast_rail_support' and 'continuous rail top' in error.reference,(error.code,error.reference)
else:
    raise AssertionError('Unseen interior rail gap admitted between supported endpoints')
''', 'cast-interior-rail-gap')


def test_cast_gate_rejects_real_changed_bed_intrusion_into_other_fixed_solid() -> None:
    probe(f'''station=build_station()
bpy.ops.wm.save_as_mainfile(filepath=str(Path(__file__).parent.parent/'runtime'/'static-intrusion.blend'))
_,baseline=original_identity(Path({str(ROOT)!r}))
bed=station.objects['cast_approach_rail_bed']
vertex=next(v for v in bed.data.vertices if v.co.x==4 and v.co.y==5 and v.co.z<0)
vertex.co.x+=.1;vertex.co.y-=.2;vertex.co.z+=.1
bpy.context.view_layer.update()
pose={{o.name:native_solid(o.name) for o in bpy.context.scene.objects if o.type=='MESH'}}
point=pose[bed.name].vertices[vertex.index];floor=pose['ground_support'].extent
assert all(floor.lower[i]<point[i]<floor.upper[i] for i in range(3))
try:
    changed_static(pose,baseline)
except SourceGeometryError as error:
    assert error.code=='cast_static_shape' and bed.name in error.reference,(error.code,error.reference)
else:
    raise AssertionError('Changed bed protrusion into fixed ground was admitted')
''', 'cast-static-intrusion')


def test_cast_oriented_correspondence_accepts_cyclic_export_error_and_rejects_winding_flip() -> None:
    probe('''native=(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.)),)
exported=(((1.,0.,.000002),(0.,1.,.000002),(0.,0.,.000002)),)
assert abs(oriented_correspondence(native,exported,'triangle')-.000002)<1e-12
try:
    oriented_correspondence(native,((native[0][0],native[0][2],native[0][1]),),'flipped')
except SourceGeometryError as error:
    assert error.code=='cast_glb_identity' and 'flipped' in error.reference
else:
    raise AssertionError('Reversed actual triangle winding was admitted')
''', 'cast-oriented-correspondence')


def test_cast_public_gate_rejects_retained_same_family_intruder_with_matching_glb() -> None:
    retained = ROOT / '.artifacts/runs/4d45aea2-538a-4c25-99ce-6d02df8bd221/evidence'
    output = evidence() / 'cast-retained-intruder'
    result = subprocess.run([str(blender()), '--background', '--factory-startup', '--python-exit-code', '9',
        '--python', str(SOURCE / 'evaluate_cast_slab_approach.py'), '--', str(ROOT),
        str(retained / 'car_intruder.blend'), str(output), '--glb', str(retained / 'car_intruder.glb')],
        capture_output=True, text=True, timeout=60)
    (evidence() / 'cast-retained-intruder.log').write_text(result.stdout + result.stderr)
    diagnostic = json.loads((output / 'native-diagnostics.json').read_bytes())
    assert result.returncode == 9 and diagnostic['code'] == 'cast_roster'
    assert 'qa_actual_car_intruder' in diagnostic['reference']
    assert not (output / 'cast-approach.json').exists()


@pytest.mark.parametrize('case', ('internal_tetrahedron', 'reparent', 'delete_empty', 'type_change'))
def test_cast_gate_closes_inherited_moving_geometry_and_empty_node_roster(case: str) -> None:
    mutations = {
        'internal_tetrahedron': "o=station.objects['trolley_crossbeam'];points=[tuple(v.co) for v in o.data.vertices];faces=[tuple(p.vertices) for p in o.data.polygons];n=len(points);points.extend(((-.02,-.02,-.02),(.02,-.02,-.02),(0,.02,-.02),(0,0,.02)));faces.extend(tuple(n+i for i in t) for t in ((0,2,1),(0,1,3),(1,2,3),(2,0,3)));m=bpy.data.meshes.new('qa_internal_tetrahedron');m.from_pydata(points,[],faces);[m.materials.append(s.material) for s in o.material_slots];o.data=m",
        'reparent': "station.objects['hook_left'].parent=station.objects['traverse']",
        'delete_empty': "bpy.data.objects.remove(station.objects['hook_left'],do_unlink=True)",
        'type_change': "o=station.objects['hook_left'];o.name='qa_replaced_empty';replacement=bpy.data.objects.new('hook_left',bpy.data.meshes.new('qa_foreign_type'));bpy.context.collection.objects.link(replacement);replacement.parent=o.parent;[setattr(c,'parent',replacement) for c in list(o.children)];bpy.data.objects.remove(o,do_unlink=True)",
    }
    expected = 'cast_identity' if case in ('internal_tetrahedron', 'type_change') else 'cast_roster'
    probe(f'''station=build_station()
bpy.ops.wm.save_as_mainfile(filepath=str(Path(__file__).parent.parent/'runtime'/'roster-{case}.blend'))
{mutations[case]}
try:
    original_identity(Path({str(ROOT)!r}))
except SourceGeometryError as error:
    assert error.code=={expected!r},(error.code,error.reference)
    if {case!r}=='internal_tetrahedron': assert 'trolley_crossbeam:original mesh bytes' in error.reference
else:
    raise AssertionError('Original moving/empty roster mutation admitted: {case}')
''', 'cast-roster-' + case)
