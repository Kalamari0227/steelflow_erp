import { chargeTransferSelection } from './chargeTransferSelection';
import { oreLoaderSelection } from './oreLoaderSelection';
import type { InspectionSelection, RouteTopology } from './routeTopology';

export function resolveInspectionPreset(data: RouteTopology, selection: InspectionSelection): InspectionSelection {
  switch (selection.preset) {
    case 'charge-transfer': return chargeTransferSelection(data, selection) ?? selection;
    case 'ore-loader': return oreLoaderSelection(data, selection) ?? selection;
    case 'ore-journey': {
      const source = oreLoaderSelection(data, selection);
      return source ? { ...source, preset: 'ore-journey' } : selection;
    }
    case undefined: return selection;
  }
}
