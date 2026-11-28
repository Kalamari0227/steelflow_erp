import { describe, expect, it } from 'vitest';
import topology from '../../../shared/miniature-route-topology.json';
import { parseInspectionSearch, inspectionSearch, parseRouteTopology } from './routeTopology';
import { chargeTransferLegs } from './chargeTransferSelection';
import { oreLoaderSelection } from './oreLoaderSelection';
import { resolveInspectionPreset } from './inspectionPreset';

const data = parseRouteTopology(topology);
describe('original ORE first-belt preset selection', () => {
  it('preserves all26 actual process/sea occurrences through normal URL restore without entering CHARGE preview', () => {
    const selected = data.routes.flatMap(route => chargeTransferLegs(data, route).map(leg => {
      const input = { routeId: route.id, stageId: '', transitionId: leg.id, branchId: leg.branch_id, view: 'focus', preset: 'ore-loader' } as const;
      const restored = resolveInspectionPreset(data, parseInspectionSearch(inspectionSearch(input)));
      expect(restored).toEqual(input);
      return restored;
    }));
    expect(selected).toHaveLength(26);
  });
  it.each([
    '?inspect=routes&preset=ore-loader&route=ROUTE-sts-cr',
    '?inspect=routes&preset=ore-loader&route=ROUTE-slab&leg=hr:process:transition:000',
    '?inspect=routes&preset=ore-loader&route=ROUTE-slab&branch=slab:dispatch:road',
    '?inspect=routes&preset=ore-loader&route=ROUTE-slab&stage=unknown',
  ])('refuses explicit unrelated product/branch/stage/leg without silently substituting: %s', search => {
    const input = parseInspectionSearch(search);
    expect(oreLoaderSelection(data, input)).toBeNull();
    expect(resolveInspectionPreset(data, input)).toEqual(input);
  });
  it('uses a real default only for a bare preset and preserves ordinary original selections', () => {
    const bare = resolveInspectionPreset(data, parseInspectionSearch('?inspect=routes&preset=ore-loader'));
    expect(bare).toMatchObject({ routeId: 'ROUTE-slab', transitionId: 'slab:process:transition:000', branchId: 'slab:process', preset: 'ore-loader' });
    const native = parseInspectionSearch('?inspect=routes&charge=open&route=ROUTE-slab');
    expect(resolveInspectionPreset(data, native)).toEqual(native);
    expect(resolveInspectionPreset(data, parseInspectionSearch('?inspect=routes&preset=charge-transfer')).preset).toBe('charge-transfer');
  });
});
