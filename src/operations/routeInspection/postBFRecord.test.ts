// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { AnimationMixer, LoopOnce } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { describe, expect, it } from 'vitest';
import { parseRouteTopology } from './routeTopology';
import { loadPostBFRecord, readPostBFRecord } from './postBFRecord';
import { POST_BF_SOURCES, POST_BF_SOURCE_KEYS } from './postBFRecordSources';
import type { PostBFSourceTexts } from './postBFRecord';

const topology = parseRouteTopology(JSON.parse(readFileSync('shared/miniature-route-topology.json', 'utf8')));
const text = (key: keyof PostBFSourceTexts) => readFileSync(POST_BF_SOURCES[key].path, 'utf8');
const texts: PostBFSourceTexts = { stock: text('stock'), operations: text('operations'), recipe: text('recipe'), mechanics: text('mechanics'), upstream: text('upstream'), manifest: text('manifest'), layout: text('layout'), transport: text('transport'), travel: text('travel'), replay: text('replay') };

describe('post-BF source binding used by the shipped preview', () => {
  it('loads the selected product through real raw loaders and preserves logical custody without physical travel', async () => {
    const record = await loadPostBFRecord(topology, 'slab');
    expect(record).toMatchObject({ product_id: 'slab', branch_id: 'slab:process', conversion: { input_form: 'ORE', output_form: 'HOT_METAL', erp_duration_ms: 6000, erp_duration_s: 6, simulation_duration_ticks: null, sample_mass_kg: null, sample_geometry_conversion_proven: false }, handoff: { transition_id: 'slab:process:transition:002', mode: 'hot_metal', profile_id: 'torpedo', physical_admission: 'PENDING', path_admitted: false, physical_travel_m: 0 }, custody: { authority: 'source_demonstration', live_execution: false, material_version_id: null, transfer_id: null, capacity_kg: 25000, travel_duration_ms: 3000 } });
    expect(record?.custody.phases).toEqual([
      { status: 'WAITING', location_id: 'OPS-BF-A-BUFFER', custodian_id: 'BF-A', duration_ms: null, event_type: null },
      { status: 'LOADING', location_id: 'OPS-CRANE-BF-A-HOOK', custodian_id: 'CRANE-BF-A', duration_ms: 1000, event_type: 'TRANSFER_LOADING' },
      { status: 'IN_TRANSIT', location_id: 'OPS-TORPEDO-A-CARGO', custodian_id: 'TORPEDO-A', duration_ms: 3000, event_type: 'TRANSFER_DEPARTED' },
      { status: 'UNLOADING', location_id: 'OPS-CRANE-BOF-A-HOOK', custodian_id: 'CRANE-BOF-A', duration_ms: 1000, event_type: 'TRANSFER_UNLOADING' },
      { status: 'ARRIVED', location_id: 'OPS-BOF-A-ENTRY', custodian_id: 'BOF-A', duration_ms: null, event_type: 'TRANSFER_ARRIVED' },
    ]);
    expect(record?.custody.schematic_path_length).toBeCloseTo(18.8, 9);
  });

  it('binds all thirteen carbon products to their own process branch and excludes seven non-BF products', async () => {
    const applicable: string[] = [], excluded: string[] = [];
    for (const route of topology.routes) {
      const record = await readPostBFRecord(topology, route.product_id, texts);
      if (record) {
        applicable.push(route.product_id);
        expect(record.route_id).toBe(route.id);
        expect(record.handoff.source_ids).toContain(`connection:${route.product_id}:003`);
        expect(record.branch_id).toBe(`${route.product_id}:process`);
      } else excluded.push(route.product_id);
    }
    expect(applicable).toEqual(['slab', 'bloom', 'billet', 'hr', 'plate', 'wire', 'cr', 'gi', 'ga', 'hgi', 'eg', 'go', 'ngo']);
    expect(excluded).toEqual(['sts-hr', 'sts-cr', 'sts-plate', 'ti-hr', 'ti-cr', 'ti-sheet', 'ti-plate']);
  });

  it.each(POST_BF_SOURCE_KEYS)('rejects stale %s bytes before exposing process or custody data', async key => {
    await expect(readPostBFRecord(topology, 'slab', { ...texts, [key]: texts[key] + '\n' })).rejects.toMatchObject({ code: 'invalid', reference: `post-BF ${key} SHA-256` });
  });

  it('rejects a missing source even for a nonapplicable route', async () => {
    const missing = { ...texts };
    Reflect.deleteProperty(missing, 'upstream');
    await expect(readPostBFRecord(topology, 'sts-hr', missing)).rejects.toMatchObject({ code: 'missing' });
  });

  it.each(['stage-missing', 'stage-input', 'stage-output', 'stage-role', 'branch', 'branch-membership', 'source', 'form', 'mode', 'profile', 'connected', 'port', 'edge', 'gap', 'pose', 'route-source'] as const)('rejects wrong %s on the selected source-bound route', async kind => {
    const changed = structuredClone(topology), route = changed.routes.find(row => row.product_id === 'slab');
    const stage = route?.stages.find(row => row.equipment_id === 'BF-A'), leg = route?.transitions.find(row => row.id === 'slab:process:transition:002'), branch = route?.branches.find(row => row.id === 'slab:process'), owner = changed.owners.find(row => row.id === 'BF-A');
    if (!route || !stage || !leg || !branch || !owner) throw new Error('actual BF fixture required');
    switch (kind) {
      case 'stage-missing': route.stages = route.stages.filter(row => row !== stage); break;
      case 'stage-input': stage.input_form = 'SCRAP'; break;
      case 'stage-output': stage.output_form = 'LIQUID_STEEL'; break;
      case 'stage-role': stage.role = 'boundary'; break;
      case 'branch': leg.branch_id = 'slab:raw-sea'; break;
      case 'branch-membership': branch.transition_ids = []; break;
      case 'source': leg.source_ids = ['connection:hr:003', 'PATH-BF-A--BOF-A']; break;
      case 'form': leg.material_form = 'ORE'; break;
      case 'mode': leg.mode = 'rail'; break;
      case 'profile': leg.profile_id = 'ladle-car'; break;
      case 'connected': leg.status = 'connected'; break;
      case 'port': leg.to_port_id = 'v2:p:BOF-A:work'; break;
      case 'edge': leg.edge_ids = ['fabricated:BF-BOF']; break;
      case 'gap': leg.gaps = []; break;
      case 'pose': owner.position_m[0] += 1; break;
      case 'route-source': route.source_route_id = 'ROUTE-hr'; break;
      default: { const exhaustive: never = kind; throw new Error(String(exhaustive)); }
    }
    await expect(readPostBFRecord(changed, 'slab', texts)).rejects.toMatchObject({ code: 'invalid' });
  });

  it('rejects unknown products and removed applicable routes instead of manufacturing a fallback', async () => {
    await expect(readPostBFRecord(topology, 'unknown', texts)).rejects.toMatchObject({ code: 'invalid' });
    const changed = structuredClone(topology);
    changed.routes = changed.routes.filter(row => row.product_id !== 'slab');
    await expect(readPostBFRecord(changed, 'slab', texts)).rejects.toMatchObject({ code: 'invalid' });
  });

  it.each(['foreign-source', 'foreign-gap-owner', 'duplicate-gap', 'missing-pending', 'foreign-product-scope', 'duplicate-source', 'invented-source', 'missing-source-scope', 'wrong-gap-kind', 'invented-gap', 'cross-product-gap', 'missing-pending-check', 'duplicate-pending-check', 'invented-pending-check', 'object-pending-check', 'foreign-stage-source', 'duplicate-stage-source', 'foreign-branch-source'] as const)('rejects %s provenance instead of echoing an unverified admission explanation', async kind => {
    const changed = structuredClone(topology), route = changed.routes.find(row => row.product_id === 'slab');
    const leg = route?.transitions.find(row => row.id === 'slab:process:transition:002'), stage = route?.stages.find(row => row.id === 'slab:cs-bf'), branch = route?.branches.find(row => row.id === 'slab:process');
    const firstGap = leg?.gaps[0];
    if (!route || !leg || !stage || !branch || !firstGap) throw new Error('actual provenance fixture required');
    switch (kind) {
      case 'foreign-source': leg.source_ids.push('connection:hr:003'); break;
      case 'foreign-gap-owner': leg.gaps = leg.gaps.map(row => ({ ...row, reference: 'other:warehouse' })); break;
      case 'duplicate-gap': leg.gaps[1] = { ...firstGap }; break;
      case 'missing-pending': leg.pending_checks = []; break;
      case 'foreign-product-scope': leg.source_ids = leg.source_ids.map(id => id === 'scope:product:slab' ? 'scope:product:hr' : id); break;
      case 'duplicate-source': leg.source_ids.push('connection:slab:003'); break;
      case 'invented-source': leg.source_ids[3] = 'invented:source'; break;
      case 'missing-source-scope': leg.source_ids = leg.source_ids.filter(id => id !== 'scope:internal:move'); break;
      case 'wrong-gap-kind': firstGap.code = 'hardware_contact_pending'; break;
      case 'invented-gap': firstGap.reference = 'slab:invented'; break;
      case 'cross-product-gap': firstGap.reference = 'hr:cs-bf->hr:cs-bof'; break;
      case 'missing-pending-check': leg.pending_checks = leg.pending_checks.filter(id => id !== 'rated_load'); break;
      case 'duplicate-pending-check': leg.pending_checks[1] = 'source_hardware_contact'; break;
      case 'invented-pending-check': leg.pending_checks[1] = 'invented:pending'; break;
      case 'object-pending-check': leg.pending_checks[1] = { code: 'rated_load' }; break;
      case 'foreign-stage-source': stage.source_ids.push('step:hr:cs-bf'); break;
      case 'duplicate-stage-source': stage.source_ids.push('cs-bf'); break;
      case 'foreign-branch-source': branch.source_ids.push('ROUTE-hr'); break;
      default: { const exhaustive: never = kind; throw new Error(String(exhaustive)); }
    }
    await expect(readPostBFRecord(changed, 'slab', texts)).rejects.toMatchObject({ code: 'invalid' });
  });

  it('accepts reordered canonical provenance sets for a different selected product and retains every pending check', async () => {
    const changed = structuredClone(topology), route = changed.routes.find(row => row.product_id === 'hr');
    const leg = route?.transitions.find(row => row.id === 'hr:process:transition:002');
    if (!route || !leg) throw new Error('actual hr provenance required');
    leg.source_ids.reverse(); leg.gaps.reverse(); leg.pending_checks.reverse();
    for (const stage of route.stages.filter(row => row.equipment_id === 'BF-A' || row.equipment_id === 'BOF-A')) stage.source_ids.reverse();
    const record = await readPostBFRecord(changed, 'hr', texts);
    expect(record?.handoff.source_ids).toEqual(['scope:internal:move', 'scope:product:hr', 'PATH-BF-A--BOF-A', 'connection:hr:003']);
    expect(record?.handoff.missing_port_gaps.map(row => [row.code, row.reference])).toEqual([['missing_port', 'hr:cs-bof'], ['missing_port', 'hr:cs-bf'], ['missing_port', 'hr:cs-bf->hr:cs-bof']]);
    expect(record?.handoff.pending_checks).toEqual(['source_hardware_contact', 'rated_load', 'clearance', 'dynamic_reservation']);
  });

  it('exposes actual isolated ledger references for the selected product without issuing live material or transfer IDs', async () => {
    const record = await loadPostBFRecord(topology, 'slab');
    expect(record?.replay).toMatchObject({ authority: 'isolated_scheduler_fixture', live_execution: false, physical_path_admitted: false, run_id: 'OPS-RUN-a52f15ae0178403ea80b47b2b5e3d2d3', evidence_sha256: 'a9cca8e90ea9523728b625a61628e24688b6db522bc85959fe143cdc517247bc' });
    const units = record?.replay.units;
    expect(units).toHaveLength(1);
    expect(units?.[0]).toMatchObject({ product_id: 'slab', material_id: 'MAT-slab-01', input_version_id: 'MAT-slab-01:V02', hot_metal_version_id: 'MAT-slab-01:V03', bof_output_version_id: 'MAT-slab-01:V04', transfer_id: 'TR-PROC-MAT-slab-01-slab:cs-bof-PATH-BF-A--BOF-A', dispatch_wait_ms: 23000, bof_wait_ms: 3000 });
    expect(units?.[0]?.events.map(row => [row.event_type, row.at_ms])).toEqual([
      ['PROCESS_STARTED', 86000], ['PROCESS_COMPLETED', 92000], ['MATERIAL_TRANSFORMED', 92000], ['TRANSFER_STARTED', 115000], ['TRANSFER_LOADING', 115000], ['TRANSFER_DEPARTED', 116000], ['TRANSFER_UNLOADING', 119000], ['TRANSFER_ARRIVED', 120000], ['PROCESS_STARTED', 123000], ['PROCESS_COMPLETED', 129000], ['MATERIAL_TRANSFORMED', 129000],
    ]);
    expect(record?.custody.material_version_id).toBeNull();
    expect(record?.custody.transfer_id).toBeNull();
    const ga = await loadPostBFRecord(topology, 'ga');
    expect(ga?.replay.units.map(row => row.material_id)).toEqual(['MAT-ga-01', 'MAT-ga-02', 'MAT-ga-03']);
  });

  it('binds native GLB bytes and samples only the actual tap drill while its runner remains static', async () => {
    const record = await readPostBFRecord(topology, 'slab', texts);
    if (!record) throw new Error('actual BF source required');
    for (const asset of [record.bf, record.bof]) {
      const bytes = readFileSync(asset.path);
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(asset.sha256);
      const gltf = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
      expect(asset.scale).toEqual([1, 1, 1]);
      expect(asset.position_m).toEqual(asset.owner_id === 'BF-A' ? [115, 0, 10] : [178, 0, 10]);
      for (const contact of asset.contacts) expect(gltf.scene.getObjectByName(contact.node_id)?.name).toBe(contact.node_id);
      if (asset.owner_id === 'BF-A') {
        const tap = gltf.scene.getObjectByName(record.discharge.node_id), runner = gltf.scene.getObjectByName('tap_race'), clip = gltf.animations.find(row => row.name === record.discharge.clip_name);
        if (!tap || !runner || !clip) throw new Error('native BF drill and runner required');
        const mixer = new AnimationMixer(gltf.scene), runnerPosition = runner.position.toArray();
        const action = mixer.clipAction(clip);
        action.setLoop(LoopOnce, 1); action.clampWhenFinished = true; action.play(); mixer.setTime(0);
        const closed = tap.quaternion.clone();
        mixer.setTime(1.5);
        expect(tap.quaternion.angleTo(closed)).toBeCloseTo(.55, 5);
        expect(runner.position.toArray()).toEqual(runnerPosition);
        mixer.setTime(3);
        expect(tap.quaternion.angleTo(closed)).toBeCloseTo(1.1, 5);
        expect(record.discharge.source_owns_material).toBe(false);
        expect(record.bf.contacts.find(row => row.id === 'exit')?.forms).toEqual(['LIQUID_IRON']);
        mixer.stopAllAction(); mixer.uncacheRoot(gltf.scene);
      }
    }
  });
});
