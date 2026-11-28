import json
import subprocess
from hashlib import sha256
from pathlib import Path

import pytest

from test_miniature_handling import ROOT, blender, evidence, run_probe


def test_lf_station_same_vessel_supported_release_and_extraction() -> None:
    output = evidence() / 'lf-station-source'
    script = ROOT / 'assets/source/steelmaking/miniature/evaluate_lf_station.py'
    result = subprocess.run([str(blender()), '--background', '--factory-startup', '--python-exit-code', '9',
        '--python', str(script), '--', str(ROOT), str(output)], capture_output=True, text=True, timeout=180)
    (evidence() / 'lf-station-positive.log').write_text(result.stdout + result.stderr)
    (evidence() / 'lf-station-positive-invocation.json').write_text(json.dumps(
        {'command': result.args, 'actual_exit': result.returncode}))
    assert result.returncode == 0, result.stdout + result.stderr
    report = json.loads((output / 'source-geometry.json').read_bytes())
    assert report['source_id'] == 'lf-a-ladle-car-source-v2'
    assert report['scope'] == 'source_geometry_only'
    assert len(report['work_tip_contacts']) == 3
    for contact in report['work_tip_contacts']:
        assert abs(contact['gap_m'] - .08) < .0001
        assert contact['first_hit'] == 'contained_load'
    assert report['continuous_extraction']['intersections'] == 0
    assert report['continuous_extraction']['distance_m'] == 12
    assert report['continuous_extraction']['phase_intervals'] == 3
    assert report['load_admission'] == {'status': 'PENDING', 'code': 'load_exceeds_LF_rating', 'payload_kg': 100000, 'lf_limit_kg': 60000}
    assert report['world_publications'] == 0 and report['path_admitted'] is False
    assert report['states'][0]['vessel_position_m'][0] == 0
    assert report['states'][-1]['vessel_position_m'][0] == 12
    assert abs(report['states'][-1]['vessel_position_m'][1] - 2.13) < .0001
    assert len({state['vessel_mesh_sha256'] for state in report['states']}) == 1
    for state in report['states']:
        assert state['gate_opening_m'] == 0
        assert len(state['wheel_contacts']) == 8
        assert all(contact['gap_m'] <= .01 for contact in state['wheel_contacts'])
        assert state['seat_contact']['gap_m'] <= .01
    for path in ('assets/source/steelmaking/LF-A.blend', 'assets/source/steelmaking/miniature/lf_ladle_station.py',
            'assets/source/transport/miniature/ladle_transfer.py'):
        assert report['source_hashes'][path] == sha256((ROOT / path).read_bytes()).hexdigest()
    assert Path(report['blend']['path']).is_file()
    assert set(report['static_gltf']) == {'work', 'released', 'extracted'}


def test_lf_station_rejects_low_roof_rail_gap_open_gate_and_intermediate_obstacle() -> None:
    script = f'''import sys
from pathlib import Path
from typing import Literal, assert_never
sys.path[:0] = [{str(ROOT / 'assets/source/steelmaking/miniature')!r}]
from lf_ladle_station import build_station
from evaluate_lf_station import inspect_geometry, validate_payload
from ladle_observation import SourceGeometryError
from geometry import pos
Damage = Literal['low_roof', 'open_gate', 'rail_gap', 'middle_obstacle', 'payload']
cases: tuple[Damage, ...] = ('low_roof', 'open_gate', 'rail_gap', 'middle_obstacle', 'payload')
for case in cases:
    station = build_station(Path({str(ROOT)!r}))
    validation = inspect_geometry
    match case:
        case 'low_roof':
            obj = station.model.objects['lf_roof_lift']; obj.animation_data_clear(); obj.location = pos((0, -.20, 0))
        case 'open_gate':
            obj = station.model.objects['outlet_gate']; obj.location = pos((.8, -.27, 0))
        case 'rail_gap':
            station.model.objects['lf_rail_extension_2.4'].location += pos((0, 0, .30))
        case 'middle_obstacle':
            station.model.box('qa_mid_obstacle', (1, 2, 1), (6, 3, 0), bevel=0)
        case 'payload':
            assert station.model.objects['contained_load']['mass_kg'] == 100000
            validation = validate_payload
        case unreachable:
            assert_never(unreachable)
    try:
        validation(station)
    except SourceGeometryError as error:
        expected = {{'low_roof':'lf_solid_collision','open_gate':'lf_gate_open','rail_gap':'ground_load_path',
            'middle_obstacle':'lf_swept_collision','payload':'load_exceeds_LF_rating'}}[case]
        assert error.code == expected, (case, error.code, error.reference)
        assert error.reference
    else:
        raise AssertionError('Damaged actual LF source accepted: ' + case)
print('five actual LF source mutations rejected')
'''
    run_probe(script, evidence() / 'lf-station-negatives.py', 'lf-station-negatives')


@pytest.mark.parametrize('thickness', (.00008, .02), ids=('80um', '20mm'))
def test_lf_station_rejects_transverse_panel_between_clear_endpoints(thickness: float) -> None:
    script = f'''import sys,json
from pathlib import Path
sys.path.insert(0, {str(ROOT / 'assets/source/steelmaking/miniature')!r})
from lf_ladle_station import build_station
from evaluate_lf_station import inspect_geometry
from ladle_observation import SourceGeometryError, at, observed
station = build_station(Path({str(ROOT)!r}))
station.model.box('qa_transverse_panel', ({thickness!r},1.,1.), (6.,2.5,0.), bevel=0)
measurements = {{}}
for frame in (49,57,73):
    at(frame)
    seat, panel = observed('car_seat'), observed('qa_transverse_panel')
    hits = seat.tree.overlap(panel.tree)
    measurements[str(frame)] = {{'hits':len(hits), 'panel_thickness_m':panel.bounds.upper[0]-panel.bounds.lower[0],
        'triangle_pairs':hits[:2], 'triangles_m':[[[seat.vertices[i] for i in seat.triangles[a]],
            [panel.vertices[i] for i in panel.triangles[b]]] for a,b in hits[:2]]}}
assert measurements['49']['hits'] == measurements['73']['hits'] == 0
assert measurements['57']['hits'] > 0 and measurements['57']['panel_thickness_m'] > 0
Path({str(evidence() / ('lf-panel-' + str(thickness) + '.json'))!r}).write_text(json.dumps(measurements))
try:
    inspect_geometry(station)
except SourceGeometryError as error:
    assert error.code in ('lf_swept_collision','lf_swept_unproved'), (error.code,error.reference)
    assert 'qa_transverse_panel' in error.reference and 'car_seat' in error.reference, error.reference
    Path({str(evidence() / ('lf-panel-rejection-' + str(thickness) + '.json'))!r}).write_text(
        json.dumps({{'code':error.code,'reference':error.reference}}))
else:
    raise AssertionError('Actual transverse collision accepted between clear endpoints')
'''
    label = 'lf-panel-' + str(thickness)
    run_probe(script, evidence() / (label + '.py'), label)


@pytest.mark.parametrize('case', ('static_panel', 'contained', 'far_panel', 'rail_intrusion',
    'guide_intrusion', 'guide_separation', 'lowered_bed', 'inactive_key', 'desynchronized_car'))
def test_lf_native_clearance_and_interface_controls(case: str) -> None:
    script = f'''import sys,json
from pathlib import Path
sys.path.insert(0, {str(ROOT / 'assets/source/steelmaking/miniature')!r})
from lf_ladle_station import build_station
from evaluate_lf_station import inspect_geometry
from ladle_observation import SourceGeometryError
station = build_station(Path({str(ROOT)!r}))
case = {case!r}
expected, reference = '', ''
if case in ('static_panel','contained','far_panel'):
    size, center = ((.00008,1.,1.),(2.,2.5,0.)) if case == 'static_panel' else (
        ((.00008,.04,.04),(2.,2.,0.)) if case == 'contained' else ((.00008,1.,1.),(6.,2.5,16.)))
    station.model.box('qa_'+case,size,center,bevel=0)
    expected = 'lf_solid_collision' if case == 'static_panel' else 'lf_swept_unproved'
    reference = 'qa_'+case
elif case == 'guide_separation':
    name = 'lf_electrode_mast_-3.7'
    station.model.objects[name].location.x -= .001
    expected, reference = 'lf_swept_unproved', name
elif case == 'lowered_bed':
    station.model.objects['lf_rail_bed'].location.z -= .001
    expected, reference = 'ground_load_path', 'lf_rail_bed'
elif case in ('rail_intrusion','guide_intrusion'):
    name = 'lf_rail_extension_2.4' if case == 'rail_intrusion' else 'lf_electrode_mast_-3.7'
    obj = station.model.objects[name]
    axis = 2 if case == 'rail_intrusion' else 0
    maximum = max(vertex.co[axis] for vertex in obj.data.vertices)
    for vertex in obj.data.vertices:
        if vertex.co[axis] == maximum:
            vertex.co[axis] += .00000008
    expected, reference = 'lf_swept_unproved', name
else:
    action = station.model.objects['car_root'].animation_data.action
    frame = 25 if case == 'inactive_key' else 73
    for slot in action.slots:
        for layer in action.layers:
            for strip in layer.strips:
                for curve in strip.channelbag(slot).fcurves:
                    if curve.array_index == 0:
                        for point in curve.keyframe_points:
                            if point.co.x == frame:
                                point.co.y += .000001
    expected, reference = 'lf_release_sequence', 'car_root'
try:
    report = inspect_geometry(station)
except SourceGeometryError as error:
    assert case != 'far_panel' and error.code == expected and reference in error.reference, (case,error.code,error.reference)
    result = {{'code':error.code,'reference':error.reference}}
else:
    assert case == 'far_panel', 'Actual malformed LF interface accepted: '+case
    assert report['continuous_extraction']['intersections'] == 0
    assert all(len(state['wheel_contacts']) == 8 for state in report['states'])
    result = {{'separated':True,'native_interfaces':report['native_static_interfaces']}}
Path({str(evidence() / ('lf-interface-' + case + '.json'))!r}).write_text(json.dumps(result))
'''
    label = 'lf-interface-' + case
    run_probe(script, evidence() / (label + '.py'), label)


def test_lf_station_keeps_touching_and_thin_bounds_as_collision_candidates() -> None:
    script = f'''import sys,math
sys.path.insert(0, {str(ROOT / 'assets/source/steelmaking/miniature')!r})
from evaluate_lf_station import collision_candidate
from ladle_observation import Bounds, SourceGeometryError
box = Bounds((0.,0.,0.),(1.,1.,1.))
assert not collision_candidate(box,Bounds((math.nextafter(1.,math.inf),0.,0.),(2.,1.,1.)))
assert collision_candidate(box,Bounds((1.,0.,0.),(2.,1.,1.)))
assert collision_candidate(box,Bounds((1.-.00008,0.,0.),(2.,1.,1.)))
assert collision_candidate(box,Bounds((1.,0.,0.),(1.,1.,1.)))
for invalid in (Bounds((math.nan,0.,0.),(2.,1.,1.)),Bounds((2.,0.,0.),(1.,1.,1.))):
    try:
        collision_candidate(box,invalid)
    except SourceGeometryError as error:
        assert error.code == 'lf_swept_unproved'
    else:
        raise AssertionError('Uncertain collision bound discarded')
print('strict gap, boundary, thin overlap, planar and invalid bounds checked')
'''
    run_probe(script, evidence() / 'lf-candidate-boundaries.py', 'lf-candidate-boundaries')


@pytest.mark.parametrize('thickness', (.00008, .02), ids=('80um', '20mm'))
def test_lf_swept_pair_rejects_actual_transverse_collision(thickness: float) -> None:
    script = f'''import sys,json
from pathlib import Path
sys.path.insert(0, {str(ROOT / 'assets/source/steelmaking/miniature')!r})
from lf_ladle_station import build_station
from evaluate_lf_station import check_swept_pair
from ladle_observation import SourceGeometryError, at, observed
station = build_station(Path({str(ROOT)!r}))
station.model.box('qa_transverse_panel',({thickness!r},1.,1.),(6.,2.5,0.),bevel=0)
at(49)
seat, panel = observed('car_seat'), observed('qa_transverse_panel')
at(73)
seat_end, panel_end = observed('car_seat'), observed('qa_transverse_panel')
try:
    check_swept_pair(seat,seat_end,panel,panel_end,49,73,0)
except SourceGeometryError as error:
    assert error.code == 'lf_swept_collision', (error.code,error.reference)
    witness = json.loads(error.reference)
    assert witness['pair'] == ['car_seat','qa_transverse_panel']
    assert witness['interval'] == [49,73] and 49 < witness['frame'] < 73
    assert len(witness['triangles_m']) == 2
    Path({str(evidence() / ('lf-direct-panel-' + str(thickness) + '.json'))!r}).write_text(json.dumps(witness))
else:
    raise AssertionError('Actual moving pair admitted through transverse obstacle')
'''
    label = 'lf-direct-panel-' + str(thickness)
    run_probe(script, evidence() / (label + '.py'), label)
