from contextlib import asynccontextmanager
from hashlib import sha256
import json
import os
from pathlib import Path

from fastapi import FastAPI

from app.factory_bootstrap import owned_qa_url
from app.main import create_app
from app.operations import service_v3
from app.operations.bundle_registry import ServiceError
from app.operations.stock_contracts import ReceiptCompletion
from tests.operations.factory_receipt_bundle import build_bundle

ROOT = Path(__file__).resolve().parents[3]
WORLD_SHA = 'd2b9ab5afdb064f4f22da193c806ded0af43a2110f815d2ac4b9213b6411562b'


def create_owned_receipt_app() -> FastAPI:
    url = owned_qa_url()
    runtime = Path(os.environ['STEELFLOW_E2E_RUN_DIR']).resolve(strict=True)
    evidence = Path(os.environ['STEELFLOW_EVIDENCE_DIR']).resolve(strict=True)
    bundle_dir = Path(os.environ['T9_BUNDLE_DIR'])
    if (bundle_dir != runtime / 'receipt-bundle' or bundle_dir.exists()
            or Path(os.environ['T9_EVIDENCE']) != evidence):
        raise ServiceError('receipt_preview_paths', 'A fresh owned receipt allocation is required.', 422)
    world = ROOT / 'shared/factory-world-v2.json'
    if sha256(world.read_bytes()).hexdigest() != WORLD_SHA:
        raise ServiceError('receipt_preview_world', 'The fixed receipt regression world changed.', 422)
    bundle = build_bundle(world, WORLD_SHA, bundle_dir)
    app = create_app(url, clock_enabled=False, test_bundle=bundle)
    original_lifespan = app.router.lifespan_context

    @asynccontextmanager
    async def lifespan(application: FastAPI):
        async with original_lifespan(application):
            snapshot = await app.state.database.transact(service_v3.load_snapshot)
            if snapshot.materials:
                raise ServiceError('receipt_preview_stock', 'A fresh empty receipt run is required.', 422)
            completion = ReceiptCompletion.model_validate({
                'run_id': snapshot.run.id, 'expected_revision': snapshot.run.revision,
                'source_id': 'T9-trusted-completed-HR-20000', 'source_kind': 'PURCHASED',
                'form': 'HR_COIL', 'grade': 'SYNTHETIC-CS',
                'dimensions': {'length_mm': None, 'width_mm': 1000, 'thickness_mm': 2,
                    'diameter_mm': 1200, 'inner_diameter_mm': 600},
                'quantity_kg': 20000, 'measured_kg': 20000, 'quality_status': 'PASSED',
                'destination_id': 'v2:p:receipt:HR_COIL:work',
            })
            result = await app.state.database.transact(
                lambda session: service_v3.record_completed_receipt(session, completion))
            http = evidence / 'http'
            http.mkdir(exist_ok=True)
            (http / 'receipt-body.json').write_text(
                json.dumps(completion.model_dump(mode='json'), indent=2) + '\n')
            (http / 'trusted-startup.json').write_text(json.dumps({
                'trusted_completion_only': True, 'physical_unload_claim': False,
                'reply': result.model_dump(mode='json'),
            }, indent=2) + '\n')
            yield

    app.router.lifespan_context = lifespan
    return app
