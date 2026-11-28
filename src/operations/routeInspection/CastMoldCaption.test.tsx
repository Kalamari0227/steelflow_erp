import { cleanup, render, screen, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import type { ComponentProps } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { OreJourneyViewport } from './OreJourneyViewport';
import { compileFullOreMotion } from './fullOreMotion';
import { initialFullOreState } from './fullOreJourney';
import { initialBFTransferState } from './bfTransferPlayback';
import { advanceBFTapping, initialBFTappingState, setBFTappingTap, startBFTapping } from './bfTappingState';
import { initialPostBFState } from './postBFPlayback';
import { readOreLoaderArtifact } from './oreLoaderSource';
import { oreLoaderRecord } from './oreLoaderRecord';
import { readOreHandoffRecord } from './oreHandoffRecord';
import { castMoldFixture } from './castMoldTestFixture';
import { createCastMoldScene } from './castMoldScene';
import { castMoldBindingKey } from './castMoldBinding';
import { advanceCastMold, confirmCastMold, initialCastMoldState, pauseCastMold, startCastMold } from './castMoldState';
import type { CastMoldState, CastMoldView } from './castMoldState';
import { initialLfTundishState } from './lfTundishState';
import { LfTundishControls } from './LfTundishControls';
import { CastMoldControls } from './CastMoldControls';

vi.mock('three', async () => ({ ...await vi.importActual<typeof import('three')>('three'), WebGLRenderer: class { constructor() { throw new Error('DOM test WebGL boundary'); } } }));
afterEach(cleanup);
const ignore = () => undefined, admit = () => true;

it('renders normal canvas and upstream quantity controls from the same current mold ledger, and restores the upstream caption on reset', async () => {
  const artifact = await readOreLoaderArtifact(async () => readFileSync('shared/miniature-ore-loader.json', 'utf8'), async () => readFileSync('shared/miniature-route-topology.json', 'utf8'), async () => readFileSync('shared/miniature-charge-bypass.json', 'utf8'));
  const plan = await compileFullOreMotion(artifact), record = oreLoaderRecord(artifact), handoff = await readOreHandoffRecord(plan.topology, 'slab', { upstream: readFileSync('assets/source/steelmaking/upstream.py', 'utf8'), mechanics: readFileSync('assets/source/steelmaking/mechanics.json', 'utf8'), manifest: readFileSync('public/assets/steelworks/steelmaking/manifest.json', 'utf8') });
  const f = await castMoldFixture(), layer = createCastMoldScene(f.transfer, f.receivedTundish, f.world), key = castMoldBindingKey(layer.receipt), running = startCastMold(initialCastMoldState(key, 11), true), tapping = advanceBFTapping(setBFTappingTap(advanceBFTapping(startBFTapping(initialBFTappingState(), true), 8), true), 100);
  const props = (state: CastMoldState, focused = true, view: CastMoldView = 'section', resetUpstream = false): ComponentProps<typeof OreJourneyViewport> => {
    const castMold = { state, focused, view }, tundishState = resetUpstream ? initialLfTundishState(f.receivedTundish.bindingKey, 12) : f.receivedTundish;
    const player = { state: tundishState, receipt: f.transfer.receipt, ready: true, focused: !focused, view: 'receiver' as const, error: '', start: admit, step: admit, pause: ignore, reset: ignore, leave: ignore, selectView: ignore, onReceipt: ignore, onComplete: ignore };
    return { plan, record, handoff, state: initialFullOreState(), bfState: { ...initialBFTransferState(), status: 'finished' }, postBFState: initialPostBFState(), postBFRecord: null, tappingState: tapping, tappingView: 'overview', torpedo: { state: f.returned, view: 'discharge', process: { state: f.received, view: 'design', firstLadleLf: { state: f.lfState, view: 'dock', focused: true, refining: { state: f.refined, view: 'sample', focused: false, tundish: { state: tundishState, focused: !focused, view: 'receiver', castMold } } } } }, speed: 60, view: 'follow', stageLabel: '선행 BF 장입', statusLabel: 'BF 착지 완료', onReady: ignore, onBFReady: ignore, onPostBFReady: ignore, onTappingReady: ignore, onTappingBinding: ignore, onTorpedoReady: ignore, onTorpedoBinding: ignore, tappingControls: <><LfTundishControls player={player} castMold={castMold} /><CastMoldControls player={{ ...player, state, receipt: layer.receipt, focused, view }} /></>, onTrack: ignore };
  };
  const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView'); Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: ignore });
  try {
    const partial = pauseCastMold(advanceCastMold(running, 11)), ui = render(<OreJourneyViewport {...props(partial)} />), caption = screen.getByTestId('ore-journey-caption');
    expect(caption).toHaveTextContent('표시 단면'); expect(caption).toHaveTextContent('일시정지'); expect(caption).toHaveTextContent('현재 턴디시/피드 4.000mL'); expect(caption).toHaveTextContent('중공 노즐'); expect(caption).toHaveTextContent('원본 몰드'); expect(caption).not.toHaveTextContent('LF-A 신규 받침 안착 확인');
    expect(screen.getByTestId('lf-tundish-quantities')).toHaveTextContent(screen.getByTestId('cast-mold-quantities').textContent ?? ''); expect(within(screen.getByTestId('lf-tundish-controls')).getByRole('heading')).toHaveTextContent('선행 이력');
    const pending = advanceCastMold(running, 1000), done = confirmCastMold(pending, { bindingKey: key, epoch: 11, received: true }); ui.rerender(<OreJourneyViewport {...props(done)} />);
    expect(caption).toHaveTextContent('원본 몰드 내부에 같은 8mL LIQUID_STEEL 전량 수신'); expect(caption).toHaveAttribute('data-caption-owner', 'original_mold'); expect(caption).toHaveTextContent('턴디시/피드 0.000mL'); expect(caption).toHaveTextContent('원본 몰드 8.000mL');
    ui.rerender(<OreJourneyViewport {...props(done, true, 'source')} />); expect(caption).toHaveTextContent('원본 고체 SEN'); expect(caption).toHaveTextContent('원본 몰드 8.000mL');
    ui.rerender(<OreJourneyViewport {...props(done, false)} />); expect(caption).toHaveTextContent('수신 이력'); expect(caption).toHaveTextContent('원본 몰드 8.000mL');
    ui.rerender(<OreJourneyViewport {...props(initialCastMoldState(key, 12))} />); expect(caption).toHaveTextContent('턴디시/피드 8.000mL'); expect(caption).toHaveTextContent('원본 몰드 0.000mL');
    ui.rerender(<OreJourneyViewport {...props(initialCastMoldState('', 13), false, 'section', true)} />); expect(caption).toHaveTextContent('현재 LF 8.000mL'); expect(caption).not.toHaveTextContent('원본 몰드 내부에 같은 8mL');
  } finally { cleanup(); layer.dispose(); f.cleanup(); if (scroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll); else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView'); }
});
