import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { OrthographicCamera, Scene } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { expect, it, vi } from 'vitest';
import { CastStrandControls } from './CastStrandControls';
import { castStrandFixture } from './castStrandTestFixture';
import { createCastStrandViewport } from './castStrandViewport';
import { useCastStrand } from './useCastStrand';
import type { CastStrandController } from './useCastStrand';

it('waits for the real viewport before advancing again when RAF updates outpace scene presentation', async () => {
  const f = await castStrandFixture(), scene = new Scene(); scene.add(f.world);
  const canvas = document.createElement('canvas'), camera = new OrthographicCamera(), controls = new OrbitControls(camera, canvas);
  const frames = new Map<number, FrameRequestCallback>(), errors: string[] = [];
  const trace: { readonly requested_s: number; readonly accepted: boolean; readonly errors: readonly string[] }[] = [];
  let latest: CastStrandController | null = null, id = 0, now = 0;
  const player = (): CastStrandController => { if (!latest) throw new Error('Mounted real controller required'); return latest; };
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++id, callback); return id; });
  vi.stubGlobal('cancelAnimationFrame', (key: number) => frames.delete(key));
  const visibility = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const viewport = createCastStrandViewport({ scene, camera, canvas, controls }, {
    onReceipt: (receipt, reason, owner) => { if (reason) errors.push(reason); player().onReceipt(receipt, reason, owner); },
    onComplete: (proof, owner) => player().onComplete(proof, owner),
  });
  function Player() {
    const controller = useCastStrand({ moldState: f.receivedMold, moldReceipt: f.mold.receipt, viewportReady: true, onActivate: () => undefined });
    latest = controller; return <CastStrandControls player={controller} />;
  }
  const frame = (milliseconds: number) => { now += milliseconds; const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(callback => callback(now)); };
  const tick = (milliseconds = 100) => act(() => frame(milliseconds));
  const present = () => act(() => {
    const p = player();
    f.transfer.apply(f.receivedTundish, true); f.mold.apply(f.receivedMold, true, 'section');
    const accepted = viewport.apply({ mold: f.mold, moldState: f.receivedMold, active: true, width: 1037, height: 512,
      snapshot: { state: p.state, view: p.view, focused: p.focused, sourceTime_s: p.sourceTime_s, onApplied: p.onApplied } });
    if (p.state.receiver_guide.status !== 'idle') trace.push({ requested_s: p.state.receiver_guide.elapsed_s, accepted, errors: [...errors] });
  });
  const evidence = () => {
    const root = process.env.ASSET_LOADER_EVIDENCE_ROOT;
    if (root) writeFileSync(join(dirname(root), 'guide-delayed-render.json'), JSON.stringify({ trace, errors, controller: player().state.receiver_guide,
      same_sample_uuid: f.mold.receiver.uuid, independent_browser_qa: false }, null, 2));
  };
  try {
    render(<Player />); present(); present();
    fireEvent.click(screen.getByTestId('cast-strand-start')); present();
    for (let i = 0; i < 330 && player().state.status !== 'finished'; i++) { tick(); present(); }
    expect(player().state.status).toBe('finished'); present();
    fireEvent.click(screen.getByTestId('cast-strand-post-finish-start')); present();
    for (let i = 0; i < 40 && player().state.post_finish.status !== 'finished'; i++) { tick(); present(); }
    expect(player().state.post_finish.status, JSON.stringify(errors)).toBe('finished'); present();
    fireEvent.click(screen.getByTestId('cast-strand-view-guide-contact'));
    fireEvent.click(screen.getByTestId('cast-strand-receiver-guide-start')); present();
    for (const dt of [0, 100, 35.2, 48.1]) { tick(dt); present(); }
    const lastApplied = player().state.receiver_guide.elapsed_s;
    const stale = player(); tick(); const pending = player().state;
    act(() => stale.onApplied(stale.state)); tick();
    present(); evidence();
    expect(errors, `last applied ${lastApplied}, next controller ${player().state.receiver_guide.elapsed_s}`).toEqual([]);
    expect(player().state.receiver_guide.elapsed_s).toBe(pending.receiver_guide.elapsed_s);
    for (let i = 0; i < 700 && player().state.receiver_guide.status !== 'finished'; i++) { act(() => { frame(i % 2 ? 97 : 73); frame(97); }); present(); }
    evidence();
    expect(errors).toEqual([]); expect(player().state.receiver_guide).toMatchObject({ status: 'finished', elapsed_s: 25, receipt_verified: true });
    const actual = JSON.parse(canvas.dataset.castStrandObservation ?? '{}');
    expect(actual.material.mesh_uuid).toBe(f.mold.receiver.uuid); expect(actual.total_mesh_volume_m3).toBeCloseTo(8e-6, 12);
    expect(actual.receiver_guide.load_transfer.accepted_receipt.accepted_at_s).toBe(4);
    expect(actual.receiver_guide.load_transfer.held_s).toBe(21); expect(actual.receiver_guide.target_contact.valid).toBe(true);
    expect(trace.some(row => row.requested_s === 4 && row.accepted)).toBe(true);
    expect(actual.originals_preserved).toBe(true); expect(actual.elapsed_s).toBe(31); expect(actual.post_finish.total_elapsed_s).toBe(34);
  } finally { cleanup(); visibility.mockRestore(); vi.unstubAllGlobals(); viewport.dispose(); controls.dispose(); f.cleanup(); }
}, 120000);
