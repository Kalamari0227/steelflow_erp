import { createRoot } from 'react-dom/client';
import { loadCarbonFamilies } from './carbon-bootstrap';
import { CarbonViewer } from './carbon-viewer';
import './carbon.css';

const host = document.getElementById('carbon-root');
if (!host) throw new Error('carbon:missing_dependency: host');
const root = createRoot(host);
async function start() {
  const families = await loadCarbonFamilies(new URLSearchParams(location.search), location.origin);
  root.render(<CarbonViewer families={families} />);
  addEventListener('pagehide', () => { root.unmount(); families.forEach(source => source.registry.dispose()); }, {once:true});
}
void start().catch((error: unknown) => {
  root.render(<main><h1>후보 자산 준비 오류</h1><p role="alert">{error instanceof Error ? error.message : String(error)}</p><span data-testid="carbon-target-triangles">0</span></main>);
});
