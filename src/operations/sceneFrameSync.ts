import { create } from 'zustand';
import { ApiResponseError, CommandConflict, CommandTransportError, getSceneFrame, sendSceneCommand } from '../api';
import type { CommandEnvelope, SceneCommandReceipt, SimulationCommand } from '../api';
import type { ApiWorld } from '../contracts';
import type { FactorySceneFrame } from './sceneFrame';
import { projectFactoryScene } from './scene/factorySceneAdapter';
import type { FactorySceneProjection } from './scene/factorySceneAdapter';
import { equalData, requireMotion } from './scene/motion/errors';
import { useNavigationStore } from './navigation';

export type SceneFrameApi = {
  readonly getSceneFrame: () => Promise<string | Uint8Array>;
  readonly sendCommandReceipt: (command: CommandEnvelope) => Promise<SceneCommandReceipt>;
};
export type SceneFrameState = {
  readonly world: ApiWorld | null;
  readonly sceneFrame: FactorySceneFrame | null;
  readonly projection: FactorySceneProjection | null;
  readonly lastReceipt: SceneCommandReceipt | null;
  readonly resyncCount: number;
  readonly busy: boolean;
  readonly fetching: boolean;
  readonly error: string | null;
  readonly unavailable: boolean;
  readonly stale: boolean;
  readonly receivedAt: number | null;
  readonly revision: number;
  readonly appliedRevision: number | null;
  readonly appliedRunId: string | null;
  readonly replayed: boolean;
  readonly refresh: () => Promise<void>;
  readonly command: (command: SimulationCommand) => Promise<void>;
  readonly acquirePolling: () => () => void;
};

/** Task18 projects once without a prior scope. Retain its continuity rules here across full GETs,
 * including resync: a new run may change pinned data; a same-run full read cannot erase history. */
function continuity(next: FactorySceneProjection, previous: FactorySceneProjection): void {
  const frame = next.sourceFrame, old = previous.sourceFrame;
  const run = frame.world.run, prior = old.world.run;
  if (run.id !== prior.id) return;
  requireMotion(run.bundle_id === prior.bundle_id && run.bundle_hash === prior.bundle_hash, 'scope_changed', 'bundle');
  requireMotion(run.revision >= prior.revision, 'stale_frame', 'revision');
  requireMotion(run.elapsed_ms >= prior.elapsed_ms, 'stale_frame', 'confirmed_time');
  if (run.revision === prior.revision) {
    requireMotion(equalData(frame, old), 'revision_conflict', 'revision');
    return;
  }
  requireMotion(equalData(frame.layout, old.layout), 'pinned_context_changed', 'layout');
  requireMotion(equalData(frame.asset_bindings, old.asset_bindings), 'pinned_context_changed', 'asset_bindings');
  for (const version of frame.world.material_versions) {
    const priorVersion = old.world.material_versions.find(v => v.id === version.id);
    requireMotion(priorVersion === undefined || equalData(version, priorVersion), 'version_conflict', version.id);
  }
  for (const current of next.materials) {
    const before = previous.materials.find(m => m.material.id === current.material.id);
    if (before === undefined) continue;
    const envelope = frame.authorizations.find(a => a.material.material_id === current.material.id);
    const boundary = envelope?.boundary;
    if (before.version.id === current.version.id && equalData(before.attachment, current.attachment)) {
      if (boundary == null) continue;
      const priorEnvelope = old.authorizations.find(a => a.material.material_id === current.material.id);
      requireMotion(run.elapsed_ms === prior.elapsed_ms && priorEnvelope?.boundary != null &&
        equalData({ ...envelope, revision: 0 }, { ...priorEnvelope, revision: 0 }) &&
        equalData(frame.world.attachments.find(a => a.id === boundary.released_attachment_id),
          old.world.attachments.find(a => a.id === boundary.released_attachment_id)) &&
        before.pose !== null && current.pose !== null &&
        equalData({ ...current.pose, revision: 0 }, { ...before.pose, revision: 0 }), 'unverified_boundary', current.material.id);
      continue;
    }
    requireMotion(boundary != null && boundary.at_ms === run.elapsed_ms &&
      boundary.released_attachment_id === before.attachment?.id && boundary.acquired_attachment_id === current.attachment?.id &&
      boundary.previous_material.material_id === before.material.id && boundary.previous_material.material_version_id === before.version.id,
    'unverified_boundary', current.material.id);
    const released = frame.world.attachments.find(a => a.id === boundary.released_attachment_id);
    requireMotion(released !== undefined && before.attachment !== null &&
      equalData({ ...released, released_at_ms: null }, { ...before.attachment, released_at_ms: null }) &&
      boundary.previous_anchor.owner_id === before.custodian?.owner_id && boundary.previous_anchor.socket_id === before.custodian?.socket_id,
    'unverified_boundary', current.material.id);
    if (before.pose !== null) requireMotion(equalData(boundary.previous_material, before.pose.material), 'unverified_boundary', current.material.id);
  }
}

function message(error: unknown): string {
  if (error instanceof Error) return error.message;
  return 'scene_frame_unavailable: 서버 응답을 확인하지 못했습니다.';
}
const sameIntent = (a: SimulationCommand, b: SimulationCommand): boolean => a.action === b.action &&
  (('speed' in a ? a.speed : undefined) === ('speed' in b ? b.speed : undefined)) &&
  (('scenario' in a ? a.scenario : undefined) === ('scenario' in b ? b.scenario : undefined));
type Request = Readonly<{ generation: number; sequence: number }>;

export function createSceneFrameStore(api: SceneFrameApi = { getSceneFrame, sendCommandReceipt: sendSceneCommand }) {
  let owners = 0, pollingEpoch = 0, sequence = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let activeRead: Request | null = null;
  let uncertain: CommandEnvelope | null = null;
  let pendingPause: CommandEnvelope | null = null;
  let barrier: Readonly<{ receipt: SceneCommandReceipt; command: CommandEnvelope }> | null = null;
  let readError: unknown;
  const retired = new Set<string>();
  return create<SceneFrameState>((set, get) => {
    const fail = (error: unknown): void => set({ stale: true, error: message(error),
      unavailable: error instanceof ApiResponseError && error.status === 503 });
    const currentRequest = (request: Request): boolean => request.generation === get().revision && activeRead === request;
    const invalidate = (): void => {
      activeRead = null;
      set({ revision: get().revision + 1, fetching: false });
    };
    const read = async (): Promise<boolean> => {
      const request: Request = { generation: get().revision, sequence: ++sequence };
      activeRead = request;
      readError = undefined;
      set({ fetching: true });
      try {
        let raw: string | Uint8Array;
        try { raw = await api.getSceneFrame(); }
        catch (error) {
          if (!currentRequest(request)) return false;
          if (!(error instanceof CommandConflict) || error.code !== 'resync_required') throw error;
          set({ stale: true, error: message(error), resyncCount: get().resyncCount + 1 });
          raw = await api.getSceneFrame(); // No cursor/base: every transport read is a full GET.
        }
        if (!currentRequest(request)) return false;
        const result = projectFactoryScene(raw);
        if (result.status === 'rejected') throw result.error.cause ?? new Error(`${result.error.code}: ${result.error.reference}`);
        const projection = result.projection, frame = projection.sourceFrame, run = frame.world.run;
        requireMotion(!retired.has(run.id), 'retired_run', run.id);
        const previous = get().projection;
        if (previous) continuity(projection, previous);
        if (barrier !== null && !retired.has(barrier.receipt.applied_run_id)) {
          const { receipt, command } = barrier;
          const appliedRun = run.id === receipt.applied_run_id;
          // Reset/scenario must leave the originating run, even when their receipt is replayed.
          // Historical non-reset replays may confirm the unchanged live run through a valid GET.
          const historicalReplay = receipt.replayed && command.action !== 'reset' && command.action !== 'scenario';
          requireMotion(appliedRun ? run.revision >= receipt.applied_revision : run.id !== command.run_id || historicalReplay,
            'receipt_pending', `${receipt.applied_run_id}/${receipt.applied_revision}`);
        }
        const changedRun = previous !== null && previous.frame.run_id !== run.id;
        const gap = previous !== null && !changedRun && run.revision - previous.frame.revision >= 256;
        if (changedRun) retired.add(previous.frame.run_id);
        const duplicate = previous !== null && !changedRun && run.revision === previous.frame.revision;
        // The receipt run may have been replaced before it was ever published here.
        if (barrier !== null && barrier.receipt.applied_run_id !== run.id) retired.add(barrier.receipt.applied_run_id);
        barrier = null;
        if (changedRun) invalidate();
        set({ world: duplicate ? previous.sourceFrame.world : frame.world,
          sceneFrame: duplicate ? previous.sourceFrame : frame, projection: duplicate ? previous : projection,
          receivedAt: duplicate ? get().receivedAt : Date.now(), stale: false, error: null, unavailable: false,
          resyncCount: get().resyncCount + (gap ? 1 : 0) });
        useNavigationStore.getState().revalidate(frame.world);
        return true;
      } catch (error) {
        if (currentRequest(request)) { readError = error; fail(error); }
        return false;
      } finally {
        if (activeRead === request) { activeRead = null; set({ fetching: false }); }
      }
    };
    const refresh = async (): Promise<void> => {
      if (get().busy || activeRead !== null) return;
      await read();
    };
    const poll = async (epoch: number): Promise<void> => {
      await refresh();
      if (owners > 0 && epoch === pollingEpoch) timer = setTimeout(() => void poll(epoch), get().world?.run.playing ? 250 : 1000);
    };
    const send = async (envelope: CommandEnvelope): Promise<SceneCommandReceipt> => {
      for (let attempt = 0; ; attempt += 1) {
        try {
          const receipt = await api.sendCommandReceipt(envelope);
          requireMotion(receipt.command_id === envelope.command_id, 'receipt_mismatch', 'command_id');
          set({ lastReceipt: receipt, appliedRunId: receipt.applied_run_id, appliedRevision: receipt.applied_revision, replayed: receipt.replayed });
          return receipt;
        } catch (error) {
          if (!(error instanceof CommandTransportError) || attempt >= 1) throw error;
        }
      }
    };
    const receiptRead = async (receipt: SceneCommandReceipt, command: CommandEnvelope): Promise<void> => {
      // This barrier survives every failed GET. Only a validated full-frame publication clears it.
      // Replay metadata alone cannot distinguish a new applied run from historical receipt data.
      barrier = { receipt, command };
      if (!await read()) throw readError ?? new Error('receipt_pending: complete frame required');
    };
    return {
      world: null, sceneFrame: null, projection: null, lastReceipt: null, resyncCount: 0,
      busy: false, fetching: false, error: null, unavailable: false, stale: true, receivedAt: null,
      revision: 0, appliedRevision: null, appliedRunId: null, replayed: false,
      refresh,
      acquirePolling: () => {
        owners += 1;
        if (owners === 1) void poll(++pollingEpoch);
        let released = false;
        return () => {
          if (released) return;
          released = true; owners -= 1;
          if (owners === 0) {
            pollingEpoch += 1; clearTimeout(timer);
            if (!get().busy) invalidate();
          }
        };
      },
      command: async intent => {
        if (get().busy || get().unavailable) return;
        if (uncertain && !sameIntent(uncertain, intent)) {
          fail(new Error('이전 명령 응답이 확인되지 않았습니다. 같은 명령을 다시 눌러 결과를 확인해 주세요.')); return;
        }
        const world = get().world;
        if (!world) { fail(new Error('현재 실행을 먼저 불러와 주세요.')); return; }
        if (!uncertain && get().stale) { fail(new Error('명령 전 현재 실행을 다시 확인해 주세요.')); return; }
        const resets = intent.action === 'reset' || intent.action === 'scenario';
        let envelope: CommandEnvelope = uncertain ?? { ...intent, run_id: world.run.id, command_id: crypto.randomUUID(),
          ...(resets ? { expected_revision: world.run.revision } : {}) };
        const commandRun = envelope.run_id;
        const needsPause = !uncertain || pendingPause !== null;
        invalidate(); clearTimeout(timer); ++pollingEpoch;
        set({ busy: true, stale: true });
        const pause = async (): Promise<void> => {
          const current = get().world;
          if (current?.run.id !== commandRun) throw new CommandConflict('다른 실행으로 변경되어 명령을 재실행하지 않았습니다.', 'stale_run');
          if (!pendingPause && !current.run.playing) return;
          pendingPause ??= { action: 'pause', run_id: commandRun, command_id: crypto.randomUUID() };
          uncertain = envelope;
          const pauseCommand = pendingPause;
          const receipt = await send(pauseCommand);
          pendingPause = null; uncertain = null;
          await receiptRead(receipt, pauseCommand);
          const stable = get().world;
          if (stable?.run.id !== commandRun || stable.run.playing) throw new CommandConflict('초기화 전 같은 실행의 정지 상태를 확인하지 못했습니다.', 'stale_run');
          envelope = { ...envelope, expected_revision: stable.run.revision };
        };
        try {
          if (resets && needsPause) await pause();
          for (let conflicts = 0; ; conflicts += 1) {
            let receipt: SceneCommandReceipt;
            try {
              uncertain = envelope;
              receipt = await send(envelope);
            } catch (error) {
              if (error instanceof CommandTransportError) throw error;
              uncertain = null;
              if (!(error instanceof CommandConflict)) throw error;
              if (error.code === 'resync_required') set({ resyncCount: get().resyncCount + 1 });
              if (!await read()) {
                // Propagate the typed GET failure; retain the POST conflict as its context.
                if (readError instanceof Error) { readError.cause = error; throw readError; }
                throw error;
              }
              if (!resets || error.code !== 'stale_revision' || conflicts >= 2) throw error;
              if (get().world?.run.id !== commandRun) throw new CommandConflict('다른 실행으로 변경되어 명령을 재실행하지 않았습니다.', 'stale_run');
              await pause();
              envelope = { ...envelope, command_id: crypto.randomUUID(), expected_revision: get().world!.run.revision };
              continue;
            }
            uncertain = null;
            // A successful POST must never re-enter the POST conflict/retry path.
            await receiptRead(receipt, envelope);
            break;
          }
        } catch (error) {
          if (!(error instanceof CommandTransportError)) { uncertain = null; pendingPause = null; }
          fail(error);
        } finally {
          set({ busy: false });
          if (owners > 0) {
            clearTimeout(timer);
            const epoch = ++pollingEpoch;
            timer = setTimeout(() => void poll(epoch), get().world?.run.playing ? 250 : 1000);
          }
        }
      },
    };
  });
}
