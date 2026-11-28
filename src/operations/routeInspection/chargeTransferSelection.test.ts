import { describe, expect, it } from 'vitest';
import source from '../../../shared/miniature-route-topology.json';
import { inspectionSearch, parseInspectionSearch, parseRouteTopology } from './routeTopology';
import { chargeTransferLegs, chargeTransferSelection } from './chargeTransferSelection';

const data = parseRouteTopology(source);
describe('source-linked charge transfer preset', () => {
  it('resolves all thirteen original product connections and their twenty-six process/raw-sea branches', () => {
    const eligible = data.routes.filter(route => chargeTransferLegs(data, route).length);
    expect(eligible).toHaveLength(13);
    expect(eligible.flatMap(route => chargeTransferLegs(data, route))).toHaveLength(26);
    for (const route of eligible) for (const leg of chargeTransferLegs(data, route)) {
      const selection = chargeTransferSelection(data, { routeId: route.id, transitionId: leg.id, stageId: '', view: 'factory' });
      if (!selection) throw new Error('실제 원료 제품의 설계 프리셋이 필요합니다.');
      expect(selection.transitionId).toBe(leg.id);
      expect(selection.routeId).toBe(route.id);
      expect(selection.preset).toBe('charge-transfer');
      expect(parseInspectionSearch(inspectionSearch(selection))).toEqual(selection);
    }
  });
  it('keeps ordinary inspection URLs and native CHARGE states outside the new preset', () => {
    const ordinary = parseInspectionSearch('?inspect=routes&route=ROUTE-hr&leg=hr%3Aprocess%3Atransition%3A000&scope=focus&charge=open');
    expect(ordinary.chargeView).toBe('open');
    expect(ordinary.preset).toBeUndefined();
    expect(parseInspectionSearch('?inspect=routes&preset=unqualified-other').preset).toBeUndefined();
  });
  it('refuses foreign source IDs, empty or wrong-mode carriage and unregistered branches', () => {
    const original = data.routes.find(route => route.product_id === 'slab');
    if (!original) throw new Error('실제 슬래브 원본 경로가 필요합니다.');
    const foreign = structuredClone(original), wrongMode = structuredClone(original), extra = structuredClone(original), rawScope = structuredClone(original);
    const foreignLeg = chargeTransferLegs(data, foreign)[0], wrongLeg = chargeTransferLegs(data, wrongMode)[0], extraLeg = chargeTransferLegs(data, extra)[0], rawLeg = chargeTransferLegs(data, rawScope)[1];
    if (!foreignLeg || !wrongLeg || !extraLeg || !rawLeg) throw new Error('실제 원료 공정·해상 분기가 필요합니다.');
    foreignLeg.source_ids = foreignLeg.source_ids.map(id => id === 'connection:slab:001' ? 'connection:hr:001' : id);
    wrongLeg.mode = 'rail'; wrongLeg.cargo = 'empty_vehicle'; wrongLeg.material_form = null;
    extra.transitions.push({ ...extraLeg, id: 'unregistered:source-row', branch_id: 'unregistered:branch' });
    rawLeg.source_ids = [];
    expect(chargeTransferLegs(data, foreign)).toEqual([]);
    expect(chargeTransferLegs(data, wrongMode)).toEqual([]);
    expect(chargeTransferLegs(data, extra).map(leg => leg.id)).toEqual(chargeTransferLegs(data, original).map(leg => leg.id));
    expect(chargeTransferLegs(data, rawScope)).toHaveLength(1);
  });
  it('refuses an explicit unrelated product, leg or branch instead of silently rebinding it', () => {
    const route = data.routes.find(route => route.product_id === 'slab'), unrelated = data.routes.find(route => !chargeTransferLegs(data, route).length);
    if (!route || !unrelated) throw new Error('원료 대상·비대상 원본 경로가 필요합니다.');
    const selected = chargeTransferSelection(data, { routeId: route.id, transitionId: '', stageId: '', view: 'factory' });
    if (!selected) throw new Error('원료 프리셋이 필요합니다.');
    const leg = route.transitions.find(leg => !chargeTransferLegs(data, route).includes(leg));
    if (!leg) throw new Error('비대상 공정 구간이 필요합니다.');
    expect(chargeTransferSelection(data, { ...selected, routeId: unrelated.id })).toBeNull();
    expect(chargeTransferSelection(data, { ...selected, transitionId: leg.id })).toBeNull();
    expect(chargeTransferSelection(data, { ...selected, branchId: 'unknown:branch' })).toBeNull();
  });
});
