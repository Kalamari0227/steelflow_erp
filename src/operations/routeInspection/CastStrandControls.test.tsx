import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { castStrandFixture } from './castStrandTestFixture';
import { createCastStrandScene } from './castStrandScene';
import { useCastStrand } from './useCastStrand';
import type { CastStrandController } from './useCastStrand';
import { CastStrandControls } from './CastStrandControls';
import { initialCastMoldState } from './castMoldState';
import { CastMoldControls } from './CastMoldControls';
import { LfTundishControls } from './LfTundishControls';
import { oreJourneyCastingCaption } from './oreJourneyCastingCaption';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it('uses normal controls for phase-step, pause, source clip, resume, finish and both reset scopes with stale callback refusal', async () => {
  const f = await castStrandFixture(), layer = createCastStrandScene(f.mold, f.receivedMold, f.world); f.world.add(layer.group, layer.comparison);
  const frames = new Map<number, FrameRequestCallback>(); let id = 0, now = 0, latest: CastStrandController | null = null, hidden = false;
  const visibility = vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++id, callback); return id; }); vi.stubGlobal('cancelAnimationFrame', (key: number) => frames.delete(key));
  const tick = () => act(() => { now += 100; const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(callback => callback(now)); });
  const owner = { moldBindingKey: f.receivedMold.bindingKey, moldEpoch: f.receivedMold.epoch }, trace: unknown[] = [];
  function Player({ resetUpstream = false, viewportReady = true }: { readonly resetUpstream?: boolean; readonly viewportReady?: boolean }) {
    const player = useCastStrand({ moldState: resetUpstream ? initialCastMoldState('', f.receivedMold.epoch + 1) : f.receivedMold, moldReceipt: resetUpstream ? null : f.mold.receipt, viewportReady, onActivate: () => undefined }); latest = player;
    useEffect(() => { if (!resetUpstream) player.onReceipt(layer.receipt, '', owner); }, [player.onReceipt, resetUpstream]);
    useEffect(() => {
      if (resetUpstream || !player.state.bindingKey) return;
      f.transfer.apply(f.receivedTundish, true);
      f.mold.apply(f.receivedMold, true, 'section');
      const actual = layer.apply(player.state, true, player.view, player.sourceTime_s);
      player.onApplied(player.state);
      if (player.state.status === 'verifying' || player.state.post_finish.status === 'verifying' || player.state.receiver_guide.status === 'verifying') player.onComplete({ bindingKey: player.state.bindingKey, epoch: player.state.epoch, supported: actual.receipt_verified, first_withdrawal_receipt: actual.first_withdrawal_receipt, post_finish_supported: actual.post_finish.receipt_verified, receiver_guide_supported: actual.receiver_guide.receipt_verified }, owner);
    }, [player.state, player.view, player.sourceTime_s, player.onComplete, resetUpstream]);
    const strand = { state: player.state, focused: player.focused, view: player.view }, mold = { state: f.receivedMold, focused: false, view: 'receiver' as const, castStrand: strand };
    const prior = { ready: true, focused: false, error: '', start: () => true, step: () => true, pause: () => undefined, reset: () => undefined, leave: () => undefined, selectView: () => undefined, onReceipt: () => undefined, onComplete: () => undefined };
    return <><LfTundishControls player={{ ...prior, state: f.receivedTundish, receipt: f.transfer.receipt, view: 'receiver' }} castMold={mold} /><CastMoldControls player={{ ...prior, state: f.receivedMold, receipt: f.mold.receipt, view: 'receiver' }} castStrand={strand} /><CastStrandControls player={player} /></>;
  }
  const getPlayer = (): CastStrandController => { if (!latest) throw new Error('Mounted controller required'); return latest; };
  const record = (scenario: string) => { const actual = layer.observe(); trace.push({ scenario, elapsed_s: getPlayer().state.elapsed_s, stage: getPlayer().state.stage, owner: actual.current_owner, form: actual.form, matrix: actual.material.world_matrix, volume: actual.total_mesh_volume_m3, support: actual.support.valid }); };
  try {
    const ui = render(<Player />), status = screen.getByTestId('cast-strand-status'); tick();
    expect(status.dataset.castStrandStage).toBe('ready');
    const extraButton = screen.getByTestId('cast-strand-post-finish-start');
    expect(extraButton).toBeDisabled(); act(() => { getPlayer().startPostFinish(); }); expect(getPlayer().state.post_finish.status).toBe('idle');
    fireEvent.click(screen.getByTestId('cast-strand-step')); for (let i = 0; i < 60 && status.dataset.castStrandStatus !== 'paused'; i++) tick();
    expect(status.dataset.castStrandElapsedS).toBe('4'); expect(layer.observe().material.mesh_uuid).toBe(f.mold.receiver.uuid); record('normal-phase-step');
    fireEvent.click(screen.getByTestId('cast-strand-start')); for (let i = 0; i < 95; i++) tick();
    fireEvent.click(screen.getByTestId('cast-strand-pause')); const frozen = layer.observe(), frozenTime = getPlayer().state.elapsed_s; tick();
    expect(layer.observe().material.world_matrix).toEqual(frozen.material.world_matrix); record('normal-pause');
    fireEvent.change(screen.getByTestId('cast-strand-view'), { target: { value: 'slot' } });
    expect(getPlayer().view).toBe('slot'); expect(getPlayer().state.elapsed_s).toBe(frozenTime); expect(layer.observe().material.world_matrix).toEqual(frozen.material.world_matrix); record('normal-slot-view-preserves-paused-sample');
    fireEvent.change(screen.getByTestId('cast-strand-view'), { target: { value: 'source' } }); expect(screen.getByTestId('cast-strand-start')).toBeDisabled();
    fireEvent.change(screen.getByTestId('cast-strand-source-time'), { target: { value: '0' } }); const before = layer.observe().original_mold.original_clip_comparison.mold_position_m;
    fireEvent.change(screen.getByTestId('cast-strand-source-time'), { target: { value: '1.5' } }); const peak = layer.observe();
    expect((peak.original_mold.original_clip_comparison.mold_position_m[1] ?? 0) - (before[1] ?? 0)).toBeCloseTo(.06, 6);
    expect(peak.material.world_matrix).toEqual(frozen.material.world_matrix); expect(getPlayer().state.elapsed_s).toBe(frozenTime);
    fireEvent.click(screen.getByTestId('cast-strand-source-play')); tick(); tick(); expect(getPlayer().sourcePlaying).toBe(true); expect(getPlayer().sourceTime_s).toBeGreaterThan(1.5);
    fireEvent.click(screen.getByTestId('cast-strand-source-pause')); const sourceTime = getPlayer().sourceTime_s; tick(); expect(getPlayer().sourceTime_s).toBe(sourceTime); record('separate-source-clip-preserves-local');
    fireEvent.change(screen.getByTestId('cast-strand-view'), { target: { value: 'contact' } }); tick(); expect(getPlayer().state.elapsed_s).toBe(frozenTime);
    fireEvent.click(screen.getByTestId('cast-strand-start')); tick(); tick(); const staleTick = [...frames.values()][0];
    act(() => { hidden = true; document.dispatchEvent(new Event('visibilitychange')); }); const stopped = getPlayer().state;
    act(() => staleTick?.(now + 10000)); tick(); expect(getPlayer().state).toBe(stopped);
    act(() => { hidden = false; document.dispatchEvent(new Event('visibilitychange')); }); tick(); expect(getPlayer().state).toBe(stopped);
    fireEvent.click(screen.getByTestId('cast-strand-start')); for (let i = 0; i < 250 && status.dataset.castStrandStatus !== 'finished'; i++) tick();
    expect(status.dataset.castStrandStage).toBe('supported'); expect(layer.observe().support.native_contact.valid).toBe(true);
    expect(screen.getByTestId('cast-strand-handoff')).toHaveAttribute('data-cast-strand-physical-handoff', 'SUPPORTED_WITHDRAWN_LOCAL_DESIGN'); record('normal-finish');
    expect(JSON.parse(screen.getByTestId('cast-mold-quantities').dataset.castMoldQuantities ?? '{}')).toEqual({ tundish: 0, nozzle: 0, air: 0, mold: 0, strand: 8e-6 });
    expect(JSON.parse(screen.getByTestId('lf-tundish-quantities').dataset.lfTundishQuantities ?? '{}')).toEqual({ lf: 0, ladle: 0, air: 0, tundish: 0, nozzle: 0, mold: 0, strand: 8e-6 });
    expect(JSON.parse(screen.getByTestId('cast-mold-lineage').dataset.castMoldLineage ?? '{}').form).toBe('SOLIDIFIED_SAMPLE');
    const caption = oreJourneyCastingCaption({ active: true, tundish: { state: f.receivedTundish, focused: false, view: 'receiver', castMold: { state: f.receivedMold, focused: false, view: 'receiver', castStrand: { state: getPlayer().state, focused: true, view: 'contact' } } }, priorTitle: 'historical upstream', priorDetail: 'historical upstream' });
    expect(caption.owner).toBe(layer.observe().current_owner); expect(caption.mold_volumes?.mold).toBe(0); expect(caption.strand_volumes?.supported_strand).toBe(8e-6);
    expect(extraButton).toBeEnabled(); expect(extraButton).toHaveTextContent('같은 롤에서 3초 추가 국소 인출');
    const firstReceipt = JSON.stringify(layer.observe().first_withdrawal_receipt), originalPose = layer.observe().material.world_matrix;
    for (let i = 0; i < 5; i++) tick(); expect(layer.observe().material.world_matrix).toEqual(originalPose);
    fireEvent.click(extraButton); tick(); tick(); act(() => { getPlayer().startPostFinish(); });
    expect(extraButton).toBeDisabled(); expect(getPlayer().state.elapsed_s).toBe(31); expect(getPlayer().state.status).toBe('finished');
    const oldExtraTick = [...frames.values()][0]; fireEvent.click(screen.getByTestId('cast-strand-pause'));
    const extraPaused = getPlayer().state, extraPose = layer.observe().material.world_matrix;
    act(() => oldExtraTick?.(now + 10000)); tick(); expect(getPlayer().state).toBe(extraPaused); expect(layer.observe().material.world_matrix).toEqual(extraPose);
    expect(extraButton).toHaveTextContent('추가 국소 인출 이어서');
    for (const interruption of ['source', 'blur', 'hidden', 'leave', 'ready-loss', 'viewport-error'] as const) {
      fireEvent.click(extraButton); tick(); tick();
      const queued = [...frames.values()][0];
      act(() => {
        if (interruption === 'source') getPlayer().selectView('source');
        if (interruption === 'blur') window.dispatchEvent(new Event('blur'));
        if (interruption === 'hidden') { hidden = true; document.dispatchEvent(new Event('visibilitychange')); }
        if (interruption === 'leave') getPlayer().leave();
        if (interruption === 'viewport-error') getPlayer().onReceipt(null, 'injected viewport error', owner);
      });
      if (interruption === 'ready-loss') ui.rerender(<Player viewportReady={false} />);
      const hold = getPlayer().state, matrix = layer.observe().material.world_matrix;
      act(() => queued?.(now + 10000)); tick(); expect(getPlayer().state).toBe(hold); expect(layer.observe().material.world_matrix).toEqual(matrix); expect(hold.post_finish.status).toBe('paused');
      if (interruption === 'ready-loss') ui.rerender(<Player />);
      act(() => { hidden = false; document.dispatchEvent(new Event('visibilitychange')); if (interruption === 'viewport-error') getPlayer().onReceipt(layer.receipt, '', owner); getPlayer().selectView('contact'); });
      tick(); expect(getPlayer().state.post_finish.elapsed_s).toBe(hold.post_finish.elapsed_s); expect(getPlayer().state.post_finish.status).toBe('paused'); expect(getPlayer().state.status).toBe('finished');
      record(`extra-${interruption}-held`);
    }
    fireEvent.click(extraButton); for (let i = 0; i < 40 && getPlayer().state.post_finish.status !== 'finished'; i++) tick();
    expect(getPlayer().state.post_finish.elapsed_s).toBe(3); expect(getPlayer().state.post_finish.receipt_verified).toBe(true); expect(getPlayer().state.elapsed_s).toBe(31);
    expect(layer.observe().native_roll.local_angle_rad).toBe(-.07); expect(JSON.stringify(layer.observe().first_withdrawal_receipt)).toBe(firstReceipt);
    expect(extraButton).toBeDisabled(); expect(extraButton).toHaveTextContent('추가 국소 인출 완료'); expect(screen.getByTestId('cast-strand-post-finish-status')).toHaveTextContent('5.70mm');
    const complete = getPlayer().state; act(() => { getPlayer().startPostFinish(); }); tick(); expect(getPlayer().state).toBe(complete); expect(frames.size).toBe(0); record('extra-finished-once');
    const guideButton = screen.getByTestId('cast-strand-receiver-guide-start'); expect(guideButton).toBeEnabled();
    fireEvent.click(screen.getByTestId('cast-strand-view-guide')); expect(getPlayer().view).toBe('guide');
    fireEvent.click(guideButton); tick(); tick(); expect(getPlayer().state.receiver_guide.status).toBe('running');
    for (const interruption of ['source', 'blur', 'hidden', 'leave', 'ready-loss', 'viewport-error'] as const) {
      tick(); tick(); const queued = [...frames.values()][0], staleGuide = getPlayer();
      act(() => {
        if (interruption === 'source') getPlayer().selectView('source');
        if (interruption === 'blur') window.dispatchEvent(new Event('blur'));
        if (interruption === 'hidden') { hidden = true; document.dispatchEvent(new Event('visibilitychange')); }
        if (interruption === 'leave') getPlayer().leave();
        if (interruption === 'viewport-error') getPlayer().onReceipt(null, 'injected guide viewport error', owner);
      });
      if (interruption === 'ready-loss') ui.rerender(<Player viewportReady={false} />);
      const held = getPlayer().state, pose = layer.observe().material.world_matrix;
      act(() => { queued?.(now + 10000); staleGuide.startReceiverGuide(); }); tick();
      expect(getPlayer().state).toBe(held); expect(held.receiver_guide.status).toBe('paused'); expect(layer.observe().material.world_matrix).toEqual(pose);
      if (interruption === 'ready-loss') ui.rerender(<Player />);
      act(() => { hidden = false; document.dispatchEvent(new Event('visibilitychange')); if (interruption === 'viewport-error') getPlayer().onReceipt(layer.receipt, '', owner); getPlayer().selectView('guide'); });
      tick(); expect(getPlayer().state.receiver_guide.status).toBe('paused'); expect(getPlayer().state.receiver_guide.elapsed_s).toBe(held.receiver_guide.elapsed_s);
      fireEvent.click(guideButton); record(`guide-${interruption}-held`);
    }
    for (let i = 0; i < 300 && getPlayer().state.receiver_guide.status !== 'finished'; i++) tick();
    expect(getPlayer().state.receiver_guide.status).toBe('finished'); expect(getPlayer().state.receiver_guide.receipt_verified).toBe(true);
    expect(getPlayer().state.elapsed_s).toBe(31); expect(getPlayer().state.post_finish).toBe(complete.post_finish);
    expect(layer.observe().current_owner).toBe('local_receiver_guide'); expect(guideButton).toBeDisabled(); expect(screen.getByTestId('cast-strand-quantities')).toHaveTextContent('신규 국소 가이드 지지');
    fireEvent.click(screen.getByTestId('cast-strand-view-guide-contact')); expect(getPlayer().view).toBe('guide-contact'); record('guide-normal-finished');
    const stale = getPlayer(), proof = { bindingKey: stale.state.bindingKey, epoch: stale.state.epoch, supported: true };
    fireEvent.click(screen.getByTestId('cast-strand-reset')); act(() => { stale.start(); stale.startPostFinish(); stale.startReceiverGuide(); stale.onComplete(proof, owner); });
    fireEvent.change(screen.getByTestId('cast-strand-view'), { target: { value: 'mold' } }); tick();
    expect(status.dataset.castStrandStage).toBe('ready'); expect(f.mold.observe().receipt_verified).toBe(true); expect(f.mold.receiver.userData.form).toBe('LIQUID_STEEL'); record('local-reset');
    expect(getPlayer().ready).toBe(true); expect(layer.observe().total_mesh_volume_m3).toBeCloseTo(8e-6, 12);
    expect(getPlayer().state.receiver_guide.status).toBe('idle'); expect(layer.observe().receiver_guide.load_transfer.accepted_receipt).toBeNull(); expect(getPlayer().state.post_finish.status).toBe('idle'); expect(getPlayer().state.first_withdrawal_receipt).toBeNull(); expect(extraButton).toBeDisabled(); expect(layer.observe().native_roll.local_angle_rad).toBe(0);
    expect(f.transfer.apply(f.receivedTundish, true).total_mesh_volume_m3).toBeCloseTo(8e-6, 12);
    f.mold.reset(); ui.rerender(<Player resetUpstream />); act(() => { stale.onReceipt(layer.receipt, '', owner); stale.onComplete(proof, owner); stale.start(); stale.startPostFinish(); });
    expect(status.dataset.castStrandStage).toBe('waiting-receipt'); expect(screen.getByTestId('cast-strand-start')).toBeDisabled(); expect(frames.size).toBe(0); expect(f.mold.receiver.visible).toBe(false);
    const output = process.env.ASSET_LOADER_EVIDENCE_ROOT; if (output) writeFileSync(join(dirname(output), 'cast-strand-controls.json'), JSON.stringify({ scenarios: trace, upstream_reset: { stage: status.dataset.castStrandStage, stale_callbacks_refused: true, active_raf: frames.size }, independent_browser_qa: false }, null, 2));
  } finally { visibility.mockRestore(); cleanup(); layer.dispose(); f.cleanup(); }
}, 120000);
