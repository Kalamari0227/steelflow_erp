"""The preview is a real owned DB producer, never a second synthetic world."""
from hashlib import sha256
import json
import shutil
import os
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient


def test_preview_seals_actual_owned_world_and_refuses_mutations(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.miniature_preview_fixture import create_owned_preview_app
    from app.operations.scene_frame_contracts import parse_scene_frame

    database = Path(os.environ['TMPDIR']) / f'preview-{uuid4()}.sqlite'
    monkeypatch.setenv('STEELFLOW_QA_ATTEMPT_ID', str(uuid4()))
    monkeypatch.setenv('STEELFLOW_DATABASE_URL', f'sqlite+aiosqlite:///{database}')
    with TestClient(create_owned_preview_app()) as client:
        response = client.get('/api/v1/scene-frame')
        assert response.status_code == 200
        frame = parse_scene_frame(response.content)
        world = client.get('/api/v1/world').json()
        assert frame.world.model_dump(mode='json') == world
        seed = json.loads((Path(__file__).resolve().parents[2] / 'tests/fixtures/miniature-preview/domain.json').read_text())
        assert world['run']['id'] != seed['run']['id']
        assert all(row['run_id'] == world['run']['id'] for rows in world.values() if isinstance(rows, list) for row in rows)
        created = [event for event in world['events'] if event['event_type'] == 'RUN_CREATED']
        assert len(created) == 1 and created[0]['entity_id'] == world['run']['id']
        assert world['run']['profile'] == 'v3_contract_test'
        assert world['run']['playing'] is False
        assert any(event['event_type'] == 'RUN_CREATED' for event in world['events'])
        assert frame.asset_bindings[0].entity_id == 'CUT-SLAB'
        assert frame.authorizations[0].material.material_version_id in {row['id'] for row in world['material_versions']}
        assert client.post('/api/v1/simulation/step', json={}).status_code == 405
        assert client.get('/api/v1/scene-frame').content == response.content
        assert client.get('/api/v1/world').json() == world
        evidence = Path(os.environ['ASSET_LOADER_EVIDENCE_ROOT']).parent / 'task-5-backend-producer-wire'
        evidence.mkdir()
        (evidence / 'frame.json').write_bytes(response.content)
        (evidence / 'world.json').write_bytes(client.get('/api/v1/world').content)
        (evidence / 'health.json').write_bytes(client.get('/health').content)
        assert set(json.loads(response.content)) == {'schema_version', 'world', 'layout', 'authorizations', 'asset_bindings', 'qualification'}


def test_preview_cannot_start_without_owned_database(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.miniature_preview_fixture import create_owned_preview_app
    from app.operations.bundle_registry import ServiceError

    monkeypatch.delenv('STEELFLOW_QA_ATTEMPT_ID', raising=False)
    monkeypatch.delenv('STEELFLOW_DATABASE_URL', raising=False)
    with pytest.raises(ServiceError, match='Dedicated QA entrypoints'):
        create_owned_preview_app()


def test_preview_refuses_other_valid_bytes_under_same_bundle_id(monkeypatch: pytest.MonkeyPatch) -> None:
    from app import miniature_preview_fixture as preview
    from app.operations import contracts_v3 as c
    from app.operations.bundle_registry import ServiceError, admit_contract_test

    copy = Path(os.environ['TMPDIR']) / f'preview-input-{uuid4()}'
    copy.mkdir()
    manifest = json.loads((preview.FIXTURE / 'bundle.json').read_bytes())
    for name in ['bundle.json', 'domain.json', 'scene-proof.json', *(item['path'] for item in manifest['artifacts'])]:
        shutil.copyfile(preview.FIXTURE / name, copy / name)
    domain = next(item for item in manifest['artifacts'] if item['role'] == 'domain')
    replacement = (copy / domain['path']).read_bytes() + b' '
    domain['path'] = 'alternate-collections.json'
    domain['sha256'] = sha256(replacement).hexdigest()
    (copy / domain['path']).write_bytes(replacement)
    manifest_bytes = json.dumps(manifest).encode()
    (copy / 'bundle.json').write_bytes(manifest_bytes)
    initial = json.loads((copy / 'domain.json').read_bytes())
    initial['run']['bundle_hash'] = sha256(manifest_bytes).hexdigest()
    (copy / 'domain.json').write_text(json.dumps(initial))
    admitted = admit_contract_test(manifest_bytes, {item['path']: (copy / item['path']).read_bytes() for item in manifest['artifacts']}, c.FactorySnapshot.model_validate(initial))
    assert admitted.verified.manifest.bundle_id == manifest['bundle_id']
    monkeypatch.setattr(preview, 'FIXTURE', copy)
    with pytest.raises(ServiceError, match='preview_bundle_changed'):
        preview.preview_bundle()
