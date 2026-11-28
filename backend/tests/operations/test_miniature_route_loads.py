import json
from hashlib import sha256
from pathlib import Path
from shutil import copyfile
from tempfile import TemporaryDirectory

import pytest

from tools.factory_world.miniature_route_loads import build_route_loads
from app.operations.motion_bindings import FORM_FAMILIES
from tools.qa.coverage import ROOT
from tools.qa.coverage_models import CoverageError


@pytest.fixture(scope='module')
def loads():
    return build_route_loads(ROOT)


def test_every_current_source_connection_retains_identity_and_pending_evidence(loads) -> None:
    inventory = json.loads((ROOT / 'shared/coverage-registry.json').read_bytes())['observed_inventory']
    expected = {row['id']: row for row in inventory['compiled_connections']}

    rows = loads['connections']

    assert len(rows) == 428
    assert rows.keys() == expected.keys()
    for identity, row in rows.items():
        source = expected[identity]
        assert (row['connection_id'], row['product_id'], row['ordinal']) == (identity, source['product_id'], source['ordinal'])
        assert row['status'] == 'PENDING'
        assert row['lifted_gross_kg'] is None
        assert row['support_reaction_kg'] is None
        assert row['pending_reasons']


def test_lf_caster_keeps_recipe_fixture_socket_and_fleet_quantities_distinct(loads) -> None:
    rows = [row for row in loads['connections'].values()
            if row['from_equipment_id'] == 'LF-A' and row['to_equipment_id'].startswith('CAST-')]

    assert len(rows) == 13
    for row in rows:
        assert (row['planned_net_per_piece_kg'], row['piece_count']) == (20000, 1)
        by_kind = {kind: [rating for rating in row['ratings'] if rating['kind'] == kind]
                   for kind in ('source_fixture_net_kg', 'source_socket_limit_kg', 'fleet_payload_limit_kg', 'equipment_process_limit_kg')}
        assert {rating['value_kg'] for rating in by_kind['source_fixture_net_kg']} == {100000}
        assert {rating['value_kg'] for rating in by_kind['source_socket_limit_kg']} == {60000}
        assert {rating['owner_id'] for rating in by_kind['fleet_payload_limit_kg']} == {'LADLE-A'}
        assert {rating['value_kg'] for rating in by_kind['fleet_payload_limit_kg']} == {25000}
        assert {rating['value_kg'] for rating in by_kind['equipment_process_limit_kg']} == {25000}
        assert row['lifted_gross_kg'] is None


@pytest.mark.parametrize(('product', 'expected'), [('ti-hr', 12000), ('ti-cr', 12000), ('slab', 20000)])
def test_receipt_uses_current_recipe_initial_net_mass(loads, product: str, expected: int) -> None:
    row = loads['connections'][f'connection:{product}:001']

    assert row['planned_net_per_piece_kg'] == expected
    assert row['piece_count'] == 1
    assert row['mass_basis'] == 'recipe_initial'


@pytest.mark.parametrize(('product', 'from_equipment', 'expected'), [
    ('gi', 'CS-GI-05', 20200), ('gi', 'CS-GI-06', 20100),
    ('eg', 'CS-EG-03', 19900), ('eg', 'CS-EG-05', 20100),
    ('ga', 'CS-HR-07', 20000),
])
def test_connection_mass_applies_only_its_own_recipe_addition_and_loss(loads, product: str, from_equipment: str, expected: int) -> None:
    row = next(row for row in loads['connections'].values()
               if row['product_id'] == product and row['from_equipment_id'] == from_equipment)

    assert row['planned_net_per_piece_kg'] == expected
    assert row['piece_count'] == 1


@pytest.mark.parametrize(('product', 'split_equipment', 'expected'), [
    ('plate', 'CS-PLATE-06', 9950), ('ti-sheet', 'TI-SHEET-09', 5950),
])
def test_split_children_remain_two_individual_parcels_through_dispatch(loads, product: str, split_equipment: str, expected: int) -> None:
    row = next(row for row in loads['connections'].values()
               if row['product_id'] == product and row['from_equipment_id'] == split_equipment)
    dispatch = next(row for row in loads['connections'].values()
                    if row['product_id'] == product and row['to_equipment_id'] == 'CUSTOMER')

    for selected in (row, dispatch):
        assert (selected['planned_net_per_piece_kg'], selected['piece_count']) == (expected, 2)
        assert [parcel['net_kg'] for parcel in selected['parcels']] == [expected, expected]
        assert len({parcel['id'] for parcel in selected['parcels']}) == 2


def test_final_parcel_masses_match_independently_authored_route_matrix(loads) -> None:
    expected = json.loads((ROOT / 'tests/fixtures/operations_route_expectations.json').read_bytes())['products']

    for product in expected:
        final = next(row for row in loads['connections'].values()
                     if row['product_id'] == product['id'] and row['to_equipment_id'] == 'CUSTOMER')
        assert [parcel['net_kg'] for parcel in final['parcels']] == product['final_units']


def test_socket_ratings_do_not_inherit_unrelated_support_or_caster_output_roles(loads) -> None:
    row = loads['connections']['connection:slab:005']

    sockets = {(rating['owner_id'], rating['socket_id']) for rating in row['ratings']
               if rating['kind'] == 'source_socket_limit_kg'}

    assert sockets == {('LF-A', 'work'), ('LF-A', 'exit'), ('CAST-SLAB', 'entry')}
    assert all(rating['role'] != 'support' for rating in row['ratings'])


@pytest.mark.parametrize(('product', 'from_owner', 'to_owner', 'manifest_path'), [
    ('hr', 'CUT-SLAB', 'CS-HR-02', 'public/assets/steelworks/hot-rolling/manifest.json'),
    ('sts-hr', 'STS-HR-02', 'STS-HR-03', 'public/assets/steelworks/stainless/manifest.json'),
])
def test_exact_machine_identity_exposes_ratings_across_authored_families(loads, product: str, from_owner: str, to_owner: str, manifest_path: str) -> None:
    row = next(row for row in loads['connections'].values()
               if (row['product_id'], row['from_equipment_id'], row['to_equipment_id']) == (product, from_owner, to_owner))

    declarations = [rating for rating in row['ratings']
                    if rating['kind'] == 'source_socket_limit_kg' and rating['owner_id'] == to_owner]

    assert {(rating['socket_id'], rating['value_kg']) for rating in declarations} == {('entry', 60000)}
    assert {reference['path'] for rating in declarations for reference in rating['source_refs']} == {manifest_path}


@pytest.mark.parametrize(('product', 'owner', 'material_form', 'declared_family'), [
    ('hr', 'CS-HR-02', 'HOT_SLAB', 'SLAB'),
    ('hr', 'HSM-A', 'HOT_STRIP', 'STRIP'),
    ('hr', 'CS-HR-06', 'HR_COIL', 'COIL'),
    ('plate', 'CS-PLATE-03', 'HOT_PLATE', 'PLATE'),
])
def test_canonical_family_restores_nominal_rating_for_actual_machine(loads, product: str, owner: str, material_form: str, declared_family: str) -> None:
    row = next(row for row in loads['connections'].values()
               if row['product_id'] == product and row['from_equipment_id'] == owner)

    ratings = [rating for rating in row['ratings'] if rating['kind'] == 'source_socket_limit_kg'
               and rating['owner_id'] == owner and rating['socket_id'] == 'work']

    assert len(ratings) == 1
    rating = ratings[0]
    assert row['parcels'][0]['form'] == material_form
    assert declared_family in rating['forms']
    assert rating['value_kg'] == 60000
    assert rating['form_match']['material_form'] == material_form
    assert rating['form_match']['matched_source_form'] == declared_family
    assert rating['form_match']['canonical_families'] == list(FORM_FAMILIES[material_form])
    assert rating['form_match']['method'] == 'canonical_family'
    assert rating['form_match']['scope'] == 'nominal_rating_lookup_only'
    assert rating['source_binding_status'] == 'NOMINAL_ONLY_RUNTIME_UNVERIFIED'
    assert {ref['path'] for ref in rating['form_match']['source_refs']} == {
        'backend/app/operations/motion_bindings.py', 'backend/app/operations/motion_validation.py'}


def test_literal_match_keeps_exact_material_and_source_form_provenance(loads) -> None:
    row = loads['connections']['connection:slab:005']

    rating = next(rating for rating in row['ratings'] if rating['kind'] == 'source_socket_limit_kg'
                  and rating['owner_id'] == 'LF-A' and rating['socket_id'] == 'work')

    assert rating['form_match']['method'] == 'literal'
    assert rating['form_match']['material_form'] == 'LIQUID_STEEL'
    assert rating['form_match']['matched_source_form'] == 'LIQUID_STEEL'
    assert rating['form_match']['canonical_families'] == ['LIQUID_STEEL']


def test_coil_family_never_invents_strip_compatibility_on_actual_leveler(loads) -> None:
    row = next(row for row in loads['connections'].values()
               if row['product_id'] == 'hr' and row['from_equipment_id'] == 'CS-HR-06')

    sockets = {(rating['owner_id'], rating['socket_id']) for rating in row['ratings']
               if rating['kind'] == 'source_socket_limit_kg'}

    assert row['to_equipment_id'] == 'CS-HR-07'
    assert sockets == {('CS-HR-06', 'work'), ('CS-HR-06', 'exit')}


def test_separate_demo_manifest_never_replaces_selected_scoped_asset_rating(loads) -> None:
    demo_path = 'public/assets/steelworks/manifest.json'
    selected_path = 'public/assets/steelworks/steelmaking/manifest.json'
    demo = json.loads((ROOT / demo_path).read_bytes())
    demo_cut = next(asset for asset in demo['assets'] if asset['variant'] == 'variant:shear:CUT-SLAB')
    demo_gi = next(asset for asset in demo['assets'] if asset['variant'] == 'variant:galvanizing:CS-GI-05')
    row = next(row for row in loads['connections'].values()
               if row['product_id'] == 'hr' and row['from_equipment_id'] == 'CUT-SLAB')

    selected = [rating for rating in row['ratings'] if rating['kind'] == 'source_socket_limit_kg'
                and rating['owner_id'] == 'CUT-SLAB']

    assert {(socket['role'], socket['max_load_kg']) for socket in demo_cut['sockets']
            if socket['role'] in ('work', 'exit')} == {('work', 50000), ('exit', 50000)}
    assert {socket['max_load_kg'] for socket in demo_gi['sockets'] if socket['role'] == 'work'} == {50000}
    assert {(rating['role'], rating['value_kg']) for rating in selected} == {('work', 60000), ('exit', 60000)}
    assert {ref['path'] for rating in selected for ref in rating['source_refs']} == {selected_path}
    assert all(rating.get('source_binding_status') == 'NOMINAL_ONLY_RUNTIME_UNVERIFIED' for rating in selected)
    assert all(ref['path'] != demo_path for connection in loads['connections'].values()
               for rating in connection['ratings'] for ref in rating['source_refs'])


def test_citations_identify_exact_live_bytes_and_socket_nodes(loads) -> None:
    sources = {source['path']: source['sha256'] for source in loads['sources']}
    manifests = {path: json.loads((ROOT / path).read_bytes()) for path in sources if path.endswith('/manifest.json')}
    for path, digest in sources.items():
        assert sha256((ROOT / path).read_bytes()).hexdigest() == digest
    for row in loads['connections'].values():
        for reference in row['source_refs'] + [ref for rating in row['ratings'] for ref in rating['source_refs']]:
            assert reference['sha256'] == sources[reference['path']]
        for rating in row['ratings']:
            if rating['kind'] == 'source_socket_limit_kg':
                for reference in rating['form_match']['source_refs']:
                    assert reference['sha256'] == sources[reference['path']]
                manifest = manifests[rating['source_refs'][0]['path']]
                asset = next(asset for asset in manifest['assets'] if asset['id'] == rating['asset_id']
                             and asset['variant'] == rating['variant_id'])
                socket = next(socket for socket in asset['sockets'] if socket['id'] == rating['socket_id'])
                assert (rating['node_id'], rating['role'], rating['forms'], rating['value_kg']) == (
                    socket['node_id'], socket['role'], socket['forms'], socket['max_load_kg'])
                assert rating['node_id'] in {node['id'] for node in asset['lods'][0]['nodes']}
    assert json.loads(json.dumps(loads)) == loads


def test_source_hash_drift_fails_before_material_projection() -> None:
    registry = json.loads((ROOT / 'shared/coverage-registry.json').read_bytes())
    with TemporaryDirectory(prefix='route-load-source-') as directory:
        temporary_root = Path(directory)
        for relative in ['shared/coverage-registry.json', *[source['path'] for source in registry['observed_inventory']['source_files']]]:
            target = temporary_root / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            copyfile(ROOT / relative, target)
        with (temporary_root / 'backend/app/data/operations_routes.json').open('ab') as stream:
            stream.write(b'\n')

        with pytest.raises(CoverageError, match='source_hash_drift'):
            build_route_loads(temporary_root)
