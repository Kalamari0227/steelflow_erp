"""Closed, read-only CUT-SLAB preview bound to a real owned schema3 database."""
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from hashlib import sha256
import json
import os
import sys
from pathlib import Path
from typing import Final, Literal, assert_never

from fastapi import FastAPI, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict
from starlette.middleware.base import RequestResponseEndpoint

from .database import Database
from .schemas import World as LegacyWorld
from .factory_bootstrap import owned_qa_url
from .main import create_app
from .operations import contracts_v3 as c
from .operations.bundle_registry import ContractTestBundle, ServiceError, TestManifest, admit_contract_test
from .operations.motion_bindings import AssetBindingValue
from .operations.motion_types import MotionEnvelope
from .operations.projection_v3_types import FactoryWorld
from .operations.scene_frame_contracts import FactorySceneFrame, SceneAssetBinding, SceneQualification, parse_scene_frame

ROOT: Final = Path(__file__).resolve().parents[2]
FIXTURE: Final = ROOT / 'tests/fixtures/miniature-preview'
BUNDLE_SHA: Final = '636181e5d6b9623c51b2d18b0895ca83e40e0d7e588987cb6d94f0edf9675cc1'
INITIAL_SHA: Final = '029ad16433f39eb3960bce640a637aab8fbf4443b5f236e3b852ed419e3d324c'
PROOF_SHA: Final = 'b1910e4af54d9a15d3dc98ef6a445d8de88b0f5a9d87642c13663acee1301e5d'


class PreviewProof(BaseModel):
    model_config = ConfigDict(frozen=True, extra='forbid')
    capability: Literal['fixed-cut-slab-preview-v1']
    asset_id: Literal['steelflow:shear:CUT-SLAB']
    variant_id: Literal['variant:shear:CUT-SLAB']
    placement_id: Literal['equipment:CUT-SLAB']
    source_files: dict[str, str]
    binding: AssetBindingValue
    authorization: MotionEnvelope


def preview_bundle() -> tuple[ContractTestBundle, PreviewProof]:
    """Verify the fixed descriptor and distinct four-role bundle before any SQL writes."""
    raw = (FIXTURE / 'scene-proof.json').read_bytes()
    if sha256(raw).hexdigest() != PROOF_SHA:
        raise ServiceError('preview_proof_changed', 'Fixed scene capability bytes changed.', 422)
    proof = PreviewProof.model_validate_json(raw)
    for relative, expected in proof.source_files.items():
        file = (ROOT / relative).resolve()
        if not file.is_relative_to(ROOT) or sha256(file.read_bytes()).hexdigest() != expected:
            raise ServiceError('preview_source_changed', relative, 422)
    manifest_bytes = (FIXTURE / 'bundle.json').read_bytes()
    if sha256(manifest_bytes).hexdigest() != BUNDLE_SHA or sha256((FIXTURE / 'domain.json').read_bytes()).hexdigest() != INITIAL_SHA:
        raise ServiceError('preview_bundle_changed', 'Fixed bundle or run template bytes changed.', 422)
    manifest = TestManifest.model_validate_json(manifest_bytes)
    if manifest.bundle_id != f'miniature-preview-{PROOF_SHA[:16]}':
        raise ServiceError('preview_bundle_changed', 'Bundle is not bound to the fixed scene proof.', 422)
    artifacts = {item.path: (FIXTURE / item.path).read_bytes() for item in manifest.artifacts}
    initial = c.FactorySnapshot.model_validate_json((FIXTURE / 'domain.json').read_bytes())
    return admit_contract_test(manifest_bytes, artifacts, initial), proof


def create_owned_preview_app() -> FastAPI:
    """Only this explicit constructor can provide the sealed fixture scene endpoint."""
    url = owned_qa_url()
    bundle, proof = preview_bundle()
    app = create_app(url, clock_enabled=False, test_bundle=bundle)
    database: Database = app.state.database
    original_lifespan = app.router.lifespan_context
    sealed: bytes | None = None

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        nonlocal sealed
        async with original_lifespan(application):
            projection = await database.snapshot()
            match projection:
                case FactoryWorld() as world:
                    if world.run.playing or not any(event.event_type == 'RUN_CREATED' for event in world.events):
                        raise ServiceError('preview_world_unavailable', 'A fresh paused real run is required.', 503)
                    run = world.run
                    authority = MotionEnvelope.model_validate({**proof.authorization.model_dump(mode='json'),
                        'run_id': run.id, 'bundle_id': run.bundle_id, 'bundle_hash': run.bundle_hash,
                        'revision': run.revision, 'confirmed_sim_ms': run.elapsed_ms, 'effective_sim_ms': run.elapsed_ms})
                    binding = SceneAssetBinding(entity_id='CUT-SLAB', variant_id=proof.variant_id,
                        placement_id=proof.placement_id, source_hash=proof.source_files['assets/source/shear.blend'],
                        bundle_id=run.bundle_id, bundle_hash=run.bundle_hash, binding=proof.binding)
                    frame = FactorySceneFrame(schema_version=1, world=world, layout=bundle.verified.world,
                        authorizations=(authority,), asset_bindings=(binding,),
                        qualification=SceneQualification(mode='pre_admission', blocked=()))
                    sealed = frame.model_dump_json().encode('utf-8')
                    parse_scene_frame(sealed)
                    evidence = os.environ.get('STEELFLOW_EVIDENCE_DIR')
                    assigned = os.environ.get('ASSET_LOADER_EVIDENCE_ROOT')
                    if evidence and assigned:
                        destination = Path(evidence).resolve()
                        if not destination.is_relative_to(Path(assigned).parent.resolve()):
                            raise ServiceError('preview_evidence_refused', 'Import evidence must stay in the allocated run.', 422)
                        imported = sorted({Path(module.__file__).resolve() for module in tuple(sys.modules.values())
                            if getattr(module, '__file__', None) and Path(module.__file__).resolve().is_relative_to(ROOT / 'backend/app')})
                        rows = [{'path': str(file), 'bytes': file.stat().st_size, 'sha256': sha256(file.read_bytes()).hexdigest()} for file in imported]
                        (destination / 'miniature-backend-imports.json').write_text(json.dumps({'pid': os.getpid(), 'modules': rows}), encoding='utf-8')
                case LegacyWorld():
                    raise ServiceError('preview_world_unavailable', 'The actual producer did not return schema3.', 503)
                case unreachable:
                    assert_never(unreachable)
            yield

    app.router.lifespan_context = lifespan

    @app.middleware('http')
    async def readonly(request: Request, call_next: RequestResponseEndpoint) -> Response:
        if request.method not in {'GET', 'HEAD', 'OPTIONS'}:
            return JSONResponse(status_code=405, content={'code': 'preview_readonly'})
        return await call_next(request)

    @app.get('/api/v1/scene-frame')
    async def scene_frame(request: Request) -> Response:
        if request.query_params:
            return JSONResponse(status_code=400, content={'code': 'preview_fixed_capability'})
        if sealed is None:
            raise ServiceError('preview_world_unavailable', 'Sealed frame is not initialized.', 503)
        return Response(sealed, media_type='application/json', headers={'Cache-Control': 'no-store', 'X-Preview-Proof': PROOF_SHA})

    return app
