import json
import os
import subprocess
import sys
from collections import Counter
from hashlib import sha256
from typing import Literal, assert_never
from pathlib import Path
from tempfile import TemporaryDirectory

import pytest

from app.operations.world_contract import parse_world
from app.operations.world_types import WorldContractError
from tools.factory_world.miniature_receiver_models import PinnedDocument
from test_miniature_layout import ROOT, receiver_inputs
from test_miniature_layout import HISTORY_ROOT


def legacy_world() -> PinnedDocument:
    return PinnedDocument(raw=(ROOT / 'shared/factory-world-v2.json').read_bytes(),
        expected_sha256='d2b9ab5afdb064f4f22da193c806ded0af43a2110f815d2ac4b9213b6411562b')


def test_legacy_hardware_requests_survive_empty_candidate_reaches() -> None:
    from tools.factory_world.miniature_reconciliation import reconcile_hardware_requests
    documents, alignments = receiver_inputs()
    result = reconcile_hardware_requests(documents, alignments, legacy_world())
    legacy = json.loads(documents.legacy.raw)
    draft = parse_world(documents.draft.raw)
    assert result.model_dump_json() == reconcile_hardware_requests(documents, alignments, legacy_world()).model_dump_json()
    assert tuple(row.reach_id for row in result.rows) == tuple(row['reach_id'] for row in legacy['rows'])
    assert Counter(row.endpoint_disposition for row in result.rows) == {'all_present': 218, 'partly_present': 9, 'absent': 3}
    assert result.legacy_endpoint_count == 665 and result.candidate_endpoint_count == 650
    assert result.candidate_crane_owner_count == 0
    assert result.world_publications == 0 and result.path_admitted is False
    ports = {port.id: port for port in draft.ports}
    nodes = {node.id: node for node in draft.nodes}
    for row, original in zip(result.rows, legacy['rows'], strict=True):
        assert row.status == 'PENDING' and row.pending_reasons
        assert tuple(port.legacy_port_id for port in row.pick) == tuple(original['pick_port_ids'])
        assert tuple(port.legacy_port_id for port in row.drop) == tuple(original['drop_port_ids'])
        for endpoint in (*row.pick, *row.drop):
            port = ports.get(endpoint.legacy_port_id)
            if port is None:
                assert endpoint.candidate is None and endpoint.missing_reason == 'exact_port_id_absent'
            else:
                assert endpoint.candidate is not None and endpoint.missing_reason is None
                assert endpoint.candidate.port_id == port.id
                assert endpoint.candidate.owner_id == port.owner_id
                assert endpoint.candidate.socket_id == port.socket_id
                assert endpoint.candidate.node_id == port.node_id
                assert endpoint.candidate.world_position_m == nodes[port.node_id].position
                assert endpoint.candidate.modes == port.modes
    supported = {row.reach_id: row.receiver_source_role for row in result.rows if row.receiver_source_role is not None}
    assert set(supported) == {'reach:station-crane:ladle:CAST-SLAB', 'reach:station-crane:ladle:CAST-BLOOM', 'reach:station-crane:ladle:CAST-BILLET'}
    assert {key: len(role.connection_ids) for key, role in supported.items()} == {
        'reach:station-crane:ladle:CAST-SLAB': 10,
        'reach:station-crane:ladle:CAST-BLOOM': 2,
        'reach:station-crane:ladle:CAST-BILLET': 1}


Damage = Literal['drop_request', 'duplicate_request', 'wrong_owner', 'wrong_direction', 'nearby_port', 'legacy_hash', 'legacy_geometry']


@pytest.mark.parametrize('damage', ['drop_request', 'duplicate_request', 'wrong_owner', 'wrong_direction', 'nearby_port', 'legacy_hash', 'legacy_geometry'])
def test_reconciliation_rejects_rehashed_missing_or_substituted_requests(damage: Damage) -> None:
    from tools.factory_world.miniature_reconciliation import reconcile_hardware_requests
    documents, alignments = receiver_inputs()
    raw = json.loads(documents.legacy.raw)
    old = legacy_world()
    match damage:
        case 'drop_request':
            raw['rows'].pop(); expected = 'reconciliation_legacy_coverage'
        case 'duplicate_request':
            raw['rows'][-1] = raw['rows'][0]; expected = 'reconciliation_legacy_coverage'
        case 'wrong_owner':
            raw['rows'][0]['owner_id'] = raw['rows'][1]['owner_id']; expected = 'reconciliation_legacy_request'
        case 'wrong_direction':
            raw['rows'][0]['pick_port_ids'] = raw['rows'][0]['pick_port_ids'][::-1]; expected = 'reconciliation_legacy_request'
        case 'nearby_port':
            raw['rows'][0]['drop_port_ids'][0] = raw['rows'][1]['drop_port_ids'][0]; expected = 'reconciliation_legacy_request'
        case 'legacy_hash':
            raw['input_raw_sha256'] = '0' * 64; expected = 'reconciliation_legacy_world'
        case 'legacy_geometry':
            world = json.loads(old.raw); world['owners'][0]['pose']['position'][0] += 1
            changed = json.dumps(world).encode(); old = PinnedDocument(raw=changed, expected_sha256=sha256(changed).hexdigest())
            expected = 'reconciliation_legacy_world'
        case unreachable:
            assert_never(unreachable)
    changed = json.dumps(raw).encode()
    documents = documents.model_copy(update={'legacy': PinnedDocument(raw=changed, expected_sha256=sha256(changed).hexdigest())})
    with pytest.raises(WorldContractError) as error:
        reconcile_hardware_requests(documents, alignments, old)
    assert error.value.code == expected


def test_reconciliation_cli_publishes_only_diagnostic_and_rejects_stale_input() -> None:
    with TemporaryDirectory(dir=os.environ['TMPDIR'], prefix='reconciliation-cli-') as temporary:
        directory = Path(temporary)
        output = directory / 'diagnostic.json'
        inputs = ROOT / 'shared/fixtures/miniature-reconciliation-inputs.json'
        command = [sys.executable, str(ROOT / 'tools/inspect_miniature_contacts.py'),
            '--inputs', str(inputs), '--history-root', str(HISTORY_ROOT), '--output', str(output)]
        result = subprocess.run(command, cwd=ROOT, capture_output=True, text=True, timeout=30, check=False)
        assert result.returncode == 0, result.stderr
        diagnostic = json.loads(output.read_bytes())
        assert diagnostic['status'] == 'PENDING_HARDWARE_CONTACTS'
        assert len(diagnostic['rows']) == 230
        assert diagnostic['world_publications'] == 0 and diagnostic['path_admitted'] is False
        before = output.read_bytes()
        refused = subprocess.run(command, cwd=ROOT, capture_output=True, text=True, timeout=30, check=False)
        assert refused.returncode == 2 and 'output_exists' in refused.stderr
        assert output.read_bytes() == before
        damaged = json.loads(inputs.read_bytes())
        damaged['draft']['sha256'] = '0' * 64
        broken = directory / 'broken-inputs.json'
        broken.write_text(json.dumps(damaged))
        absent = directory / 'absent.json'
        refused = subprocess.run([*command[:3], str(broken), *command[4:-1], str(absent)],
            cwd=ROOT, capture_output=True, text=True, timeout=30, check=False)
        assert refused.returncode == 2 and 'receiver_input_hash: draft' in refused.stderr
        assert not absent.exists()
        assert not (ROOT / 'shared/miniature-world-v1.json').exists()


@pytest.mark.parametrize('damage', ['missing_step', 'missing_step_and_connection', 'solid_form', 'foreign_product'])
def test_reconciliation_rejects_lost_receiver_membership(damage: Literal['missing_step', 'missing_step_and_connection', 'solid_form', 'foreign_product']) -> None:
    from tools.factory_world.miniature_reconciliation import reconcile_hardware_requests
    documents, alignments = receiver_inputs()
    registry = json.loads(documents.registry.raw)
    legacy = json.loads(documents.legacy.raw)
    match damage:
        case 'missing_step':
            inventory = registry['observed_inventory']
            inventory['compiled_steps'] = [row for row in inventory['compiled_steps'] if row['equipment_id'] != 'CAST-BILLET']
            raw = json.dumps(registry).encode()
            documents = documents.model_copy(update={'registry': PinnedDocument(raw=raw, expected_sha256=sha256(raw).hexdigest())})
            expected = ('reconciliation_receiver_coverage', 'CAST-BILLET')
        case 'missing_step_and_connection':
            inventory = registry['observed_inventory']
            inventory['compiled_steps'] = [row for row in inventory['compiled_steps'] if row['equipment_id'] != 'CAST-BILLET']
            inventory['compiled_connections'] = [row for row in inventory['compiled_connections'] if row['to_equipment_id'] != 'CAST-BILLET']
            raw = json.dumps(registry).encode()
            documents = documents.model_copy(update={'registry': PinnedDocument(raw=raw, expected_sha256=sha256(raw).hexdigest())})
            expected = ('reconciliation_receiver_coverage', 'CAST-BILLET')
        case 'solid_form':
            row = next(row for row in legacy['rows'] if row['reach_id'] == 'reach:station-crane:ladle:CAST-BILLET')
            row['transported_forms'] = ['BILLET']
            raw = json.dumps(legacy).encode()
            documents = documents.model_copy(update={'legacy': PinnedDocument(raw=raw, expected_sha256=sha256(raw).hexdigest())})
            expected = ('reconciliation_receiver_role', 'reach:station-crane:ladle:CAST-BILLET')
        case 'foreign_product':
            row = next(row for row in legacy['rows'] if row['reach_id'] == 'reach:station-crane:ladle:CAST-BILLET')
            row['product_ids'] = ['slab']
            raw = json.dumps(legacy).encode()
            documents = documents.model_copy(update={'legacy': PinnedDocument(raw=raw, expected_sha256=sha256(raw).hexdigest())})
            expected = ('reconciliation_receiver_role', 'reach:station-crane:ladle:CAST-BILLET')
        case unreachable:
            assert_never(unreachable)
    with pytest.raises(WorldContractError) as error:
        reconcile_hardware_requests(documents, alignments, legacy_world())
    assert (error.value.code, error.value.reference) == expected


def test_reconciliation_alignment_provenance_changes_with_measured_placement() -> None:
    from app.operations.world_types import Pose
    from tools.factory_world.miniature_reconciliation import reconcile_hardware_requests
    documents, alignments = receiver_inputs()
    current = reconcile_hardware_requests(documents, alignments, legacy_world())
    moved = tuple(alignment.model_copy(update={'owner_from_receiver_root': Pose(position=(2.5, 0, 0), yaw_rad=0)})
        if alignment.owner_id == 'CAST-BILLET' else alignment for alignment in alignments)
    shifted = reconcile_hardware_requests(documents, moved, legacy_world())
    current_role = next(row.receiver_source_role for row in current.rows if row.reach_id == 'reach:station-crane:ladle:CAST-BILLET')
    moved_role = next(row.receiver_source_role for row in shifted.rows if row.reach_id == 'reach:station-crane:ladle:CAST-BILLET')
    assert current_role is not None and moved_role is not None
    assert current_role.physical_issue != moved_role.physical_issue
    assert dict(current.input_sha256)['alignments'] != dict(shifted.input_sha256)['alignments']
    assert current.receiver_alignments == alignments and shifted.receiver_alignments == moved


def test_diagnostic_cli_refuses_explicit_history_shared_output() -> None:
    with TemporaryDirectory(dir=os.environ['TMPDIR'], prefix='reconciliation-history-') as temporary:
        history = Path(temporary)
        forbidden = history / 'shared/miniature-world-v1.json'
        result = subprocess.run([sys.executable, str(ROOT / 'tools/inspect_miniature_contacts.py'),
            '--inputs', str(ROOT / 'shared/fixtures/miniature-reconciliation-inputs.json'),
            '--history-root', str(history), '--output', str(forbidden)],
            cwd=ROOT, capture_output=True, text=True, timeout=30, check=False)
        assert result.returncode == 2 and 'diagnostic_output' in result.stderr
        assert not forbidden.exists()


@pytest.mark.parametrize(('first_id', 'second_id', 'reference', 'expected_sha256'), [
    ('connection:billet:005', 'connection:billet:006', 'connection:billet:006',
        '8625a895c4d276e9603ed7338b9950e62cc5bb830c15df2d9e96ff4b7c116348'),
    ('connection:billet:005', 'connection:slab:005', 'connection:slab:005',
        'ca97a0cc2731ae21b195571856faee992eaa472989a920f799321dac4daaa6f7'),
])
def test_reconciliation_rejects_permuted_connection_identity(first_id: str, second_id: str,
        reference: str, expected_sha256: str) -> None:
    from tools.factory_world.miniature_reconciliation import reconcile_hardware_requests
    documents, alignments = receiver_inputs()
    registry = json.loads(documents.registry.raw)
    connections = registry['observed_inventory']['compiled_connections']
    first = next(row for row in connections if row['id'] == first_id)
    second = next(row for row in connections if row['id'] == second_id)
    first['id'], second['id'] = second['id'], first['id']
    raw = json.dumps(registry, sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode()
    assert sha256(raw).hexdigest() == expected_sha256
    documents = documents.model_copy(update={'registry': PinnedDocument(raw=raw,
        expected_sha256=expected_sha256)})
    with pytest.raises(WorldContractError) as error:
        reconcile_hardware_requests(documents, alignments, legacy_world())
    assert (error.value.code, error.value.reference) == ('reconciliation_connection_identity', reference)


@pytest.mark.parametrize(('first_id', 'second_id', 'reference'), [
    ('step:billet:cs-lf', 'step:slab:cs-lf', 'connection:billet:005'),
    ('step:slab:cs-cast-slab', 'step:hr:cs-cast-slab', 'connection:slab:005'),
])
def test_reconciliation_rejects_same_owner_cross_product_step_identity(first_id: str,
        second_id: str, reference: str) -> None:
    from tools.factory_world.miniature_reconciliation import reconcile_hardware_requests
    documents, alignments = receiver_inputs()
    registry = json.loads(documents.registry.raw)
    steps = registry['observed_inventory']['compiled_steps']
    first = next(row for row in steps if row['id'] == first_id)
    second = next(row for row in steps if row['id'] == second_id)
    assert first['equipment_id'] == second['equipment_id']
    first['id'], second['id'] = second['id'], first['id']
    raw = json.dumps(registry).encode()
    documents = documents.model_copy(update={'registry': PinnedDocument(raw=raw,
        expected_sha256=sha256(raw).hexdigest())})
    with pytest.raises(WorldContractError) as error:
        reconcile_hardware_requests(documents, alignments, legacy_world())
    assert (error.value.code, error.value.reference) == ('reconciliation_connection_identity', reference)
