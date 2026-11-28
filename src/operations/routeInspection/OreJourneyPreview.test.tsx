import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { act } from '@testing-library/react';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { webcrypto } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { RouteInspection } from './RouteInspection';
import { inspectionSearch, parseInspectionSearch } from './routeTopology';
import { TransferSourceError } from './chargeTransferSource';
import { readOreLoaderArtifact } from './oreLoaderSource';
import { BF_TRANSFER_CLOSED_STOP_S, BF_TRANSFER_DURATION_S, BF_TRANSFER_END_M, BF_TRANSFER_PHASES } from './bfTransferMotion';
import { bfTransferPhaseLabel } from './BFTransferControls';
import { useBFTapping } from './useBFTapping';
import { useTorpedoBof } from './useTorpedoBof';
import { advanceBFTapping, initialBFTappingState, setBFTappingTap, startBFTapping } from './bfTappingState';

function journeyFrames() {
  let frameId = 0, now = 0, executed = 0, flushes = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++frameId, callback); return frameId; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  // Every queued RAF and functional state update still runs at the original100ms step.
  // Batch only spans without per-frame DOM observations; act flushes effects at each boundary.
  const tick = (count = 1) => act(() => {
    flushes++;
    for (let index = 0; index < count; index++) {
      now += 100; executed++;
      const callbacks = [...frames.values()]; frames.clear();
      callbacks.forEach(callback => callback(now));
    }
  });
  return { frames, tick, counts: () => ({ executed, flushes }) };
}

const loader = vi.hoisted(() => vi.fn());
vi.mock('./oreLoaderArtifact', () => ({ loadOreLoaderArtifact: loader }));
vi.mock('./RouteViewport', () => ({ RouteViewport: () => <div aria-label="기존 경로 장면" /> }));
vi.mock('./OreJourneyViewport', async () => {
  const { useEffect } = await import('react');
  return { OreJourneyViewport: ({ onReady, onBFReady, onPostBFReady, onTappingReady, onTappingBinding, onTorpedoReady, onTorpedoBinding, onBofReceipt, torpedo, tappingState, tappingView, postBFState, postBFRecord, tappingControls, view }: { onReady: (value: boolean) => void; onBFReady: (value: boolean) => void; onPostBFReady: (value: boolean) => void; onTappingReady: (value: boolean) => void; onTappingBinding: (binding: import('./useBFTapping').BFTappingBinding | null) => void; onTorpedoReady: (value: boolean) => void; onTorpedoBinding: (binding: import('./torpedoBofScene').TorpedoBofBinding | null) => void; onBofReceipt: import('./bofProcessViewport').BofProcessReceiptCallback; torpedo: import('./torpedoBofViewport').TorpedoBofSnapshot; tappingState: import('./bfTappingState').BFTappingState; tappingView: string; postBFState: import('./postBFPlayback').PostBFState; postBFRecord: import('./postBFRecord').PostBFRecord | null; tappingControls: import('react').ReactNode; view: string }) => {
    useEffect(() => { onReady(true); }, [onReady]);
    useEffect(() => { onBFReady(true); }, [onBFReady]);
    useEffect(() => { onPostBFReady(postBFRecord !== null); }, [onPostBFReady, postBFRecord]);
    useEffect(() => {
      if (postBFRecord) { onTappingBinding({ sample_uuid: 'same-landed-mesh', parent_uuid: 'same-parent', sample_id: 'oreJourneySame20mmSample', source_bf_sha256: 'unit-boundary', position_m: [...BF_TRANSFER_END_M], original_volume_m3: .02 ** 3 }); onTappingReady(true); }
    }, [onTappingBinding, onTappingReady, postBFRecord]);
    useEffect(() => {
      if (postBFRecord) {
        onTorpedoBinding({ sample_uuid: 'same-landed-mesh', parent_uuid: 'same-parent', sample_id: 'oreJourneySame20mmSample', source_bf_sha256: 'unit-boundary', source_bof_sha256: 'bof-unit-boundary', product_id: 'slab', route_id: 'slab', branch_id: 'main', tapping_epoch: tappingState.epoch }); onTorpedoReady(true);
      }
    }, [onTorpedoBinding, onTorpedoReady, postBFRecord, tappingState.epoch]);
    useEffect(() => {
      if (!postBFRecord || torpedo.state.stage !== 'returned') return;
      const binding = { sample_uuid: 'same-landed-mesh', parent_uuid: 'same-parent', sample_id: 'oreJourneySame20mmSample', source_bf_sha256: 'unit-boundary', source_bof_sha256: 'bof-unit-boundary', product_id: 'slab', route_id: 'slab', branch_id: 'main', tapping_epoch: tappingState.epoch };
      onBofReceipt({ binding, torpedo_epoch: torpedo.state.epoch, torpedo_binding_key: torpedo.state.bindingKey, pool_uuid: 'same-bof-pool', pool_geometry_uuid: 'same-bof-pool-geometry', pool_parent_uuid: 'same-bof-parent' }, '', { contextKey: `${postBFRecord.product_id}:${postBFRecord.route_id}:${postBFRecord.branch_id}:${postBFRecord.bf.sha256}:${postBFRecord.bof.sha256}`, tappingEpoch: tappingState.epoch, torpedoEpoch: torpedo.state.epoch });
    }, [onBofReceipt, postBFRecord, torpedo.state, tappingState.epoch]);
    return <div aria-label="단위 검증의 WebGL 경계" data-view={view} data-tapping-view={tappingView} data-post-bf-status={postBFState.status}>{tappingControls}</div>;
  } };
});

afterEach(() => { cleanup(); loader.mockReset(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

it('round trips the public continuous journey link', () => {
  const selection = parseInspectionSearch('?inspect=routes&preset=ore-journey');
  expect(selection.preset).toBe('ore-journey');
  expect(inspectionSearch(selection)).toContain('preset=ore-journey');
});

it('names the current straight hoist phases without obsolete slew directions', () => {
  for (const phase of BF_TRANSFER_PHASES) {
    const label = bfTransferPhaseLabel(phase.id);
    expect(label).not.toBe(phase.id);
    expect(label).not.toMatch(/회전|선회|서쪽/);
  }
  expect(bfTransferPhaseLabel('travel_to_slew_bay')).toBe('중간 지점까지 직선 이송');
  expect(bfTransferPhaseLabel('return_to_slew_bay')).toBe('빈 장치 중간 지점까지 직선 귀환');
  expect(bfTransferPhaseLabel('hoist_settle')).toBe('매달린 장치 안정 대기');
  expect(bfTransferPhaseLabel('return_settle')).toBe('빈 장치 안정 대기');
});

it('opens the continuous preview from the existing inspector and offers source retry without playback', async () => {
  loader.mockRejectedValue(new TransferSourceError('stale', '연속 이송 원본 SHA-256'));
  window.history.replaceState(null, '', '?inspect=routes');
  render(<RouteInspection />);
  fireEvent.click(await screen.findByRole('button', { name: '야적장 → CHARGE 연속 이송' }));
  await screen.findByText(/연속 이송 원본 SHA-256/);
  expect(new URLSearchParams(window.location.search).get('preset')).toBe('ore-journey');
  expect(screen.getByRole('heading', { name: '원료 야적장 → CHARGE 연속 이송' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '연속 이송 자료 다시 읽기' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: '연속 재생' })).toBeNull();
  expect(screen.getByLabelText('기하 연결 집계')).toBeInTheDocument();
});

it('does not substitute another route for a malformed journey deep link', async () => {
  window.history.replaceState(null, '', '?inspect=routes&preset=ore-journey&route=ROUTE-slab&leg=foreign');
  render(<RouteInspection />);
  await screen.findByText(/선택 주소가 원료 이송 설계/);
  expect(loader).not.toHaveBeenCalled();
  expect(screen.queryByRole('heading', { name: '원료 야적장 → CHARGE 연속 이송' })).toBeNull();
});

it('batched RAFs match single frames through real tapping controls, pause, receipt and reset epochs', () => {
  const run = (batch: boolean) => {
    const clock = journeyFrames(), hook = renderHook(() => useBFTapping(true, true, 'same-scope'));
    const snapshots: { state: ReturnType<typeof useBFTapping>['state']; queued: number }[] = [];
    const capture = () => snapshots.push({ state: hook.result.current.state, queued: clock.frames.size });
    const advance = (count: number) => { if (batch) clock.tick(count); else for (let i = 0; i < count; i++) clock.tick(); capture(); };
    act(() => { hook.result.current.onBinding({ sample_uuid: 'sample', parent_uuid: 'parent', sample_id: 'same', source_bf_sha256: 'source', position_m: [...BF_TRANSFER_END_M], original_volume_m3: .02 ** 3 }); hook.result.current.onReady(true); });
    act(() => hook.result.current.start()); advance(100);
    act(() => hook.result.current.toggleTap()); advance(20);
    act(() => hook.result.current.toggleTap()); advance(80);
    act(() => hook.result.current.pause()); capture(); advance(2);
    act(() => hook.result.current.start()); act(() => hook.result.current.toggleTap());
    advance(300); expect(hook.result.current.state.status).toBe('finished'); expect(clock.frames.size).toBe(0);
    act(() => hook.result.current.reset()); capture();
    act(() => hook.result.current.start()); advance(2);
    hook.unmount(); expect(clock.frames.size).toBe(0);
    return { snapshots, counts: clock.counts() };
  };
  const single = run(false), batched = run(true);
  expect(batched.snapshots).toEqual(single.snapshots);
  expect(batched.counts.executed).toBe(single.counts.executed);
  expect(batched.counts.flushes).toBeLessThan(single.counts.flushes / 10);
});

it('batched RAFs match single frames through transport docking, gate pause, return and reset', () => {
  const run = (batch: boolean) => {
    const clock = journeyFrames();
    const tapping = advanceBFTapping(setBFTappingTap(advanceBFTapping(startBFTapping(initialBFTappingState(), true), 8), true), 100);
    const sample = { sample_uuid: 'same', parent_uuid: 'parent', sample_id: 'sample', source_bf_sha256: 'bf', position_m: [...BF_TRANSFER_END_M], original_volume_m3: .02 ** 3 };
    const hook = renderHook(() => useTorpedoBof(tapping, sample, { key: 'same-source', viewportReady: true }));
    const snapshots: { state: ReturnType<typeof useTorpedoBof>['state']; queued: number }[] = [];
    const capture = () => snapshots.push({ state: hook.result.current.state, queued: clock.frames.size });
    const advance = (count: number) => { if (batch) clock.tick(count); else for (let i = 0; i < count; i++) clock.tick(); };
    act(() => { hook.result.current.onBinding({ ...sample, product_id: 'slab', route_id: 'slab', branch_id: 'main', tapping_epoch: tapping.epoch, source_bof_sha256: 'bof' }); hook.result.current.onReady(true); });
    capture(); act(() => hook.result.current.start());
    for (let index = 0; index < 1000 && hook.result.current.state.stage !== 'docked'; index += 16) advance(16);
    expect(hook.result.current.state.stage).toBe('docked'); capture();
    act(() => hook.result.current.toggleGate()); advance(5); act(() => hook.result.current.pause()); capture(); advance(2); capture();
    act(() => hook.result.current.start());
    for (let index = 0; index < 1200 && hook.result.current.state.stage !== 'returned'; index += 16) advance(16);
    expect(hook.result.current.state.stage).toBe('returned'); capture();
    act(() => hook.result.current.reset()); capture(); hook.unmount(); expect(clock.frames.size).toBe(0);
    return snapshots;
  };
  expect(run(true)).toEqual(run(false));
});

it('plays the real authenticated journey through hold, camera changes, both corners and deliberate native gate release', async () => {
  const started = performance.now();
  vi.stubGlobal('crypto', webcrypto);
  const source = readFileSync('shared/miniature-ore-loader.json', 'utf8'), topology = readFileSync('shared/miniature-route-topology.json', 'utf8'), bypass = readFileSync('shared/miniature-charge-bypass.json', 'utf8');
  loader.mockImplementation(() => readOreLoaderArtifact(async () => source, async () => topology, async () => bypass));
  const { frames, tick, counts } = journeyFrames();
  window.history.replaceState(null, '', '?inspect=routes&preset=ore-journey');
  render(<RouteInspection />);
  const output = await screen.findByLabelText('원료 연속 이송 상태');
  expect(screen.getByTestId('cast-mold-controls')).toBeInTheDocument();
  expect(screen.getByTestId('cast-mold-start')).toBeDisabled();
  expect(screen.getByTestId('cast-mold-status')).toHaveAttribute('data-cast-mold-stage', 'waiting-receipt');
  await waitFor(() => expect(screen.getByRole('button', { name: '연속 재생' })).toBeEnabled());
  expect(screen.getByRole('button', { name: '후속 인계 지점 보기' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'BF 이후 공정·출선 검사' })).toBeDisabled();
  expect(screen.getByLabelText('CHARGE 이후 후속 인계 검사')).toHaveAttribute('data-ore-handoff-product', 'slab');
  expect(output).toHaveAttribute('data-ore-journey-position', '[80.5,3.99,-402]');
  expect(screen.getByRole('button', { name: '게이트 열기' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '연속 재생' })); tick(); tick();
  fireEvent.click(screen.getByRole('button', { name: '일시정지' }));
  const held = output.getAttribute('data-ore-journey-time-s');
  tick(); fireEvent.click(screen.getByRole('button', { name: '전체 경로 보기' }));
  fireEvent.change(screen.getByLabelText('벨트 재생 속도'), { target: { value: '10' } });
  expect(output).toHaveAttribute('data-ore-journey-time-s', held);
  expect(output).toHaveAttribute('data-ore-journey-status', 'paused');
  fireEvent.click(screen.getByRole('button', { name: '원료 따라보기' }));
  fireEvent.change(screen.getByLabelText('벨트 재생 속도'), { target: { value: '60' } });
  fireEvent.click(screen.getByRole('button', { name: '이어서 재생' }));
  const stages = new Set<string>();
  for (let i = 0; i < 1000 && output.getAttribute('data-ore-journey-status') !== 'gate_wait'; i++) {
    tick(); stages.add(output.getAttribute('data-ore-journey-stage') ?? '');
  }
  expect([...stages]).toEqual(['source', 'deck0', 'corner0', 'deck1', 'corner1', 'deck2', 'terminal']);
  expect(output).toHaveAttribute('data-ore-journey-status', 'gate_wait');
  const wait = Number(output.getAttribute('data-ore-journey-time-s'));
  expect(wait).toBeCloseTo(460.0109637554692, 8);
  tick(); tick(); expect(Number(output.getAttribute('data-ore-journey-time-s'))).toBe(wait);
  fireEvent.click(screen.getByRole('button', { name: '게이트 열기' }));
  expect(Number(output.getAttribute('data-ore-journey-time-s'))).toBe(wait);
  expect(output).toHaveAttribute('data-ore-journey-gate', 'open');
  tick(); tick();
  expect(screen.getByRole('button', { name: '게이트 닫기' })).toBeDisabled();
  for (let i = 0; i < 25; i++) tick();
  expect(output).toHaveAttribute('data-ore-journey-status', 'finished');
  expect(Number(output.getAttribute('data-ore-journey-time-s'))).toBeCloseTo(461.9303145592174, 8);
  expect(output).toHaveAttribute('data-ore-journey-position', '[53.95,1.5099999509563722,10.11]');
  fireEvent.click(screen.getByRole('button', { name: '후속 인계 지점 보기' }));
  expect(screen.getByLabelText('단위 검증의 WebGL 경계')).toHaveAttribute('data-view', 'handoff');
  expect(screen.getByLabelText('CHARGE 이후 후속 인계 검사')).toHaveAttribute('data-ore-handoff-transition', 'slab:process:transition:001');
  fireEvent.click(screen.getByRole('button', { name: '원료 따라보기' }));
  expect(screen.getByLabelText('단위 검증의 WebGL 경계')).toHaveAttribute('data-view', 'follow');
  expect(output).toHaveAttribute('data-ore-journey-position', '[53.95,1.5099999509563722,10.11]');
  expect(output).toHaveAttribute('data-ore-journey-gate', 'open');
  expect(output).toHaveAttribute('data-ore-journey-status', 'finished');
  expect(loader).toHaveBeenCalledTimes(1);
  expect(frames.size).toBe(0);
  const bfOutput = screen.getByLabelText('고로 투입 설계 상태');
  const priorTime = Number(output.getAttribute('data-ore-journey-time-s'));
  expect(screen.getByRole('button', { name: '신규 장치로 고로 투입' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: '신규 장치로 고로 투입' }));
  expect(Number(output.getAttribute('data-ore-journey-time-s'))).toBe(priorTime);
  expect(output).toHaveAttribute('data-ore-journey-position', '[53.95,1.5099999509563722,10.11]');
  for (let i = 0; i < 5000 && bfOutput.getAttribute('data-bf-transfer-status') !== 'gate_wait'; i += 16) tick(Math.min(16, 5000 - i));
  expect(bfOutput).toHaveAttribute('data-bf-transfer-status', 'gate_wait');
  expect(Number(bfOutput.getAttribute('data-bf-transfer-time-s'))).toBe(BF_TRANSFER_CLOSED_STOP_S);
  expect(Number(output.getAttribute('data-ore-journey-time-s'))).toBe(priorTime + BF_TRANSFER_CLOSED_STOP_S);
  const waitingPosition = output.getAttribute('data-ore-journey-position');
  tick(); tick(); expect(output).toHaveAttribute('data-ore-journey-position', waitingPosition);
  fireEvent.click(screen.getByRole('button', { name: '후속 인계 지점 보기' }));
  expect(bfOutput).toHaveAttribute('data-bf-transfer-status', 'paused');
  fireEvent.click(screen.getByRole('button', { name: '고로 투입 이어서 재생' }));
  expect(bfOutput).toHaveAttribute('data-bf-transfer-status', 'gate_wait');
  fireEvent.click(screen.getByRole('button', { name: 'BF 원본 게이트 열기' }));
  expect(output).toHaveAttribute('data-ore-journey-position', waitingPosition);
  let fallFrames = 0;
  for (let i = 0; i < 10000 && bfOutput.getAttribute('data-bf-transfer-status') !== 'finished';) {
    const before = Number(bfOutput.getAttribute('data-bf-transfer-time-s'));
    const falling = ['release', 'inside_furnace_fall'].includes(bfOutput.getAttribute('data-bf-transfer-phase') ?? '');
    const phase = BF_TRANSFER_PHASES.find(row => row.id === bfOutput.getAttribute('data-bf-transfer-phase'));
    // Stop before the real phase boundary: release/fall keeps every original frame assertion.
    const count = falling || !phase ? 1 : Math.max(1, Math.min(16, Math.floor((phase.end_s - before) / .1) - 1, 10000 - i));
    tick(count); i += count;
    if (falling) { expect(Number(bfOutput.getAttribute('data-bf-transfer-time-s')) - before).toBeCloseTo(.1, 8); fallFrames++; }
  }
  expect(fallFrames).toBeGreaterThan(5);
  expect(bfOutput).toHaveAttribute('data-bf-transfer-status', 'finished');
  expect(output).toHaveAttribute('data-ore-journey-position', JSON.stringify(BF_TRANSFER_END_M));
  expect(Number(output.getAttribute('data-ore-journey-time-s'))).toBe(priorTime + BF_TRANSFER_DURATION_S);
  expect(output).toHaveAttribute('data-ore-journey-gate', 'open');
  expect(screen.getByRole('button', { name: '신규 장치로 고로 투입' })).toBeDisabled();
  expect(loader).toHaveBeenCalledTimes(1);
  expect(frames.size).toBe(0);
  await waitFor(() => expect(screen.getByRole('button', { name: 'BF 이후 공정·출선 검사' })).toBeEnabled());
  const tappingOutput = screen.getByTestId('bf-tapping-status'), quantityOutput = screen.getByTestId('bf-tapping-quantities');
  await waitFor(() => expect(screen.getByTestId('bf-tapping-start')).toBeEnabled());
  fireEvent.click(screen.getByTestId('bf-tapping-start'));
  tick(100);
  expect(tappingOutput).toHaveAttribute('data-bf-tapping-phase', 'held-closed');
  expect(JSON.parse(quantityOutput.getAttribute('data-bf-tapping-quantities') ?? '{}')).toEqual({ solid: 0, molten: 1, runner: 0, falling: 0, received: 0 });
  fireEvent.click(screen.getByTestId('bf-tapping-tap-toggle'));
  tick(20);
  fireEvent.click(screen.getByTestId('bf-tapping-tap-toggle'));
  const beforeClose = JSON.parse(quantityOutput.getAttribute('data-bf-tapping-quantities') ?? '{}');
  tick(80);
  const afterClose = JSON.parse(quantityOutput.getAttribute('data-bf-tapping-quantities') ?? '{}');
  expect(afterClose.received).toBeGreaterThan(beforeClose.received);
  expect(afterClose.molten).toBe(beforeClose.molten);
  fireEvent.click(screen.getByTestId('bf-tapping-pause'));
  const tappingTime = tappingOutput.getAttribute('data-bf-tapping-time-s');
  tick(); tick(); expect(tappingOutput).toHaveAttribute('data-bf-tapping-time-s', tappingTime);
  fireEvent.click(screen.getByTestId('bf-tapping-view-source'));
  expect(tappingOutput).toHaveAttribute('data-bf-tapping-status', 'paused');
  fireEvent.click(screen.getByTestId('bf-tapping-start'));
  fireEvent.click(screen.getByTestId('bf-tapping-tap-toggle'));
  for (let index = 0; index < 300 && tappingOutput.getAttribute('data-bf-tapping-status') !== 'finished'; index += 16) tick(Math.min(16, 300 - index));
  expect(tappingOutput).toHaveAttribute('data-bf-tapping-status', 'finished');
  expect(JSON.parse(quantityOutput.getAttribute('data-bf-tapping-quantities') ?? '{}')).toEqual({ solid: 0, molten: 0, runner: 0, falling: 0, received: 1 });
  expect(screen.getByTestId('bf-tapping-receipt')).toHaveTextContent('same-landed-mesh');
  expect(screen.getByTestId('bf-tapping-start')).toBeDisabled();
  const transport = screen.getByTestId('torpedo-bof-status'), transportQuantities = screen.getByTestId('torpedo-bof-quantities');
  await waitFor(() => expect(screen.getByTestId('torpedo-bof-depart')).toBeEnabled());
  expect(transport).toHaveAttribute('data-torpedo-bof-stage', 'loaded');
  fireEvent.click(screen.getByTestId('torpedo-bof-depart'));
  expect(screen.getByTestId('torpedo-bof-gate')).toBeDisabled();
  for (let index = 0; index < 1000 && transport.getAttribute('data-torpedo-bof-stage') !== 'docked'; index += 16) tick(Math.min(16, 1000 - index));
  expect(transport).toHaveAttribute('data-torpedo-bof-stage', 'docked');
  expect(transport).toHaveAttribute('data-torpedo-bof-position', '[178.55,5.2,9.6]');
  expect(JSON.parse(transportQuantities.getAttribute('data-torpedo-bof-quantities') ?? '{}')).toEqual({ car: 1, transfer: 0, bof: 0 });
  fireEvent.click(screen.getByTestId('torpedo-bof-gate'));
  for (let index = 0; index < 5; index++) tick();
  fireEvent.click(screen.getByTestId('torpedo-bof-pause'));
  const frozenQuantity = transportQuantities.getAttribute('data-torpedo-bof-quantities');
  tick(); tick(); expect(transportQuantities).toHaveAttribute('data-torpedo-bof-quantities', frozenQuantity);
  fireEvent.click(screen.getByTestId('torpedo-bof-gate'));
  expect(transport).toHaveAttribute('data-torpedo-bof-status', 'paused');
  fireEvent.click(screen.getByTestId('torpedo-bof-gate'));
  expect(transport).toHaveAttribute('data-torpedo-bof-status', 'paused');
  fireEvent.change(screen.getByTestId('torpedo-bof-view'), { target: { value: 'source' } });
  expect(screen.getByLabelText('단위 검증의 WebGL 경계')).toHaveAttribute('data-tapping-view', 'source');
  expect(screen.getByLabelText('단위 검증의 WebGL 경계')).toHaveAttribute('data-post-bf-status', 'paused');
  tick(); tick(); expect(transportQuantities).toHaveAttribute('data-torpedo-bof-quantities', frozenQuantity);
  fireEvent.click(screen.getByTestId('torpedo-bof-depart'));
  for (let index = 0; index < 1200 && transport.getAttribute('data-torpedo-bof-stage') !== 'returned'; index += 16) tick(Math.min(16, 1200 - index));
  expect(transport).toHaveAttribute('data-torpedo-bof-stage', 'returned');
  expect(transport).toHaveAttribute('data-torpedo-bof-position', '[118.25,0.34,10.11]');
  expect(JSON.parse(transportQuantities.getAttribute('data-torpedo-bof-quantities') ?? '{}')).toEqual({ car: 0, transfer: 0, bof: 1 });
  await waitFor(() => expect(screen.getByTestId('bof-process-start')).toBeEnabled());
  const bofOutput = screen.getByTestId('bof-process-status'), bofQuantities = screen.getByTestId('bof-process-quantities');
  fireEvent.click(screen.getByTestId('bof-process-start')); tick(); tick();
  fireEvent.click(screen.getByTestId('bof-process-pause')); const frozenClock = bofOutput.getAttribute('data-bof-process-clock');
  tick(); tick(); expect(bofOutput).toHaveAttribute('data-bof-process-clock', frozenClock);
  expect(screen.getByTestId('bof-process-receipt')).toHaveTextContent('same-bof-pool');
  fireEvent.click(screen.getByTestId('bof-process-reset'));
  expect(bofOutput).toHaveAttribute('data-bof-process-form', 'HOT_METAL');
  expect(JSON.parse(bofQuantities.getAttribute('data-bof-process-quantities') ?? '{}')).toEqual({ bof: 1, transit: 0, ladle: 0 });
  fireEvent.change(screen.getByTestId('torpedo-bof-view'), { target: { value: 'source' } });
  fireEvent.click(screen.getByTestId('torpedo-bof-reset'));
  expect(transport).toHaveAttribute('data-torpedo-bof-stage', 'loaded');
  expect(screen.getByLabelText('단위 검증의 WebGL 경계')).toHaveAttribute('data-tapping-view', 'overview');
  expect(screen.getByLabelText('단위 검증의 WebGL 경계')).toHaveAttribute('data-post-bf-status', 'ready');
  expect(screen.getByTestId('torpedo-bof-view')).toHaveValue('follow');
  expect(JSON.parse(transportQuantities.getAttribute('data-torpedo-bof-quantities') ?? '{}')).toEqual({ car: 1, transfer: 0, bof: 0 });
  expect(bofOutput).toHaveAttribute('data-bof-process-stage', 'waiting-receipt');
  expect(JSON.parse(bofQuantities.getAttribute('data-bof-process-quantities') ?? '{}')).toEqual({ bof: 0, transit: 0, ladle: 0 });
  fireEvent.click(screen.getByTestId('bf-tapping-reset'));
  expect(tappingOutput).toHaveAttribute('data-bf-tapping-status', 'ready');
  expect(JSON.parse(quantityOutput.getAttribute('data-bf-tapping-quantities') ?? '{}').solid).toBe(1);
  expect(JSON.parse(transportQuantities.getAttribute('data-torpedo-bof-quantities') ?? '{}')).toEqual({ car: 0, transfer: 0, bof: 0 });
  expect(screen.getByTestId('bf-tapping-receipt')).toHaveTextContent('same-landed-mesh');
  expect(output).toHaveAttribute('data-ore-journey-position', JSON.stringify(BF_TRANSFER_END_M));
  expect(loader).toHaveBeenCalledTimes(1);
  expect(frames.size).toBe(0);
  fireEvent.click(screen.getByRole('button', { name: 'BF 이후 공정·출선 검사' }));
  const post = screen.getByLabelText('고로 후속 검사 상태');
  expect(post).toHaveAttribute('data-post-bf-status', 'running');
  tick(); tick();
  fireEvent.click(screen.getByRole('button', { name: '후속 검사 일시정지' }));
  const postTime = post.getAttribute('data-post-bf-time-s');
  tick(); tick();
  expect(post).toHaveAttribute('data-post-bf-time-s', postTime);
  fireEvent.click(screen.getByRole('button', { name: '원본 출선 드릴 동작' }));
  expect(post).toHaveAttribute('data-post-bf-phase', 'drill');
  expect(post).toHaveAttribute('data-post-bf-material', 'HOT_METAL');
  fireEvent.click(screen.getByRole('button', { name: '후속 검사 이어서 재생' }));
  const custody = new Set<string>();
  for (let i = 0; i < 500 && post.getAttribute('data-post-bf-status') !== 'boundary'; i++) {
    tick();
    const status = document.querySelector('[data-post-bf-custody]')?.getAttribute('data-post-bf-custody');
    if (status) custody.add(status);
  }
  expect([...custody]).toEqual(['WAITING', 'LOADING', 'IN_TRANSIT', 'UNLOADING', 'ARRIVED']);
  expect(post).toHaveAttribute('data-post-bf-status', 'boundary');
  expect(post).toHaveAttribute('data-post-bf-physical-receipt', 'false');
  expect(screen.getByLabelText('출처 기반 모의 운반 상태')).toHaveAttribute('data-post-bf-location', 'OPS-BOF-A-ENTRY');
  expect(output).toHaveAttribute('data-ore-journey-position', JSON.stringify(BF_TRANSFER_END_M));
  expect(frames.size).toBe(0);
  fireEvent.click(screen.getByRole('button', { name: 'BF 착지 상태로 돌아가기' }));
  expect(post).toHaveAttribute('data-post-bf-status', 'ready');
  expect(screen.queryByLabelText('출처 기반 모의 운반 상태')).toBeNull();
  const timing = { duration_ms: performance.now() - started, ...counts() };
  const evidence = process.env.ASSET_LOADER_EVIDENCE_ROOT;
  if (evidence) writeFileSync(join(dirname(evidence), 'ore-journey-regression-timing.json'), JSON.stringify(timing));
});
