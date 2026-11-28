import json
import os
import subprocess
from functools import lru_cache
from hashlib import sha256
from pathlib import Path
from tempfile import mkdtemp
from typing import Final

import pytest

ROOT: Final = Path(__file__).resolve().parents[3]
SOURCE: Final = ROOT / 'assets/source/transport/miniature'


@lru_cache(maxsize=1)
def blender() -> Path:
    pin = json.loads((ROOT / 'assets/toolchain.json').read_bytes())
    assert pin['schema_version'] == 1
    executable = Path(pin['executable_path'])
    assert sha256(executable.read_bytes()).hexdigest() == pin['executable_sha256']
    result = subprocess.run([str(executable), '--version'], capture_output=True, text=True, check=True)
    assert result.stdout.splitlines()[0] == 'Blender ' + pin['version'] + ' LTS'
    return executable


def evidence() -> Path:
    return Path(os.environ['TMPDIR']).parent / 'evidence'


def run_probe(script: str, probe: Path, label: str) -> None:
    probe.write_text(script)
    (evidence() / (label + '-input.py')).write_text(script)
    result = subprocess.run([str(blender()), '--background', '--factory-startup', '--python-exit-code', '9',
        '--python', str(probe)], capture_output=True, text=True, timeout=120)
    (evidence() / (label + '.log')).write_text(result.stdout + result.stderr)
    (evidence() / (label + '-invocation.json')).write_text(json.dumps(
        {'command':result.args,'actual_exit':result.returncode,'probe_sha256':sha256(script.encode()).hexdigest()}))
    assert result.returncode == 0, result.stdout + result.stderr


def test_ladle_transfer_source_all_receivers_and_closed_travel() -> None:
    output = evidence() / 'ladle-transfer-source'
    result = subprocess.run([str(blender()), '--background', '--factory-startup', '--python-exit-code', '9',
        '--python', str(SOURCE / 'evaluate_ladle.py'), '--', str(ROOT), str(output)],
        capture_output=True, text=True, timeout=180)
    (evidence() / 'ladle-positive.log').write_text(result.stdout + result.stderr)
    (evidence() / 'ladle-positive-invocation.json').write_text(json.dumps(
        {'command': result.args, 'actual_exit': result.returncode}))
    crash = Path(os.environ['TMPDIR']) / 'blender.crash.txt'
    if crash.is_file():
        (evidence() / 'blender-crash.txt').write_bytes(crash.read_bytes())
    assert result.returncode == 0, result.stdout + result.stderr
    report = json.loads((output / 'source-geometry.json').read_bytes())
    assert report['scope'] == 'source_geometry_only'
    assert set(report['receivers']) == {'CAST-SLAB', 'CAST-BLOOM', 'CAST-BILLET'}
    for receiver, witness in report['receivers'].items():
        assert witness['max_contact_gap_m'] <= .01
        assert witness['minimum_supported_sides'] == 2
        assert witness['rigid_vessel_identity_preserved'] is True
        assert witness['closed_outlet_blocked'] is True
        assert witness['open_outlet_clear'] is True
        assert len(witness['grounded_frame_welds']) == 6
        assert witness['flow_passages']
        for passage in witness['flow_passages']:
            assert passage['bore_area_m2'] > .1
            assert passage['nozzle_tip_y'] > passage['lip_y']
            assert passage['evaluated_scene_meshes'] > 100
            assert passage['bvh_ray_queries'] == 5 * passage['evaluated_scene_meshes']
            assert passage['clipped_surface_intersections'] == passage['bvh_ray_intersections'] == 0
            assert passage['boundary_candidate_triangles'] > 0
            assert passage['boundary_overlap_area_m2'] == 0
        assert witness['continuous_sweep_certificate']['intersections'] == 0
        assert witness['receiver_outlet_clearance_m'] > 0
        assert witness['car_seat_penetration_m'] <= .0001
        dry = witness['dry_return']
        assert dry['empty_yoke_return_and_reverse'] is True
        assert dry['vessel_stays_on_stand'] is True
        assert dry['minimum_stand_supports'] == 2
        assert dry['pause_observed'] is True
        assert (output / (receiver + '.blend')).stat().st_size > 0


MUTATIONS: Final = (
    ('hook', "bpy.data.objects.remove(bpy.data.objects['hook_left_bearing'], do_unlink=True)", 'hook_support'),
    ('bearing', "bpy.data.objects.remove(bpy.data.objects['stand_left_bearing'], do_unlink=True)", 'stand_support'),
    ('lug', "o=bpy.data.objects['trunnion_left']; m=o.matrix_world.copy(); o.parent=None; o.matrix_world=m", 'ladle_rigidity'),
    ('gate', "o=bpy.data.objects['outlet_gate']; o.location.x=.8; o.keyframe_insert(data_path='location', frame=31)", 'gate_travel_open'),
    ('obstruction', "a.model.box('probe_obstruction', (.3,.6,.3), (4.225,9.5,0), finish='dark', bevel=0)", 'ladle_swept_collision'),
    ('aperture', "o=bpy.data.objects['outlet_lower']; o.location.x += 1.5", 'receiver_aperture'),
    ('form', "bpy.data.objects['contained_load']['material_form']='HOT_METAL'", 'ladle_form'),
    ('solid_form', "p=a.model.box('solid_probe', (1.2,.3,2.5), parent='vessel_root', finish='steel'); o=bpy.data.objects['contained_load']; o.data=p.data; o['material_form']='SLAB'; bpy.data.objects.remove(p,do_unlink=True)", 'ladle_form'),
    ('nonlinear_extrema', "for name in ('vessel_root','traverse'):\n o=bpy.data.objects[name]; action=o.animation_data.action\n for slot in action.slots:\n  for layer in action.layers:\n   for strip in layer.strips:\n    for curve in strip.channelbag(slot).fcurves:\n     if curve.data_path=='location' and curve.array_index==0:\n      start=next(p for p in curve.keyframe_points if p.co.x==21); end=next(p for p in curve.keyframe_points if p.co.x==41)\n      start.interpolation='BEZIER'; start.handle_right_type='FREE'; end.handle_left_type='FREE'\n      start.handle_right=(21+20/3,30); end.handle_left=(41-20/3,end.co.y-30)", 'motion_nonlinear'),
    ('seat_penetration', "for vertex in bpy.data.objects['car_seat'].data.vertices: vertex.co.z += .2", 'car_seat_contact'),
    ('empty_rig', "o=bpy.data.objects['traverse']; action=o.animation_data.action\nfor slot in action.slots:\n for layer in action.layers:\n  for strip in layer.strips:\n   for curve in strip.channelbag(slot).fcurves:\n    if curve.data_path=='location' and curve.array_index==0:\n     for point in curve.keyframe_points:\n      if point.co.x in (111,121): point.co.y=a.dimensions.target_x", 'dry_return'),
    ('carriage', "bpy.data.objects.remove(bpy.data.objects['hook_left_carriage'],do_unlink=True)", 'ground_load_path'),
    ('carriage_link', "bpy.data.objects.remove(bpy.data.objects['hook_left_side_link'],do_unlink=True)", 'ground_load_path'),
    ('trunnion_attachment', "bpy.data.objects['trunnion_left_barrel'].location.z += 2", 'trunnion_attachment'),
    ('load_support', "bpy.data.objects['contained_load'].location.z += .05", 'load_support'),
    ('receiver_cover', "a.model.box('QA_receiver_cover',(.90,.02,.90),(8.45,6.75,0),finish='steel',bevel=0)", 'receiver_flow_obstruction'),
    ('ground_columns', "columns=[o for o in bpy.data.objects if o.name.startswith('frame_column_')]; assert len(columns)==4\nfor o in columns: bpy.data.objects.remove(o,do_unlink=True)", 'ground_load_path'),
    ('partial_bore', "a.model.box('QA_offcenter_cover',(.03,.02,.03),(8.59,6.75,.07),finish='steel',bevel=0)", 'receiver_flow_obstruction'),
    ('shifted_column', "bpy.data.objects['frame_column_-3_3.7'].location.x += 1", 'ground_load_path'),
    ('flush_mouth', "from ladle_clearance import receiver_aperture\np=receiver_aperture(a)\na.model.box('flush_mouth',(.9,.02,.9),(p.center_x,p.lip_y-.01,p.center_z),finish='steel',bevel=0)", 'receiver_flow_obstruction'),
)


@pytest.mark.parametrize('name,mutation,expected', MUTATIONS, ids=[row[0] for row in MUTATIONS])
def test_ladle_transfer_source_rejects_damaged_geometry(name: str, mutation: str, expected: str) -> None:
    directory = mkdtemp(prefix='ladle-source-', dir=os.environ['TMPDIR'])
    output = Path(directory)
    script = (
        'import sys,json; from pathlib import Path; import bpy; sys.dont_write_bytecode=True\n'
        f'sys.path.insert(0,{str(SOURCE)!r})\n'
        'from ladle_transfer import build\n'
        'from evaluate_ladle import evaluate, SourceGeometryError\n'
        f'a=build(Path({str(ROOT)!r}),"CAST-SLAB")\n'
        + mutation + '\n'
        'bpy.context.view_layer.update()\n'
        'try: evaluate(a)\n'
        'except SourceGeometryError as error:\n'
        f' Path({str(output / "rejection.json")!r}).write_text(json.dumps({{"code":error.code,"reference":error.reference}}))\n'
        'else: raise AssertionError("Damaged real geometry was admitted")\n'
    )
    run_probe(script, output / 'probe.py', 'ladle-negative-' + name)
    rejected = json.loads((output / 'rejection.json').read_bytes())
    (evidence() / ('ladle-negative-' + name + '.json')).write_text(json.dumps(rejected))
    assert rejected['code'] == expected
    assert rejected['reference']


MOUTH_CASES: Final = (
    ('offray', True), ('reversed', True), ('merged', True), ('tiny_area', True),
    ('edge_overlap', True), ('edge_only', False), ('point_only', False), ('outside', False),
    ('above_lip_ulp', True), ('vertical', True),
)


@pytest.mark.parametrize('name,blocked', MOUTH_CASES, ids=[row[0] for row in MOUTH_CASES])
def test_ladle_transfer_source_receiver_mouth_positive_area(name: str, blocked: bool) -> None:
    directory = mkdtemp(prefix='mouth-source-', dir=os.environ['TMPDIR'])
    output = evidence() / ('mouth-' + name + '.json')
    script = f'''import sys,json,struct,math
from pathlib import Path
from fractions import Fraction
import bpy
sys.dont_write_bytecode=True;sys.path.insert(0,{str(SOURCE)!r})
from ladle_transfer import build
from ladle_clearance import receiver_aperture
from ladle_observation import observed,at,SourceGeometryError
from evaluate_ladle import evaluate
a=build(Path({str(ROOT)!r}),'CAST-SLAB');ap=receiver_aperture(a);at(71)
lower=observed('outlet_lower');cx,cz=ap.center_x,ap.center_z;h=ap.lip_y
bottom=[v for v in lower.vertices if v[1]==lower.bounds.lower[1]]
inner=[v for v in bottom if math.hypot(v[0]-cx,v[2]-cz)<.3]
inner.sort(key=lambda v:math.atan2(v[2]-cz,v[0]-cx))
right=min(range(len(inner)),key=lambda i:abs(math.atan2(inner[i][2]-cz,inner[i][0]-cx)-math.pi/4));A=inner[right];B=inner[(right+1)%len(inner)]
A=(A[0],h,A[2]);B=(B[0],h,B[2]);C=(B[0]+.02,h,B[2]+.01)
def ulp(x,d):return struct.unpack('f',struct.pack('I',struct.unpack('I',struct.pack('f',x))[0]+d))[0]
points=[(cx+.13,h,cz+.045),(cx+.16,h,cz+.045),(cx+.13,h,cz+.075)]
name={name!r}
if name=='edge_overlap':points=[(ulp(A[0],-1),h,A[2]),B,C]
if name=='edge_only':points=[A,B,C]
if name=='point_only':points=[A,(A[0]+.02,h,A[2]),(A[0]+.02,h,A[2]+.02)]
if name=='outside':points=[(v[0]+.01,v[1],v[2])for v in (A,(A[0]+.02,h,A[2]),(A[0]+.02,h,A[2]+.02))]
if name=='tiny_area':
 x,z=struct.unpack('f',struct.pack('f',cx+.14))[0],struct.unpack('f',struct.pack('f',cz+.07))[0]
 points=[(x,h,z),(ulp(x,1),h,z),(x,h,ulp(z,1))]
if name=='above_lip_ulp':points=[(v[0],ulp(h,1),v[2])for v in points]
if name=='vertical':points=[(cx+.14,ulp(h,1),cz+.05),(cx+.14,h+.02,cz+.05),(cx+.14,h+.02,cz+.08)]
o=a.model.node('mouth_probe',mesh=a.model.mesh('mouth_probe',points,[(2,1,0)if name=='reversed'else(0,1,2)]),finish='steel')
bpy.context.view_layer.update();geo=observed(o.name)
Path({str(output)!r}).write_text(json.dumps({{'scenario':name,'actual_vertices':geo.vertices,'expected_edge':[A,B],'fixture_validation':'pending'}},indent=2))
assert len(geo.triangles)==1
if name not in ('above_lip_ulp','vertical'):assert all(v[1]==h for v in geo.vertices)
if name=='above_lip_ulp':assert 0<geo.bounds.lower[1]-h<.000001
if name=='edge_only':assert set(A for A in (A,B))<=set(geo.vertices)
if name=='point_only':assert A in geo.vertices
raw={{'scenario':name,'expected_blocked':{blocked!r},'actual_vertices':geo.vertices,'bounds':{{'lower':geo.bounds.lower,'upper':geo.bounds.upper}},'lip_y':h,'source_edge':[A,B]}}
if name=='merged':
 bpy.ops.object.select_all(action='DESELECT');o.select_set(True);receiver=bpy.data.objects[a.tundish_name];receiver.select_set(True);bpy.context.view_layer.objects.active=receiver;bpy.ops.object.join()
try:w=evaluate(a)
except SourceGeometryError as error:raw.update(actual='REJECT',code=error.code,reference=error.reference)
else:raw.update(actual='ACCEPT',open_outlet_clear=w.open_outlet_clear,passages=[{{'lip_y':p.lip_y,'area':p.bore_area_m2,'boundary_candidates':p.boundary_candidate_triangles,'boundary_overlap':p.boundary_overlap_area_m2,'probe_exact_areas':[v[2]for v in p.boundary_triangle_areas_m2 if v[0]=='mouth_probe']}}for p in w.flow_passages])
Path({str(output)!r}).write_text(json.dumps(raw,indent=2))
'''
    run_probe(script, Path(directory) / 'mouth.py', 'mouth-' + name)
    record = json.loads(output.read_bytes())
    assert record['actual'] == ('REJECT' if blocked else 'ACCEPT'), record
    if blocked:
        assert record['code'] == 'receiver_flow_obstruction', record
        assert 'mesh=' in record['reference'] and 'lip=' in record['reference'], record
    else:
        assert record['open_outlet_clear'] is True
        if name in ('edge_only', 'point_only'):
            assert all(p['probe_exact_areas'] == ['0'] for p in record['passages'])


SOLID_CASES: Final = ('box','reversed_box','merged_box','offset_merged','tube_air','tube_wall','sheet',
    'ray_vertex','ray_edge','moving_box','nonmanifold','nested_shells','seam_box','two_objects','self_intersection')


@pytest.mark.parametrize('name', SOLID_CASES)
def test_ladle_transfer_source_closed_components(name: str) -> None:
    directory = mkdtemp(prefix='solid-source-', dir=os.environ['TMPDIR'])
    output = evidence() / ('solid-' + name + '.json')
    script = f'''import sys,json
from pathlib import Path
from fractions import Fraction as F
from dataclasses import asdict
import bpy
sys.dont_write_bytecode=True;sys.path.insert(0,{str(SOURCE)!r})
from ladle_transfer import build,vertical_ring,Ring
from ladle_clearance import receiver_aperture,flow_passage,ring_at
from ladle_solid import solid_components,Face,crossings
from ladle_observation import observed,at,SourceGeometryError
a=build(Path({str(ROOT)!r}),'CAST-SLAB');ap=receiver_aperture(a);at(71);lower=observed('outlet_lower');B=ring_at(lower,lower.bounds.lower[1])
cx,cz=(float(sum(v[i]for v in B)/len(B))for i in (0,2));h,tip=ap.lip_y,lower.bounds.lower[1];name={name!r}
o=a.model.box('solid_probe',(1,2 if name=='ray_edge'else 1,1),(cx,(h+tip)/2,cz),finish='steel',bevel=0)
if name=='two_objects':a.model.box('independent_second_shell',(2,2,2),(cx,(h+tip)/2,cz),bevel=0)
if name=='self_intersection':o.data.vertices[6].co.x-=2.5;o.data.update()
if name in ('tube_air','tube_wall'):
 bpy.data.objects.remove(o,do_unlink=True);a.model.node('tube_frame',(cx,0,cz));vertical_ring(a.model,Ring('solid_probe',.45,.7,h-.1,tip+.1,'tube_frame'));o=bpy.data.objects['solid_probe']
if name=='sheet':
 bpy.data.objects.remove(o,do_unlink=True);o=a.model.node('solid_probe',mesh=a.model.mesh('sheet',[(cx+.14,h+.02,cz-.03),(cx+.14,tip-.02,cz-.03),(cx+.14,tip-.02,cz+.03)],[(0,1,2)]),finish='steel')
if name in ('reversed_box','nonmanifold','seam_box'):
 vertices=[tuple(v.co)for v in o.data.vertices];faces=[tuple(p.vertices)for p in o.data.polygons]
 if name=='reversed_box':faces=[tuple(reversed(f))for f in faces]
 if name=='nonmanifold':faces.append(faces[0])
 if name=='seam_box':vertices=[vertices[i]for f in faces for i in f];faces=[tuple(range(i,i+4))for i in range(0,len(vertices),4)]
 o.data.clear_geometry();o.data.from_pydata(vertices,[],faces);o.data.update()
if name in ('merged_box','offset_merged','nested_shells'):
 if name=='offset_merged':o.location.x+=3
 other=a.model.box('second_shell',(2,2,2),(cx,(h+tip)/2,cz),bevel=0)if name=='nested_shells'else a.model.node('open_face',mesh=a.model.mesh('open_face',[(8.669490814208984,6.7739973068237305,.015463834628462791),(8.669490814208984,6.7799973487854,.015463834628462791),(8.669490814208984,6.7769975662231445,.015823835507035255)],[(0,1,2)]),finish='steel')
 bpy.ops.object.select_all(action='DESELECT');o.select_set(True);other.select_set(True);bpy.context.view_layer.objects.active=o;bpy.ops.object.join()
bpy.context.view_layer.update();g=observed(o.name);point=tuple((F(g.bounds.lower[i])+F(g.bounds.upper[i]))/2 for i in range(3));raw={{'scenario':name,'vertices':g.vertices,'triangles':g.triangles,'bounds':asdict(g.bounds),'frame':71,'lip':h,'tip':tip}}
if name not in ('tube_air','tube_wall','sheet','offset_merged'):
 assert all(g.bounds.lower[1]<v<g.bounds.upper[1]for v in (h,tip)) and all(g.bounds.lower[i]<float(v[i])<g.bounds.upper[i]for v in B for i in (0,2))
if name=='tube_wall':point=(F(cx)+F(.575),(F(h)+F(tip))/2,F(cz));raw['actual_radial_extrema']=[min(((v[0]-cx)**2+(v[2]-cz)**2)**.5 for v in g.vertices),max(((v[0]-cx)**2+(v[2]-cz)**2)**.5 for v in g.vertices)];assert raw['actual_radial_extrema'][0]<.575<raw['actual_radial_extrema'][1]
if name in ('ray_vertex','ray_edge'):
 faces=tuple(Face(i,t,tuple(tuple(F(x)for x in g.vertices[j])for j in t))for i,t in enumerate(g.triangles));count,direction,attempts=crossings(point,faces,'ray fixture');assert count%2==1 and attempts>1;raw['exact_ray']={{'witness':list(map(str,point)),'crossings':count,'direction':direction,'attempts':attempts}}
def classify():
 try:
  records=solid_components(observed(o.name),point,'receiver=CAST-SLAB;frame='+str(bpy.context.scene.frame_current_final)+';mesh='+o.name+';lip='+str(h))if name in ('tube_wall','ray_vertex','ray_edge','self_intersection')else flow_passage(ap).solid_component_observations
 except SourceGeometryError as exc:return {{'actual':'REJECT','code':exc.code,'reference':exc.reference}}
 return {{'actual':'ACCEPT','components':[asdict(c)for c in records]}}
if name=='moving_box':
 o.keyframe_insert(data_path='location',frame=71);o.location.x+=3;o.keyframe_insert(data_path='location',frame=72);at(71);raw['before']=classify();raw['before_bounds']=asdict(observed(o.name).bounds);assert raw['before']['actual']=='REJECT';at(72);raw['after_bounds']=asdict(observed(o.name).bounds)
raw.update(classify());Path({str(output)!r}).write_text(json.dumps(raw,indent=2))
'''
    run_probe(script, Path(directory) / 'solid.py', 'solid-' + name)
    record = json.loads(output.read_bytes())
    allowed = name in ('offset_merged','tube_air','moving_box')
    assert record['actual'] == ('ACCEPT' if allowed else 'REJECT'), record
    if not allowed:
        assert record['code'] == 'receiver_flow_obstruction', record
        reason = 'ambiguous solid topology' if name in ('nonmanifold','nested_shells','self_intersection') else 'triangle=' if name == 'sheet' else 'inside proven closed solid'
        assert reason in record['reference'], record
