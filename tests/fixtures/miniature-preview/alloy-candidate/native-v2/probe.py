"""Task10 read-only-source operational probe; all outputs stay beside this script.

Run from the worktree: PYTHONDONTWRITEBYTECODE=1 backend/.venv/bin/python
  .omo/evidence/task10-alloy-20261125/batch-probe/probe.py
No HTTP, browser, live database, source patches, cleanup, or test fake callbacks.
Each invocation exclusively creates a new result directory and retains failures.
"""
from __future__ import annotations

import dataclasses
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import traceback
from datetime import datetime, timezone

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[4]
OUT = Path(__file__).parent / datetime.now(timezone.utc).strftime('run-%Y%m%dT%H%M%S%fZ')
OUT.mkdir(exist_ok=False)
os.environ['STEELFLOW_DATABASE_URL'] = 'sqlite:///:memory:'
sys.path.insert(0, str(ROOT / 'backend'))
PRODUCTS = ('sts-hr', 'sts-cr', 'sts-plate', 'ti-hr', 'ti-cr', 'ti-sheet', 'ti-plate')


def save(name, value):
    with (OUT / name).open('x') as stream:
        json.dump(value, stream, ensure_ascii=False, indent=2, default=str, allow_nan=False)


def dump(row):
    return row.model_dump(mode='json')


def selected(material_id):
    return any(str(material_id).startswith(f'MAT-{product}-') for product in PRODUCTS)


def legacy():
    from app.operations import contracts as c
    from app.operations.catalog import load_catalog
    from app.operations.engine import advance_model
    from app.operations.fixtures import build_fixture
    from app.operations.service import _plan_model, CALLBACKS
    from app.operations.projection import snapshot
    from app.operations.lineage import mass_balance
    plan = build_fixture()
    model = _plan_model(plan, 'NORMAL')
    save('routes.json', [dump(r) for r in load_catalog().routes if r.product_id in PRODUCTS])
    save('v2-initial.json', dump(snapshot(model)))
    observation_count = 0
    with (OUT / 'v2-custody-transitions.jsonl').open('x') as stream:
        def observed(callback, kind):
            def call(before, identity, at):
                nonlocal observation_count
                result = callback(before, identity, at)
                changes = [dump(m) for key, m in result.model.materials.items()
                           if selected(key) and before.materials.get(key) != m]
                transfer = result.model.transfers.get(identity)
                relevant_transfer = transfer is not None and selected(transfer.material_id)
                if changes or relevant_transfer:
                    record = {'callback': kind, 'at_ms': at, 'identity': identity,
                              'material_changes': changes,
                              'transfer': dump(transfer) if relevant_transfer else None}
                    stream.write(json.dumps(record, ensure_ascii=False) + '\n')
                    stream.flush()
                    observation_count += 1
                return result
            return call
        hooks = dataclasses.replace(CALLBACKS,
            prepare_process_transfer=observed(CALLBACKS.prepare_process_transfer, 'transport.prepare_process_transfer'),
            transport_transition=observed(CALLBACKS.transport_transition, 'transport.transport_transition'),
            fulfillment_transition=observed(CALLBACKS.fulfillment_transition, 'fulfillment.fulfillment_transition'))
        result = advance_model(model, c.Milliseconds(3600000), hooks)
    final = result.model
    raw = dump(snapshot(final))
    save('v2-final.json', raw)
    target_ids = {m.id for m in final.materials.values() if selected(m.id)}
    save('v2-seven-routes.json', {
        'schema_version': raw['schema_version'], 'run': raw['run'],
        'selection': PRODUCTS, 'execution_scope': 'unmodified full fixture; seven family routes extracted',
        'materials': [dump(m) for m in final.materials.values() if m.id in target_ids],
        'material_versions': [dump(v) for v in final.material_versions.values() if v.material_id in target_ids],
        'lineage_edges': [dump(e) for e in final.lineage_edges.values() if e.parent_material_id in target_ids],
        'processes': [dump(p) for p in final.processes.values() if p.material_id in target_ids],
        'mass_movements': [dump(m) for m in final.mass_movements.values() if selected(final.processes[m.process_id].material_id)],
        'transfers': [dump(t) for t in final.transfers.values() if t.material_id in target_ids],
        'events': [dump(e) for e in final.events.values() if e.material_id in target_ids or e.entity_id in target_ids or e.order_id in {f'ORD-{p}' for p in PRODUCTS}],
        'batch_io': None, 'attachments': None,
        'missing_fields_reason': 'schema2 has process/mass/version/transfer ledgers, not schema3 batch_io or Attachment rows',
    })
    summary = []
    for product in PRODUCTS:
        ids = {m.id for m in final.materials.values() if m.id.startswith(f'MAT-{product}-')}
        processes = [p for p in final.processes.values() if p.material_id in ids]
        summary.append({'product_id': product, 'material_ids': sorted(ids),
                        'active_materials': [dump(m) for m in final.materials.values() if m.id in ids and m.active],
                        'process_statuses': {s: sum(p.status == s for p in processes) for s in sorted({p.status for p in processes})},
                        'shipments': [dump(s) for s in final.shipments.values() if s.order_id == f'ORD-{product}']})
    save('v2-summary.json', {'schema_version': raw['schema_version'], 'fixture_version': plan.fixture_version,
                            'route_version': load_catalog().version, 'production_callbacks': True,
                            'full_fixture_mass_balance': dump(mass_balance(final)),
                            'custody_observations': observation_count, 'routes': summary})
    print('legacy engine completed:', len(final.materials), 'materials;', observation_count, 'custody observations', flush=True)


def journey():
    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session
    from app import journey as service, models
    engine = create_engine('sqlite:///:memory:')
    models.Base.metadata.create_all(engine, tables=[models.JourneyState.__table__, models.JourneyEvent.__table__])
    records = []
    with Session(engine) as session, session.begin():
        for product in PRODUCTS:
            initial = service.reset(session, product)
            final = service.advance(session, initial.duration_ms)
            records.append({'product_id': product, 'initial': dump(initial), 'final': dump(final)})
    save('journey-executed.json', {'execution': 'actual journey.reset/advance; two tables in memory, no migrations',
                                  'authority': 'elapsed-time reconstructed history, not operations batch execution', 'routes': records})
    engine.dispose()
    print('journey completed: seven routes', flush=True)


def factory_v3():
    from sqlalchemy import create_engine, text
    from sqlalchemy.orm import Session
    from app.operations import contracts_v3 as c, service_v3
    from app.operations.bundle_registry import admit_contract_test, ServiceError
    fixture = ROOT / 'shared/fixtures/factory-contract-test-v3'
    manifest = (fixture / 'bundle.json').read_bytes()
    bundle = admit_contract_test(manifest,
        {a['path']: (fixture / a['path']).read_bytes() for a in json.loads(manifest)['artifacts']},
        c.FactorySnapshot.model_validate_json((fixture / 'domain.json').read_bytes()))
    database = OUT / 'isolated-v3.sqlite'
    url = f'sqlite:///{database}'
    migration = subprocess.run([sys.executable, '-B', '-m', 'alembic', 'upgrade', 'head'],
        cwd=ROOT / 'backend', env={**os.environ, 'STEELFLOW_DATABASE_URL': url, 'PYTHONDONTWRITEBYTECODE': '1'},
        capture_output=True, text=True)
    save('v3-migration.json', {'database': str(database), 'returncode': migration.returncode, 'stdout': migration.stdout, 'stderr': migration.stderr})
    if migration.returncode:
        raise RuntimeError('isolated migration failed; see retained v3-migration.json')
    engine = create_engine(url)
    with Session(engine) as session, session.begin():
        try:
            service_v3.initialize_once(session)
        except ServiceError as error:
            save('v3-canonical-attempt.json', {'code': error.code, 'detail': error.detail, 'status_code': error.status_code})
        before = service_v3.initialize_once(session, test_bundle=bundle)
        service_v3.apply_command(session, c.FactoryCommand(action='step', run_id=before.run.id,
            expected_revision=before.run.revision, command_id='task10-probe-step', steps=1))
        after = service_v3.load_snapshot(session)
        save('v3-initial.json', dump(before))
        save('v3-after-step.json', dump(after))
        save('v3-step-comparison.json', {'elapsed_before_ms': before.run.elapsed_ms, 'elapsed_after_ms': after.run.elapsed_ms,
            'collections_unchanged': {name: getattr(before, name) == getattr(after, name) for name in c.FactoryCollections.model_fields},
            'new_events': [dump(e) for e in after.events if e.id not in {r.id for r in before.events}],
            'source': 'existing manually authored contract-test bundle; no route processes executed',
            'foreign_key_check': [list(r) for r in session.execute(text('PRAGMA foreign_key_check'))],
            'integrity_check': session.execute(text('PRAGMA integrity_check')).scalar_one()})
    engine.dispose()
    print('v3 actual lifecycle step completed; contract fixture histories remain authored', flush=True)


def main():
    paths = [Path(__file__), *[ROOT / p for p in (
        'backend/app/operations/engine.py', 'backend/app/operations/service.py',
        'backend/app/operations/service_v3.py', 'backend/app/operations/lineage.py',
        'backend/app/operations/fixtures.py', 'backend/app/operations/catalog.py',
        'backend/app/operations/transport.py', 'backend/app/operations/fulfillment.py',
        'backend/tests/operations/test_lineage_mass.py', 'backend/tests/operations/test_engine.py',
        'backend/app/journey.py', 'backend/app/data/journey_products.json',
        'backend/app/data/operations_routes.json', 'shared/factory-layout.json',
        'shared/factory-world-v2.json', 'tests/fixtures/operations_route_expectations.json',
        'shared/fixtures/factory-contract-test-v3/README.md',
        'shared/fixtures/factory-contract-test-v3/bundle.json',
        'shared/fixtures/factory-contract-test-v3/domain.json')]]
    authority = {str(p.relative_to(ROOT)): hashlib.sha256(p.read_bytes()).hexdigest() for p in paths}
    save('source-hashes-before.json', authority)
    outcomes = {}
    for name, fn in [('v2_operations', legacy), ('journey', journey), ('v3_factory', factory_v3)]:
        try:
            fn()
            outcomes[name] = 'completed'
        except Exception as error:
            outcomes[name] = 'failed; genuine partial outputs retained'
            save(name + '-error.json', {'type': type(error).__name__, 'detail': str(error), 'traceback': traceback.format_exc()})
            print(name, 'failed:', error, flush=True)
    save('execution.json', {'python': sys.executable, 'python_version': sys.version, 'cwd': str(ROOT),
        'output': str(OUT), 'database_scope': 'in-memory journey; new isolated migrated V3 sqlite; legacy pure model',
        'outcomes': outcomes, 'source_hashes_unchanged': all(hashlib.sha256((ROOT / p).read_bytes()).hexdigest() == h for p, h in authority.items()),
        'no_browser': True, 'no_live_service': True, 'no_agents': True, 'no_cleanup': True})
    print('RESULT_DIRECTORY=' + str(OUT), flush=True)


if __name__ == '__main__':
    main()
