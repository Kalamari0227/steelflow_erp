import { afterEach, describe, expect, it, vi } from 'vitest';
import corpus from '../shared/fixtures/scene-frame-v1-cases.json';
import { CanonicalUnavailable, CommandTransportError } from './api';
import { useNavigationStore } from './operations/navigation';
import type { CommandReply, World } from './contracts';
import { createWorldStore, renderElapsed } from './store';
import { deferred, testReply, testWorld } from './operations/testWorld';

describe('authoritative world updates', () => {
  it('rejects old polling response after command completion', async () => {
    const poll = deferred<World>();
    const store = createWorldStore({ getWorld: () => poll.promise, sendCommand: async () => testReply(testWorld(1)) });
    store.setState({ world: testWorld() });
    const pending = store.getState().refresh();
    await store.getState().command({ action: 'step' });
    poll.resolve(testWorld());
    await pending;
    expect(store.getState().world?.run.revision).toBe(1);
  });
  it('preserves the last snapshot and receive time on outage then recovers', async () => {
    const getWorld = vi.fn<() => Promise<World>>().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(testWorld(4));
    const store = createWorldStore({ getWorld, sendCommand: async () => testReply(testWorld()) });
    store.setState({ world: testWorld(3), receivedAt: 100 });
    await store.getState().refresh();
    expect([store.getState().world?.run.revision, store.getState().receivedAt, store.getState().stale]).toEqual([3, 100, true]);
    expect(store.getState().error).not.toBeNull();
    await store.getState().refresh();
    expect([store.getState().world?.run.revision, store.getState().stale, store.getState().error]).toEqual([4, false, null]);
  });
  it('coalesces duplicate clicks during a pending mutation', async () => {
    const result = deferred<CommandReply>();
    const sendCommand = vi.fn(() => result.promise);
    const store = createWorldStore({ getWorld: async () => testWorld(), sendCommand });
    store.setState({ world: testWorld() });
    const first = store.getState().command({ action: 'step' });
    await store.getState().command({ action: 'step' });
    expect(sendCommand).toHaveBeenCalledTimes(1);
    result.resolve(testReply(testWorld(1)));
    await first;
    expect(store.getState().busy).toBe(false);
  });
  it('caps rendering extrapolation and immediately freezes stale snapshots', () => {
    const world = testWorld();
    const playing = { ...world, run: { ...world.run, playing: true, speed: 4 as const } };
    expect(renderElapsed({ world: playing, receivedAt: 100, stale: false }, 1000)).toBe(1400);
    expect(renderElapsed({ world: playing, receivedAt: 100, stale: true }, 1000)).toBe(0);
  });
});

it.each(['/', '/?transport=legacy', '/?transport=scene', '/?view=scene'] as const)('selects the real App singleton transport once from %s', async url => {
  const previousUrl = window.location.href;
  window.history.replaceState(null, '', url);
  vi.resetModules();
  const fetch = transport(async r => response(new URL(r.url).pathname.endsWith('/world') ? factoryWorld : strictRaw));
  try {
    const { useWorldStore } = await import('./store');
    const initialActions = useWorldStore.getState();
    await useWorldStore.getState().refresh();
    expect(useWorldStore.getState().error).toBeNull();
    expect(useWorldStore.getState().world?.schema_version).toBe(3);
    const selectedTransport = new URL(url, window.location.origin).searchParams.get('transport');
    const scene = selectedTransport === 'scene';
    if (scene) {
      expect(useWorldStore.getState().world).toBe(useWorldStore.getState().sceneFrame?.world);
      expect(useWorldStore.getState().sceneFrame).toBe(useWorldStore.getState().projection?.sourceFrame);
      expect(fetch.mock.calls[0]![0].cache).toBe('no-store');
    } else expect(useWorldStore.getState().sceneFrame).toBeNull();
    const { connectNavigationUrl, parseNavigation, useNavigationStore: navigation } = await import('./operations/navigation');
    const disconnectNavigation = connectNavigationUrl();
    try {
      for (const view of ['2d', '3d'] as const) {
        navigation.getState().setView(view);
        const query = new URLSearchParams(window.location.search);
        expect(parseNavigation(window.location.search).navigation.view).toBe(view);
        expect(query.get('transport')).toBe(selectedTransport);
      }
    } finally { disconnectNavigation(); }
    // Later URL changes do not switch the already-created App store or its actions.
    window.history.replaceState(null, '', scene ? '/' : '/?transport=scene');
    await useWorldStore.getState().refresh();
    expect(paths(fetch)).toEqual(Array(2).fill(scene ? '/api/v1/scene-frame' : '/api/v1/world'));
    expect(useWorldStore.getState().refresh).toBe(initialActions.refresh);
    expect(useWorldStore.getState().acquirePolling).toBe(initialActions.acquirePolling);
    if (scene) {
      const before = useWorldStore.getState();
      fetch.mockImplementation(async () => response({ code: 'scene_frame_unavailable', detail: 'projection not admitted' }, 503));
      await useWorldStore.getState().refresh();
      expect(useWorldStore.getState().world).toBe(before.world);
      expect(useWorldStore.getState().error).toContain('projection not admitted');
      expect(useWorldStore.getState().unavailable).toBe(true);
      expect(paths(fetch).every(p => p === '/api/v1/scene-frame')).toBe(true);
    }
  } finally { window.history.replaceState(null, '', previousUrl); vi.resetModules(); }
});

const strictRaw = corpus.cases.find(c => c.id === 'real_mobile_authority')!.raw;
const factoryWorld = JSON.parse(strictRaw).world;
const response = (body: unknown, status = 200): Response => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { status, headers: { 'Content-Type': 'application/json' } });
function transport(handler: (request: Request) => Promise<Response>) {
  const NativeRequest = globalThis.Request;
  vi.stubGlobal('Request', class extends NativeRequest {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(typeof input === 'string' ? new URL(input, window.location.origin) : input, init);
    }
  });
  const fetch = vi.fn(handler);
  vi.stubGlobal('fetch', fetch);
  return fetch;
}
const paths = (fetch: ReturnType<typeof transport>) => fetch.mock.calls.map(([r]) => new URL(r.url).pathname);
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('declared world and atomic sources', () => {
  it('uses the original world API and preserves actions and independently selected sources', async () => {
    const fetch = transport(async r => response(r.method === 'POST' ? testReply(testWorld(1)) : testWorld()));
    const store = createWorldStore();
    const actions = store.getState();
    await store.getState().refresh();
    expect(paths(fetch)).toEqual(['/api/v1/world']);
    expect(store.getState().world?.schema_version).toBe(2);
    expect(store.getState().sceneFrame).toBeNull();
    expect(store.getState().refresh).toBe(actions.refresh);
    expect(store.getState().acquirePolling).toBe(actions.acquirePolling);
    expect(store.getState().command).toBe(actions.command);
    await store.getState().command({ action: 'step' });
    expect(store.getState().world?.run.revision).toBe(1);
    expect(store.getState().appliedRevision).toBe(1);
    expect(store.getState().busy).toBe(false);
    fetch.mockImplementation(async r => response(new URL(r.url).pathname.endsWith('/world') ? factoryWorld : strictRaw));
    const other = createWorldStore({ source: 'scene' });
    await other.getState().refresh();
    expect(other.getState().world?.schema_version).toBe(3);
    expect(store.getState().world?.schema_version).toBe(2);
    expect(store.getState().projection).toBeNull();
  });

  it('explicit scene publishes only its complete frame scope without an independent world read', async () => {
    const raw = strictRaw.replaceAll('factory-contract-run', 'current-scene-run');
    const fetch = transport(async r => response(new URL(r.url).pathname.endsWith('/world') ? factoryWorld : raw));
    const store = createWorldStore({ source: 'scene' });
    const published: string[] = [];
    const release = store.subscribe(s => {
      if (s.world) {
        expect(s.world).toBe(s.sceneFrame?.world);
        expect(s.sceneFrame).toBe(s.projection?.sourceFrame);
        published.push(s.world.run.id);
      }
    });
    await store.getState().refresh();
    release();
    expect(published.length).toBeGreaterThan(0);
    expect(new Set(published)).toEqual(new Set(['current-scene-run']));
    expect(useNavigationStore.getState().selection.run_id).toBe('current-scene-run');
    expect(paths(fetch)).toEqual(['/api/v1/scene-frame']);
  });

  it('keeps atomic receipt validation and current scope reads with explicit scene selection', async () => {
    let sceneReads = 0, posts = 0;
    const fetch = transport(async r => {
      if (r.method === 'POST') {
        posts += 1;
        const command = await r.json();
        return response({ schema_version: 3, command_id: posts === 1 ? 'wrong-command' : command.command_id,
          applied_run_id: 'applied-reset-run', applied_revision: 0, replayed: false });
      }
      if (new URL(r.url).pathname.endsWith('/world')) return response(factoryWorld);
      sceneReads += 1;
      return response(sceneReads <= 2 ? strictRaw : strictRaw.replaceAll('factory-contract-run', 'current-successor'));
    });
    const store = createWorldStore({ source: 'scene' });
    await store.getState().refresh();
    const before = store.getState().world;
    await store.getState().command({ action: 'step' });
    expect(store.getState().error).toContain('receipt_mismatch');
    expect(store.getState().world).toBe(before);
    expect(store.getState().lastReceipt).toBeNull();
    expect(sceneReads).toBe(1);
    await store.getState().refresh();
    await store.getState().command({ action: 'reset' });
    expect(store.getState().lastReceipt?.applied_run_id).toBe('applied-reset-run');
    expect(store.getState().world?.run.id).toBe('current-successor');
    expect(store.getState().world).toBe(store.getState().sceneFrame?.world);
    expect(store.getState().stale).toBe(false);
    expect(paths(fetch).filter(p => p.endsWith('/world'))).toHaveLength(0);
  });

  it('keeps explicit scene after invalid frames and unavailable responses, then recovers', async () => {
    const fetch = transport(vi.fn<() => Promise<Response>>()
      .mockResolvedValueOnce(response(strictRaw.replace('"schema_version":1', '"schema_version":1,"schema_version":1')))
      .mockResolvedValueOnce(response({ code: 'canonical_bundle_unavailable' }, 503))
      .mockResolvedValueOnce(response(strictRaw)));
    const store = createWorldStore({ source: 'scene' });
    await store.getState().refresh();
    expect(store.getState().world).toBeNull();
    expect(store.getState().error).toContain('duplicate');
    await store.getState().refresh();
    expect(store.getState().unavailable).toBe(true);
    await store.getState().command({ action: 'step' });
    await store.getState().refresh();
    expect(store.getState().world?.schema_version).toBe(3);
    expect(store.getState().unavailable).toBe(false);
    expect(paths(fetch)).toEqual(['/api/v1/scene-frame', '/api/v1/scene-frame', '/api/v1/scene-frame']);
  });

  it('preserves canonical world unavailability and retries on the next owner poll', async () => {
    vi.useFakeTimers();
    const fetch = transport(vi.fn<() => Promise<Response>>()
      .mockResolvedValueOnce(response({ code: 'canonical_bundle_unavailable' }, 503))
      .mockResolvedValueOnce(response(testWorld())));
    const store = createWorldStore();
    const release = store.getState().acquirePolling();
    try {
      await vi.waitFor(() => expect(store.getState().unavailable).toBe(true));
      expect(store.getState().error).toBe(new CanonicalUnavailable().message);
      expect(store.getState().stale).toBe(true);
      await store.getState().command({ action: 'step' });
      expect(fetch).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1000);
      expect(store.getState().world?.schema_version).toBe(2);
      expect(store.getState().error).toBeNull();
      expect(store.getState().unavailable).toBe(false);
      expect(paths(fetch)).toEqual(['/api/v1/world', '/api/v1/world']);
    } finally { release(); }
  });

  it('rejects malformed world data and recovers from transport failures without changing source', async () => {
    const fetch = transport(vi.fn<() => Promise<Response>>()
      .mockResolvedValueOnce(response({ schema_version: 3 }))
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(response(testWorld())));
    const store = createWorldStore();
    await store.getState().refresh();
    expect(store.getState().world).toBeNull();
    expect(store.getState().error).not.toBeNull();
    await store.getState().refresh();
    expect(store.getState().fetching).toBe(false);
    await store.getState().refresh();
    expect(store.getState().world?.schema_version).toBe(2);
    expect(paths(fetch)).toEqual(['/api/v1/world', '/api/v1/world', '/api/v1/world']);
  });

  const sourceFrame = (revision: number): string => {
    const f = JSON.parse(strictRaw);
    f.world.run.revision = revision; f.world.kpis.revision = revision;
    for (const authorization of f.authorizations) authorization.revision = revision;
    return JSON.stringify(f);
  };

  describe.each(['world', 'scene'] as const)('%s polling ownership', source => {
    const snapshot = (revision: number) => source === 'world' ? testWorld(revision) : sourceFrame(revision);
    const path = source === 'world' ? '/api/v1/world' : '/api/v1/scene-frame';
    it.each(['success', 'failure'] as const)('ignores disposed startup %s results after reacquisition', async abandoned => {
      vi.useFakeTimers();
      const first = deferred<Response>(), second = deferred<Response>();
      const fetch = transport(vi.fn<() => Promise<Response>>().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
        .mockImplementation(async () => response(snapshot(1))));
      const store = createWorldStore({ source });
      const release = store.getState().acquirePolling();
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
      await store.getState().refresh();
      await store.getState().command({ action: 'step' });
      expect(fetch).toHaveBeenCalledTimes(1);
      release(); release();
      expect(store.getState().fetching).toBe(false);
      const releaseAgain = store.getState().acquirePolling();
      const releaseOtherOwner = store.getState().acquirePolling();
      try {
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
        second.resolve(response(snapshot(0)));
        await vi.waitFor(() => expect(store.getState().world?.run.revision).toBe(0));
        first.resolve(abandoned === 'failure' ? response({ code: 'canonical_bundle_unavailable' }, 503) : response(snapshot(99)));
        await vi.advanceTimersByTimeAsync(0);
        expect(store.getState().world?.run.revision).toBe(0);
        expect(store.getState().error).toBeNull();
        expect(store.getState().unavailable).toBe(false);
        releaseAgain();
        await vi.advanceTimersByTimeAsync(1000);
        expect(store.getState().world?.run.revision).toBe(1);
        expect(paths(fetch)).toEqual([path, path, path]);
        releaseOtherOwner();
        await vi.advanceTimersByTimeAsync(5000);
        expect(fetch).toHaveBeenCalledTimes(3);
      } finally { releaseAgain(); releaseOtherOwner(); }
    });

    it('does not let an abandoned startup clear replacement fetching state', async () => {
      const old = deferred<Response>(), current = deferred<Response>();
      const fetch = transport(vi.fn<() => Promise<Response>>().mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise));
      const store = createWorldStore({ source });
      const pending = store.getState().refresh();
      const release = store.getState().acquirePolling();
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
      release();
      const reacquired = store.getState().acquirePolling();
      try {
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
        old.resolve(response(snapshot(99)));
        await pending;
        expect(store.getState().world).toBeNull();
        expect(store.getState().fetching).toBe(true);
        current.resolve(response(snapshot(0)));
        await vi.waitFor(() => expect(store.getState().world?.run.revision).toBe(0));
        expect(paths(fetch)).toEqual([path, path]);
      } finally { reacquired(); }
    });
  });

  it.each(['read', 'command', 'partial-command'] as const)('preserves validated world3 %s behavior on the original world API', async source => {
    const fetch = transport(async () => response(testWorld()));
    const store = createWorldStore();
    await store.getState().refresh();
    const before = store.getState();
    fetch.mockImplementation(async r => {
      if (source === 'read') return response(factoryWorld);
      const command = await r.json();
      const metadata = { command_id: command.command_id, applied_run_id: factoryWorld.run.id, applied_revision: 0, replayed: false };
      return response(source === 'command' ? { ...factoryWorld, ...metadata } : { schema_version: 3, ...metadata });
    });
    if (source === 'read') await store.getState().refresh();
    else await store.getState().command({ action: 'step' });
    if (source === 'partial-command') {
      expect(store.getState().world).toBe(before.world);
      expect(store.getState().receivedAt).toBe(before.receivedAt);
      expect(store.getState().appliedRevision).toBeNull();
      expect(store.getState().stale).toBe(true);
      expect(store.getState().error).not.toBeNull();
    } else {
      expect(store.getState().world?.schema_version).toBe(3);
      expect(store.getState().world?.materials).toEqual(factoryWorld.materials);
      expect(store.getState().stale).toBe(false);
      expect(store.getState().error).toBeNull();
      if (source === 'command') expect(store.getState().appliedRunId).toBe(factoryWorld.run.id);
    }
    expect(store.getState().projection).toBeNull();
    expect(paths(fetch).every(p => p !== '/api/v1/scene-frame')).toBe(true);
  });

  it('keeps stale reads and duplicate commands safe on the world source', async () => {
    const read = deferred<Response>(), reply = deferred<Response>();
    const fetch = transport(async () => response(testWorld()));
    const store = createWorldStore();
    await store.getState().refresh();
    fetch.mockImplementation(r => r.method === 'POST' ? reply.promise : read.promise);
    const pendingRead = store.getState().refresh();
    const pendingCommand = store.getState().command({ action: 'step' });
    await store.getState().command({ action: 'step' });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    reply.resolve(response(testReply(testWorld(1))));
    await pendingCommand;
    read.resolve(response(testWorld()));
    await pendingRead;
    expect(store.getState().world?.run.revision).toBe(1);
    expect(store.getState().busy).toBe(false);
    expect(store.getState().fetching).toBe(false);
  });
});

it('uses real command paths and extracts authoritative receipts while retaining distinct HTTP errors', async () => {
  const { sendSceneCommand, getSceneFrame } = await import('./api');
  const NativeRequest = globalThis.Request;
  class BrowserRequest extends NativeRequest {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(typeof input === 'string' ? new URL(input, window.location.origin) : input, init);
    }
  }
  vi.stubGlobal('Request', BrowserRequest);
  const requests: Request[] = [];
  let body: unknown = { schema_version: 3, command_id: 'same-id', applied_run_id: 'applied-run', applied_revision: 7, replayed: true, run: { id: 'unrelated response world' } };
  let status = 200;
  vi.stubGlobal('fetch', vi.fn(async (request: Request) => {
    requests.push(request.clone());
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }));
  try {
    const envelope = { action: 'step' as const, run_id: 'run', command_id: 'same-id' };
    expect(await sendSceneCommand(envelope)).toEqual({ command_id: 'same-id', applied_run_id: 'applied-run', applied_revision: 7, replayed: true });
    expect(new URL(requests[0]!.url).pathname).toBe('/api/v1/simulation/step');
    expect(await requests[0]!.json()).toEqual({ run_id: 'run', command_id: 'same-id', steps: 1 });
    await sendSceneCommand({ action: 'scenario', scenario: 'DELAY', run_id: 'run', command_id: 'same-id', expected_revision: 6 });
    expect(new URL(requests[1]!.url).pathname).toBe('/api/v1/scenarios/DELAY/activate');
    expect(await requests[1]!.json()).toEqual({ run_id: 'run', command_id: 'same-id', expected_revision: 6 });
    for (const code of ['resync_required', 'stale_run', 'stale_revision', 'scene_schema_unsupported', 'idempotency_conflict']) {
      status = 409; body = { code, detail: 'original server detail' };
      await expect(sendSceneCommand(envelope)).rejects.toMatchObject({ status: 409, code, detail: 'original server detail' });
    }
    status = 405; body = { code: 'preview_readonly' };
    await expect(sendSceneCommand(envelope)).rejects.toMatchObject({ status: 405, code: 'preview_readonly' });
    status = 503; body = { code: 'scene_frame_unavailable', detail: 'projection invalid' };
    await expect(getSceneFrame()).rejects.toMatchObject({ status: 503, code: 'scene_frame_unavailable', detail: 'projection invalid' });
    expect(new URL(requests.at(-1)!.url).pathname).toBe('/api/v1/scene-frame');
  } finally { vi.unstubAllGlobals(); }
});


it('attempt2 regression: default public store preserves original world3 consumers without scene discovery', async () => {
  const fetch = transport(async r => new URL(r.url).pathname.endsWith('/world') ? response(factoryWorld) : response({ code: 'http_404' }, 404));
  const store = createWorldStore();
  await store.getState().refresh();
  expect(store.getState().world).toEqual(factoryWorld);
  expect(store.getState().sceneFrame).toBeNull();
  expect(store.getState().stale).toBe(false);
  expect(paths(fetch)).toEqual(['/api/v1/world']);
});


it.each([404, 503])('explicit scene first GET %i never probes or falls back to a working world endpoint', async status => {
  const fetch = transport(async r => new URL(r.url).pathname.endsWith('/world') ? response(factoryWorld)
    : response({ code: `http_${status}`, detail: 'scene rejected' }, status));
  const store = createWorldStore({ source: 'scene' });
  await store.getState().refresh();
  expect(store.getState().world).toBeNull();
  expect(store.getState().projection).toBeNull();
  expect(store.getState().error).toContain(`http_${status}`);
  expect(store.getState().unavailable).toBe(status === 503);
  await store.getState().command({ action: 'step' });
  await store.getState().refresh();
  expect(paths(fetch)).toEqual(['/api/v1/scene-frame', '/api/v1/scene-frame']);
});

it('defaults to the original world API without a browser and allows explicit source injection', async () => {
  const NativeRequest = globalThis.Request;
  const fetch = vi.fn(async (_request: Request) => response(factoryWorld));
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('window', undefined);
  // Absolute Request URLs are supplied here because there is no browser origin.
  vi.stubGlobal('Request', class extends NativeRequest {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(typeof input === 'string' ? new URL(input, 'http://localhost') : input, init);
    }
  });
  const store = createWorldStore({ source: 'world', api: { getWorld: async () => factoryWorld, sendCommand: async () => { throw new Error('unexpected POST'); } } });
  const serverDefault = createWorldStore();
  await store.getState().refresh();
  await serverDefault.getState().refresh();
  expect(store.getState().world?.schema_version).toBe(3);
  expect(serverDefault.getState().world?.schema_version).toBe(3);
  expect(serverDefault.getState().sceneFrame).toBeNull();
  expect(paths(fetch)).toEqual(['/api/v1/world']);
  const scene = createWorldStore({ source: 'scene', api: { getSceneFrame: async () => strictRaw, sendCommandReceipt: async () => { throw new Error('unexpected POST'); } } });
  await scene.getState().refresh();
  expect(scene.getState().world).toBe(scene.getState().sceneFrame?.world);
});


it.each([
  { first: { action: 'play' }, different: { action: 'play', speed: 2 } },
  { first: { action: 'play', speed: 2 }, different: { action: 'play' } },
] as const)('world protocol refuses changed lost play intent $first to $different', async ({ first, different }) => {
  const sendCommand = vi.fn().mockRejectedValueOnce(new CommandTransportError('lost'))
    .mockRejectedValueOnce(new CommandTransportError('lost')).mockResolvedValueOnce(testReply(testWorld(1), true));
  const store = createWorldStore({ source: 'world', api: { getWorld: async () => testWorld(), sendCommand } });
  await store.getState().refresh();
  await store.getState().command(first);
  const original = structuredClone(sendCommand.mock.calls[0]![0]);
  await store.getState().command(different);
  expect(sendCommand).toHaveBeenCalledTimes(2);
  expect(store.getState().stale).toBe(true);
  await store.getState().command(first);
  expect(sendCommand).toHaveBeenCalledTimes(3);
  expect(sendCommand.mock.calls[2]![0]).toEqual(original);
  expect(store.getState().world?.run.revision).toBe(1);
  expect(store.getState().replayed).toBe(true);
});
