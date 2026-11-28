import { readOreLoaderArtifact } from './oreLoaderSource';
const design = import.meta.glob<string>('../../../shared/miniature-ore-loader.json', { import: 'default', query: '?raw' });
const topology = import.meta.glob<string>('../../../shared/miniature-route-topology.json', { import: 'default', query: '?raw' });
const bypass = import.meta.glob<string>('../../../shared/miniature-charge-bypass.json', { import: 'default', query: '?raw' });
export function loadOreLoaderArtifact() {
  return readOreLoaderArtifact(design['../../../shared/miniature-ore-loader.json'], topology['../../../shared/miniature-route-topology.json'], bypass['../../../shared/miniature-charge-bypass.json']);
}
