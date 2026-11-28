import { chargeTransferSelection } from './chargeTransferSelection';
import type { InspectionSelection, RouteTopology } from './routeTopology';

export function oreLoaderSelection(data: RouteTopology, selection: InspectionSelection): InspectionSelection | null {
  const source = chargeTransferSelection(data, selection);
  return source ? { ...source, preset: 'ore-loader' } : null;
}
