import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import corpus from '../../shared/fixtures/scene-frame-v1-cases.json';
import { parseSceneFrame, SceneFrameError } from './sceneFrame';
import { MotionError } from './scene/motion/errors';
import { FactoryWorldShape, factorySnapshotSchema } from './contractsV3';
import { parseFactoryWorld } from './scene/worldContract';

const inputFor = (row: typeof corpus.cases[number]): string | Uint8Array =>
  row.raw_bytes_hex === null ? row.raw : new Uint8Array(Buffer.from(row.raw_bytes_hex, 'hex'));

const happy = corpus.cases.filter(row => row.expected.code === 'ok');
const rejected = corpus.cases.filter(row => row.expected.code !== 'ok');
describe('atomic scene frame wire boundary', () => {
  it.each(happy)('valid_atomic_frame $id roundtrips without changing world3', row => {
    // Given / When
    const frame = parseSceneFrame(inputFor(row));
    const restored = parseSceneFrame(JSON.stringify(frame));
    // Then
    expect(restored).toEqual(frame);
    expect(frame.world.schema_version).toBe(3);
    expect(frame.authorizations).toHaveLength(row.expected.authorizations ?? 0);
    expect(frame.world).not.toHaveProperty('authorizations');
    expect(Object.isFrozen(frame)).toBe(true);
  });
  it.each(rejected)('reject_mixed_revision_or_authority $id atomically', row => {
    // Given / When / Then
    expect(() => parseSceneFrame(inputFor(row))).toThrow(expect.objectContaining({
      code: row.expected.code, reference: row.expected.reference,
    }));
  });
  it('agrees with the actual Python parser on every serialized result and error', () => {
    // Given: execute the installed Python against these exact corpus bytes.
    const script = `import json, sys
from app.operations.scene_frame_contracts import parse_scene_frame, SceneFrameError
from app.operations.motion_types import MotionError
rows=json.load(sys.stdin)['cases']
results=[]
for row in rows:
    try:
        raw=bytes.fromhex(row['raw_bytes_hex']) if row.get('raw_bytes_hex') is not None else row['raw']
        frame=parse_scene_frame(raw)
        results.append({'id':row['id'],'frame':json.loads(frame.model_dump_json())})
    except (SceneFrameError, MotionError) as error:
        results.append({'id':row['id'],'code':error.code,'reference':error.reference})
print(json.dumps(results))`;
    const python = spawnSync('backend/.venv/bin/python', ['-c', script], {
      input: readFileSync('shared/fixtures/scene-frame-v1-cases.json'), encoding: 'utf8',
      env: { ...process.env, PYTHONPATH: 'backend', PYTHONDONTWRITEBYTECODE: '1' },
    });
    // When
    const actual = corpus.cases.map(row => {
      try { return { id: row.id, frame: JSON.parse(JSON.stringify(parseSceneFrame(inputFor(row)))) }; }
      catch (error) {
        if (error instanceof Error && 'code' in error && 'reference' in error) return { id: row.id, code: error.code, reference: error.reference };
        throw error;
      }
    });
    // Then
    expect(python.status, python.stderr).toBe(0);
    expect(JSON.parse(python.stdout)).toEqual(actual);
    const runtime = process.env['TMPDIR'];
    if (runtime === undefined) throw new Error('Managed storage runtime is required');
    writeFileSync(join(runtime, '..', 'evidence', 'scene-codec-parity.json'), JSON.stringify({
      cases: corpus.cases.length, python_exit: python.status, exact_serialized_inputs: true, results: actual,
    }, null, 2));
  });
});


it.each(['unknown_function', 'missing_channel_only'])('retains actual evaluator cause for %s', id => {
  // Given / When
  const row = corpus.cases.find(c => c.id === id);
  if (row === undefined) throw new Error('Shared fixture missing');
  try { parseSceneFrame(inputFor(row)); throw new Error('Expected rejection'); }
  catch (error) {
    // Then: a real evaluator rejection remains inspectable after normalization.
    expect(error).toBeInstanceOf(MotionError);
    if (!(error instanceof MotionError)) throw error;
    expect(error.reference).toBe(row.expected.reference);
    expect(error.cause).toBeInstanceOf(MotionError);
    expect(error.cause).toEqual(expect.objectContaining({ code: 'unknown_function' }));
  }
});

it('retains actual world path in integer lexical failure cause', () => {
  // Given / When
  const row = corpus.cases.find(c => c.id === 'float_elapsed');
  if (row === undefined) throw new Error('Shared fixture missing');
  try { parseSceneFrame(inputFor(row)); throw new Error('Expected rejection'); }
  catch (error) {
    // Then
    expect(error).toBeInstanceOf(SceneFrameError);
    if (!(error instanceof SceneFrameError)) throw error;
    expect(error.cause).toEqual(expect.objectContaining({ code: 'invalid_contract', reference: 'world.run.elapsed_ms' }));
  }
});

it.each(['structural_not_started_no_owner', 'structural_started_no_owner', 'bath_unqualified_authority', 'bath_unqualified_no_authority'])('validates repaired world/layout preconditions independently for %s', id => {
  // Given
  const row = corpus.cases.find(c => c.id === id);
  if (row === undefined) throw new Error('Shared fixture missing');
  const value: unknown = JSON.parse(row.raw);
  if (typeof value !== 'object' || value === null) throw new Error('Frame fixture is an object');
  const world = FactoryWorldShape.parse(Reflect.get(value, 'world'));
  const { kpis: _kpis, ...snapshot } = world;
  // When
  const state = factorySnapshotSchema.parse(snapshot);
  const layout = parseFactoryWorld(Reflect.get(value, 'layout'));
  // Then
  expect(state.run.id).toBe('factory-contract-run');
  expect(layout.units).toBe('m');
});


it.each(['multi_duplicate_parent_before_child', 'multi_duplicate_decoded_parent_before_child', 'full_valid_frame_multiple_duplicates', 'truncated_with_multiple_duplicates'])('retains typed cause and serialized duplicate ordering for %s', id => {
  // Given / When
  const row = corpus.cases.find(c => c.id === id);
  if (row === undefined) throw new Error('Shared fixture missing');
  try { parseSceneFrame(inputFor(row)); throw new Error('Expected rejection'); }
  catch (error) {
    // Then: preserve the original typed JSON/duplicate rejection beneath the frame.
    if (!(error instanceof MotionError)) throw error;
    expect(error.code).toBe(row.expected.code);
    expect(error.reference).toBe(row.expected.reference);
    expect(error.cause).toBeInstanceOf(MotionError);
    expect(error.cause).toEqual(expect.objectContaining({ code: row.expected.code }));
    if (error.code === 'duplicate') expect(error.cause).toEqual(expect.objectContaining({ reference: `duplicate key: ${row.expected.reference}` }));
  }
});
