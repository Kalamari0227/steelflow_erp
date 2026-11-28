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
import { lfTundishTestFixture } from './lfTundishTestFixture';
import { lfTundishBindingKey } from './lfTundishBinding';
import { advanceLfTundish, confirmLfTundish, initialLfTundishState, pauseLfTundish, startLfTundish } from './lfTundishState';
import type { LfTundishState } from './lfTundishState';
import { initialLfRefiningState } from './lfRefiningState';
import { TorpedoBofControls } from './TorpedoBofControls';
import { BFTappingControls } from './BFTappingControls';

vi.mock('three', async () => ({ ...await vi.importActual<typeof import('three')>('three'), WebGLRenderer: class { constructor() { throw new Error('DOM test WebGL boundary'); } } }));
afterEach(cleanup);
const ignore = () => undefined;

it('renders live tundish caption in the normal viewport through partial, paused, final, source and reset states', async () => {
  const artifact = await readOreLoaderArtifact(async () => readFileSync('shared/miniature-ore-loader.json', 'utf8'), async () => readFileSync('shared/miniature-route-topology.json', 'utf8'), async () => readFileSync('shared/miniature-charge-bypass.json', 'utf8'));
  const plan = await compileFullOreMotion(artifact), record = oreLoaderRecord(artifact), handoff = await readOreHandoffRecord(plan.topology, 'slab', { upstream: readFileSync('assets/source/steelmaking/upstream.py', 'utf8'), mechanics: readFileSync('assets/source/steelmaking/mechanics.json', 'utf8'), manifest: readFileSync('public/assets/steelworks/steelmaking/manifest.json', 'utf8') }), f = await lfTundishTestFixture();
  const ready = initialLfTundishState(lfTundishBindingKey(f.transfer.receipt), 40), running = startLfTundish(ready, true), tapping = advanceBFTapping(setBFTappingTap(advanceBFTapping(startBFTapping(initialBFTappingState(), true), 8), true), 100);
  const props = (state: LfTundishState, focused = true, view: 'follow' | 'source' = 'follow'): ComponentProps<typeof OreJourneyViewport> => ({ plan, record, handoff, state: initialFullOreState(), bfState: { ...initialBFTransferState(), status: 'finished' }, postBFState: initialPostBFState(), postBFRecord: null, tappingState: tapping, tappingView: 'overview', torpedo: { state: f.returned, view: 'discharge', process: { state: f.received, view: 'design', firstLadleLf: { state: f.lfState, view: 'dock', focused: true, refining: { state: f.refined, view: 'sample', focused: false, tundish: { state, focused, view } } } } }, speed: 60, view: 'follow', stageLabel: '선행 BF 장입', statusLabel: 'BF 착지 완료', onReady: ignore, onBFReady: ignore, onPostBFReady: ignore, onTappingReady: ignore, onTappingBinding: ignore, onTorpedoReady: ignore, onTorpedoBinding: ignore, tappingControls: null, onTrack: ignore });
  const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView'); Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: ignore });
  try {
    const ui = render(<OreJourneyViewport {...props(advanceLfTundish(running, 25))} />), caption = document.querySelector('.ore-journey-caption'); if (!(caption instanceof HTMLElement)) throw new Error('Normal viewport caption required');
    expect(within(caption).getByText('새 상부 레일로 원본 CAST까지 운반')).toBeInTheDocument();
    expect(caption).toHaveTextContent('현재 LF 0.000mL'); expect(caption).toHaveTextContent('운반 래들 8.000mL'); expect(caption).not.toHaveTextContent('LF-A 신규 받침 안착 확인');
    const partial = pauseLfTundish(advanceLfTundish(running, 48)); ui.rerender(<OreJourneyViewport {...props(partial)} />);
    expect(caption).toHaveTextContent('일시정지'); expect(caption).toHaveTextContent('열린 입술 위로 넘겨 실제 턴디시에 주입'); expect(caption).toHaveTextContent('운반 래들 4.000mL');
    const q = JSON.parse(caption.dataset.lfTundishVolumes ?? '{}'); expect(q.air).toBeGreaterThan(0); expect(q.tundish).toBeGreaterThan(0); expect(q.ladle + q.air + q.tundish).toBeCloseTo(8e-6, 12);
    ui.rerender(<OreJourneyViewport {...props(partial, true, 'source')} />); expect(caption).toHaveTextContent('원본 CAST-SLAB 비교'); expect(caption).toHaveTextContent('운반 래들 4.000mL');
    const pending = advanceLfTundish(running, 1000), done = confirmLfTundish(pending, { bindingKey: pending.bindingKey, epoch: pending.epoch, received: true });
    ui.rerender(<OreJourneyViewport {...props(done)} />); expect(caption).toHaveTextContent('원본 턴디시 바닥에 같은 8mL 전량 수신'); expect(caption).toHaveTextContent('원본 턴디시 8.000mL'); expect(caption).toHaveTextContent('입술/낙하 0.000mL');
    ui.rerender(<OreJourneyViewport {...props(done, false)} />); expect(caption).toHaveTextContent('선행 이력'); expect(caption).toHaveTextContent('원본 턴디시 8.000mL'); expect(caption).not.toHaveTextContent('동일 래들·8mL LIQUID_STEEL');
    ui.rerender(<OreJourneyViewport {...props(initialLfTundishState(ready.bindingKey, 41))} />); expect(caption).toHaveTextContent('현재 LF 8.000mL'); expect(caption).toHaveTextContent('원본 턴디시 0.000mL');
    const reset = props(initialLfTundishState('', 42), false), lf = reset.torpedo.process?.firstLadleLf; if (!lf) throw new Error('Normal LF snapshot required');
    const upstream = { ...reset, torpedo: { ...reset.torpedo, process: { state: f.received, view: 'design' as const, firstLadleLf: { ...lf, refining: { state: initialLfRefiningState(f.refined.bindingKey, 41), view: 'sample' as const, focused: true, tundish: { state: initialLfTundishState('', 42), view: 'follow' as const, focused: false } } } } } };
    ui.rerender(<OreJourneyViewport {...upstream} />); expect(caption).toHaveTextContent('LF-A 현장 정련 표현 준비'); expect(caption).not.toHaveTextContent('원본 턴디시 바닥에 같은 8mL 전량 수신');
    expect(screen.queryByTestId('lf-tundish-error')).toBeNull();
  } finally { cleanup(); f.cleanup(); if (scroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll); else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView'); }
});

it('labels prior BOF receipt and BF quantity panels as history rather than current inventory, then restores current context', async () => {
  const f = await lfTundishTestFixture(), state = advanceBFTapping(setBFTappingTap(advanceBFTapping(startBFTapping(initialBFTappingState(), true), 8), true), 100);
  const player: ComponentProps<typeof TorpedoBofControls>['player'] = { state: f.returned, view: 'discharge', binding: f.transport.binding, ready: true, canReset: true, error: '', onReady: ignore, onBinding: ignore, start: ignore, pause: ignore, toggleGate: ignore, reset: ignore, selectView: ignore };
  const panels = (history: boolean) => <><TorpedoBofControls player={player} receipt={1} detail="pool" onDetail={ignore} history={history} /><BFTappingControls state={state} view="overview" ready upstreamFinished error="" binding={null} onStart={ignore} onPause={ignore} onReset={ignore} onTap={ignore} onView={ignore} history={history} /></>;
  try {
    const ui = render(panels(true)), torpedo = screen.getByTestId('torpedo-bof-quantities'), bf = screen.getByTestId('bf-tapping-quantities');
    expect(torpedo).toHaveAttribute('data-quantity-context', 'history'); expect(torpedo).toHaveTextContent('당시 BOF 수신 100.00%'); expect(torpedo).not.toHaveTextContent('BOF 내부 100.00%'); expect(bf).toHaveTextContent('선행 출선 이력');
    expect(screen.queryByText('실제 원본 BOF 내부 바닥의 같은 시료를 근접 관찰합니다.')).toBeNull();
    ui.rerender(panels(false)); expect(torpedo).toHaveAttribute('data-quantity-context', 'current'); expect(torpedo).toHaveTextContent('BOF 내부 100.00%'); expect(torpedo).not.toHaveTextContent('당시 BOF 수신'); expect(bf).not.toHaveTextContent('선행 출선 이력');
  } finally { cleanup(); f.cleanup(); }
});
