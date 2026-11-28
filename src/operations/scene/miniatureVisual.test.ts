// @vitest-environment node
import { describe, expect, it } from 'vitest';
import rubric from '../../../shared/miniature-visual-rubric.json';
import coverage from '../../../shared/coverage-registry.json';
import routes from '../../../backend/app/data/operations_routes.json';
import { parseMiniatureVisualRubric, parseVisualTokens, validateMiniatureFraming, visualTokens } from './visualTokens';

const copy = () => structuredClone(rubric);
function framing() {
  return {
    view: 'stage', viewport: { width: 1920, height: 1080 }, safeRect: { x: 16, y: 80, width: 1608, height: 920 },
    occluders: [{ x: 1650, y: 80, width: 250, height: 920 }],
    physicalScale: 1, materialDimensionConversion: 'mm_divided_by_1000',
    confirmed: { run: 'unit-run', revision: 8, sim_ms: 300, bundle: 'a'.repeat(64), source: 'b'.repeat(64) },
    observed: { run: 'unit-run', revision: 8, sim_ms: 300, bundle: 'a'.repeat(64), source: 'b'.repeat(64) },
    targets: [
      { role: 'actor', id: 'stand-01', bounds: { x: 600, y: 400, width: 180, height: 220 }, occluded: false },
      { role: 'material', id: 'material-01', bounds: { x: 720, y: 540, width: 60, height: 12 }, occluded: false },
      { role: 'next_target', id: 'outfeed-01', bounds: { x: 860, y: 450, width: 160, height: 180 }, occluded: false },
    ],
  };
}

describe('all_storyboards_and_tokens / reject_physical_scale_or_missing_rubric (synthetic observations, never pixel approval)', () => {
  it('all_storyboards_and_tokens admits the full route coverage and exposes no visual PASS', () => {
    expect.assertions(4);
    const input = copy();
    const before = JSON.stringify(input);
    const parsed = parseMiniatureVisualRubric(input);
    expect(parsed.storyboards.flatMap(board => board.product_ids).filter((id, i, ids) => ids.indexOf(id) === i).sort())
      .toEqual(routes.recipes.map(route => route.product_id).sort());
    expect(parsed.visual_approval).toBe('pending_task6_actual_pixels');
    expect(parseVisualTokens(visualTokens).world).toEqual(parsed.world);
    expect(JSON.stringify(input)).toBe(before);
  });
  it.each(['overview', 'stage', 'detail'] as const)('all_storyboards_and_tokens accepts %s fit without enlarging material', view => {
    const input = framing();
    input.view = view;
    expect.assertions(1);
    if (view === 'overview') for (const zone of coverage.observed_inventory.stages) input.targets.push({ role: 'zone', id: zone.id, bounds: { x: 100, y: 150, width: 100, height: 100 }, occluded: false });
    if (view === 'overview') input.targets.push({ role: 'selected_marker', id: 'material-01', bounds: { x: 700, y: 500, width: 60, height: 20 }, occluded: false });
    if (view === 'detail') input.targets.push({ role: 'contact', id: 'roll-contact', bounds: { x: 730, y: 535, width: 16, height: 16 }, occluded: false });
    expect(validateMiniatureFraming(input).visual_approval).toBe('pending_task6_actual_pixels');
  });
  it.each(['scale', 'rubric', 'unknown-variant', 'next-target', 'occlusion-policy', 'product', 'duplicate', 'reference', 'false-pass', 'malformed'] as const)
  ('reject_physical_scale_or_missing_rubric rejects %s at the design boundary', fault => {
    expect.assertions(2);
    const input = copy();
    const board = input.storyboards[0];
    if (!board) throw new TypeError('fixture storyboard missing');
    const beat = board.beats[0];
    if (!beat) throw new TypeError('fixture beat missing');
    if (fault === 'scale') input.world.physicalScale = 2;
    if (fault === 'rubric') input.dimensions = input.dimensions.filter(row => row.id !== 'support');
    if (fault === 'unknown-variant') board.variant_ids.push('variant:unregistered');
    if (fault === 'next-target') beat.next_target = '';
    if (fault === 'occlusion-policy') beat.camera.occlusion = 'allow_hidden_next_target';
    if (fault === 'product') for (const row of input.storyboards) row.product_ids = row.product_ids.filter(id => id !== 'ti-sheet');
    if (fault === 'duplicate') input.storyboards.push(structuredClone(board));
    if (fault === 'reference') beat.reference_ids = ['reference:invented'];
    if (fault === 'false-pass') input.visual_approval = 'pass';
    if (fault === 'malformed') Object.assign(input, { runtime_pass: true });
    const before = JSON.stringify(input);
    expect(() => parseMiniatureVisualRubric(input)).toThrow();
    expect(JSON.stringify(input)).toBe(before);
  });
  it.each(['scale', 'hidden-next', 'missing-next', 'out-of-safe-area', 'stale', 'cross-run', 'invalid-viewport', 'false-occlusion', 'panel-overlap'] as const)
  ('reject_physical_scale_or_missing_rubric rejects %s framing before a review can be submitted', fault => {
    expect.assertions(1);
    const input = framing();
    const next = input.targets.find(target => target.role === 'next_target');
    if (!next) throw new TypeError('fixture next target missing');
    if (fault === 'scale') input.physicalScale = 4;
    if (fault === 'hidden-next') next.occluded = true;
    if (fault === 'panel-overlap') input.occluders.push({ ...next.bounds });
    if (fault === 'missing-next') input.targets = input.targets.filter(target => target.role !== 'next_target');
    if (fault === 'out-of-safe-area') next.bounds.x = 1700;
    if (fault === 'stale') input.observed.revision = 7;
    if (fault === 'cross-run') input.observed.run = 'another-run';
    if (fault === 'invalid-viewport') input.viewport.width = 0;
    if (fault === 'false-occlusion') Object.assign(next, { calloutMakesHiddenGeometryVisible: true });
    expect(() => validateMiniatureFraming(input)).toThrow();
  });
});
