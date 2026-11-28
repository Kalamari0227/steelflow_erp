import { createRoot } from 'react-dom/client';
import { z } from 'zod';
import { MiniatureComposition } from '../../../src/operations/scene/MiniatureComposition';
import type { StoryboardController } from '../../../src/operations/scene/MiniatureComposition';
import { parseSceneFrame } from '../../../src/operations/sceneFrame';
import { visualTokens } from '../../../src/operations/scene/visualTokens';
import { woundStrip } from '../hot-rolling/material';
import proofText from './storyboard-proof.json?raw';
import './storyboard.css';

declare const __STORYBOARD_FRAME_SHA__: string;
declare const __STORYBOARD_SOURCE_SHA__: string;
declare global {
  interface Window { miniatureStoryboard?: StoryboardController }
}
const proofShape = z.object({
  owner_id: z.literal('CS-HR-06'), wrap_fraction: z.number().min(0).max(1),
  material_local_position_m: z.tuple([z.number(), z.number(), z.number()]),
  assets: z.array(z.object({ entity_id: z.string(), asset_id: z.string(), source_hash: z.string() })).length(3),
  source_files: z.record(z.string(), z.string()),
});
const hex = async (bytes: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes).buffer))]
  .map(value => value.toString(16).padStart(2, '0')).join('');

export async function startStoryboard() {
  document.body.className = 'storyboard-page';
  document.body.innerHTML = '<header class="storyboard-header"><strong>SteelFlow 3D</strong><span>열연 소재 추적</span></header><p class="storyboard-notice">사전 검증 장면 · 전체 운영 실행 아님</p><main id="storyboard-root"></main><footer id="storyboard-fingerprint"></footer><p id="error" role="alert"></p>';
  for (const [name, value] of Object.entries(visualTokens.palette)) document.body.style.setProperty('--story-' + name, value);
  document.body.style.setProperty('--story-font', visualTokens.typography.family);
  const response = await fetch('/miniature/storyboard-frame', { cache: 'no-store' });
  if (!response.ok) throw new Error('Static storyboard frame unavailable');
  const raw = new Uint8Array(await response.arrayBuffer()), frameHash = await hex(raw);
  if (frameHash !== __STORYBOARD_FRAME_SHA__) throw new Error('Storyboard frame source changed');
  const proof = proofShape.parse(JSON.parse(proofText)), frame = parseSceneFrame(raw);
  if (frame.world.run.bundle_hash !== await hex(new TextEncoder().encode(proofText))) throw new Error('Storyboard proof differs');
  const manifestPath = 'public/assets/steelworks/hot-rolling/manifest.json';
  const manifestResponse = await fetch('/assets/steelworks/hot-rolling/manifest.json');
  if (!manifestResponse.ok) throw new Error('Actual HR manifest unavailable');
  const manifestBytes = new Uint8Array(await manifestResponse.arrayBuffer());
  if (await hex(manifestBytes) !== proof.source_files[manifestPath]) throw new Error('Actual HR manifest changed');
  for (const asset of proof.assets) {
    const binding = frame.asset_bindings.find(value => value.entity_id === asset.entity_id);
    if (!binding || binding.source_hash !== asset.source_hash) throw new Error('Storyboard asset identity differs');
  }
  const material = frame.world.materials[0];
  if (!material || material.dimensions.length_mm !== 4000 || material.dimensions.width_mm !== 1200 || material.dimensions.thickness_mm !== 12) throw new Error('Static strip dimensions differ');
  const geometry = woundStrip(proof.wrap_fraction, material.dimensions.width_mm / 1000, material.dimensions.thickness_mm / 1000);
  const params = new URLSearchParams(location.search), capture = params.get('capture');
  if (!capture || !params.get('qa-attempt')) throw new Error('Owned capture identity required');
  const footer = document.getElementById('storyboard-fingerprint');
  if (!footer) throw new Error('Storyboard fingerprint missing');
  footer.textContent = `Step 0 · ${capture} · ${frameHash.slice(0, 12)} · ${__STORYBOARD_SOURCE_SHA__.slice(0, 12)}`;
  const host = document.getElementById('storyboard-root');
  if (!host) throw new Error('Storyboard root missing');
  const root = createRoot(host);
  root.render(<MiniatureComposition frame={frame} frameHash={frameHash} sourceHash={__STORYBOARD_SOURCE_SHA__}
    manifest={new TextDecoder().decode(manifestBytes)} assets={proof.assets} geometry={geometry}
    materialPosition={proof.material_local_position_m} onReady={controller => { window.miniatureStoryboard = controller; }} />);
  addEventListener('pagehide', () => { root.unmount(); delete window.miniatureStoryboard; }, { once: true });
}
