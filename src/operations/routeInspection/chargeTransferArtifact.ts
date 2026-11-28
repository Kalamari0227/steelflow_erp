import { readTransferArtifact } from './chargeTransferSource';
import type { TransferArtifactText } from './chargeTransferSource';
const designModules = import.meta.glob<string>('../../../shared/miniature-charge-bypass.json', { import: 'default', query: '?raw' });
const baselineModules = import.meta.glob<string>('../../../shared/miniature-route-topology.json', { import: 'default', query: '?raw' });
export function loadTransferArtifact(): Promise<TransferArtifactText> {
  return readTransferArtifact(designModules['../../../shared/miniature-charge-bypass.json'], baselineModules['../../../shared/miniature-route-topology.json']);
}
