from hashlib import sha256
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'backend'))
from app.operations import contracts_v3 as c
from app.operations.projection_v3 import project_world
from app.operations.scene_frame_contracts import parse_scene_frame
from app.operations.time_adapter_v3 import EPOCH_AT
from app.operations.world_geometry import transform_point
from app.operations.world_types import Pose


def prepare(output: Path) -> None:
    proof_bytes = (output / 'storyboard-proof.json').read_bytes()
    proof = json.loads(proof_bytes)
    for relative, expected in proof['source_files'].items():
        if sha256((ROOT / relative).read_bytes()).hexdigest() != expected:
            raise ValueError('Storyboard input changed: ' + relative)
    bundle_hash = sha256(proof_bytes).hexdigest()
    run = c.FactoryRun(id='miniature-hr-static-v1', bundle_id='miniature-hr-static',
        bundle_hash=bundle_hash, profile='v3_contract_test', scenario_id='NORMAL', seed=6,
        elapsed_ms=0, duration_ms=10800000, revision=0, event_sequence=0, playing=False,
        speed=1, epoch_at=EPOCH_AT, started_at=EPOCH_AT)
    shared = {'run_id': run.id, 'grade': 'QA-HR', 'form': 'HOT_STRIP', 'weight_kg': 452,
        'dimensions': {'length_mm': 4000, 'width_mm': 1200, 'thickness_mm': 12,
            'diameter_mm': None, 'inner_diameter_mm': None}}
    snapshot = c.FactorySnapshot(run=run,
        stock_lots=(c.StockLot(run_id=run.id, id='hr-opening', source_kind='OPENING',
            grade='QA-HR', form='HOT_STRIP', quantity_kg=452, received_at_ms=0),),
        materials=(c.Material.model_validate({**shared, 'id': proof['material_id'],
            'current_version_id': proof['material_version_id'], 'origin_stock_lot_id': 'hr-opening',
            'production_lot_id': None, 'quality_status': 'PASSED', 'availability_status': 'AVAILABLE', 'active': True}),),
        material_versions=(c.MaterialVersion.model_validate({**shared, 'id': proof['material_version_id'],
            'material_id': proof['material_id'], 'ordinal': 1, 'cause_event_id': None}),),
        attachments=(c.Attachment(run_id=run.id, id=proof['attachment_id'],
            material_id=proof['material_id'], kind='equipment', owner_id=proof['owner_id'],
            socket_id='work', acquired_at_ms=0, released_at_ms=None),),
        mass_ledger=(c.MassLedgerEntry(run_id=run.id, id='hr-opening-mass', source_id='hr-opening',
            kind='OPENING_STOCK', quantity_kg=452, at_ms=0, material_id=proof['material_id'],
            batch_id=None, event_id=None),))
    layout = json.loads((ROOT / 'shared/factory-world-v2.json').read_bytes())
    for asset in proof['assets']:
        owner = next(value for value in layout['owners'] if value['id'] == asset['entity_id'])
        for socket in asset['binding']['sockets']:
            current = next((value for value in owner['sockets'] if value['id'] == socket['socket_id']), None)
            pose = {'position': socket['position_m'], 'yaw_rad': 0}
            if current is None:
                owner['sockets'].append({'id': socket['socket_id'], 'pose': pose})
            else:
                current['pose'] = pose
    selected_owners = {asset['entity_id'] for asset in proof['assets']}
    owners = {owner['id']: owner for owner in layout['owners']}
    nodes = {node['id']: node for node in layout['nodes']}
    changed_nodes = set()
    for location in [*layout['ports'], *layout['slots']]:
        if location['owner_id'] not in selected_owners:
            continue
        owner = owners[location['owner_id']]
        socket = next(value for value in owner['sockets'] if value['id'] == location['socket_id'])
        nodes[location['node_id']]['position'] = list(transform_point(
            socket['pose']['position'], Pose.model_validate(owner['pose'])))
        changed_nodes.add(location['node_id'])
    for segment in layout['segments']:
        if segment['from_node_id'] in changed_nodes:
            segment['points'][0] = nodes[segment['from_node_id']]['position']
        if segment['to_node_id'] in changed_nodes:
            segment['points'][-1] = nodes[segment['to_node_id']]['position']
    frame = {'schema_version': 1, 'world': project_world(snapshot).model_dump(mode='json'),
        'layout': layout, 'authorizations': [],
        'asset_bindings': [{key: value for key, value in asset.items() if key != 'asset_id'}
            | {'bundle_id': run.bundle_id, 'bundle_hash': run.bundle_hash} for asset in proof['assets']],
        'qualification': {'mode': 'pre_admission', 'blocked': [
            {'owner_id': 'CS-GI-05', 'execution_id': None, 'code': 'asset_unqualified'}]}}
    raw = json.dumps(frame, separators=(',', ':'), ensure_ascii=False).encode()
    parse_scene_frame(raw)
    (output / 'storyboard-frame.json').write_bytes(raw)
    print(json.dumps({'bytes': len(raw), 'sha256': sha256(raw).hexdigest(), 'bundle_hash': bundle_hash}))


if __name__ == '__main__':
    prepare(Path(sys.argv[1]))
