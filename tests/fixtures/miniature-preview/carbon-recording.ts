import type { CDPSession, Page, TestInfo } from '@playwright/test';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { artifact } from '../../helpers/factory';
import { captureBrowserFailures, recordJson } from '../../helpers/operations';
import { assertOwnedMutation, guardBrowserMutations, readQaIdentity } from '../../helpers/qaIdentity';

const eventNames = ['FramePresented', 'DrawFrame', 'SubmitCompositorFrame'] as const;
const packetSchema = z.object({ value: z.custom<unknown[]>(Array.isArray) });
const eventSchema = z.object({ name: z.string(), ts: z.number().finite().optional() });
type TimestampSample = { name: string; timestampUs: number };

type TraceClock = { now: () => number; wall: () => number; set: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>; clear: (timer: ReturnType<typeof setTimeout>) => void };
const traceClock: TraceClock = { now: () => performance.now(), wall: () => Date.now(), set: (fn, ms) => setTimeout(fn, ms), clear: timer => clearTimeout(timer) };
const traceStartRequest = { transferMode: 'ReportEvents' as const, bufferUsageReportingInterval: 1000,
  traceConfig: { includedCategories: ['cc', 'viz', 'benchmark', 'disabled-by-default-devtools.timeline.frame'], recordMode: 'recordUntilFull' as const, traceBufferSizeInKb: 614400 } };
type TraceStartReceipt = { request: typeof traceStartRequest; requestedAtMs: number | null; acknowledgedAtMs: number | null; errorAtMs: number | null; error: string | null };
const bufferUsageSchema = z.object({ percentFull: z.number().finite().min(0).max(1).optional(), value: z.number().finite().min(0).max(1).optional(), eventCount: z.number().finite().nonnegative().optional() });
type BufferUsageSample = { receivedAtMs: number; sinceRecorderStartMs: number; sinceStartRequestMs: number | null; sinceStartAckMs: number | null;
  status: 'valid' | 'unavailable' | 'malformed'; usageClass: 'empty' | 'partial' | 'full' | 'event-count-only' | 'unavailable' | 'malformed';
  fraction: number | null; fractionField: 'percentFull' | 'value' | null; percentFull?: number; value?: number; eventCount?: number; invalidFields?: string[] };
function createBufferUsageObserver(startedAtMs: number, start: TraceStartReceipt, clock: TraceClock = traceClock) {
  const first: BufferUsageSample[] = [], last: BufferUsageSample[] = [], sampleLimit = 32;
  const stats = { reports: 0, validReports: 0, malformedReports: 0, unavailableReports: 0, percentFullReports: 0, valueReports: 0, eventCountReports: 0,
    listenerAttachedAtMs: null as number | null, listenerDetachedAtMs: null as number | null, firstReportAtMs: null as number | null, lastReportAtMs: null as number | null };
  let peak: BufferUsageSample | null = null, peakPercentFull: BufferUsageSample | null = null, peakValue: BufferUsageSample | null = null, peakEventCount: BufferUsageSample | null = null;
  return { stats,
    attached() { stats.listenerAttachedAtMs = clock.wall(); },
    detached() { stats.listenerDetachedAtMs = clock.wall(); },
    collect(payload: unknown) {
      const receivedAtMs = clock.wall(), parsed = bufferUsageSchema.safeParse(payload);
      stats.reports++; stats.firstReportAtMs ??= receivedAtMs; stats.lastReportAtMs = receivedAtMs;
      const sample: BufferUsageSample = { receivedAtMs, sinceRecorderStartMs: receivedAtMs - startedAtMs,
        sinceStartRequestMs: start.requestedAtMs === null ? null : receivedAtMs - start.requestedAtMs,
        sinceStartAckMs: start.acknowledgedAtMs === null ? null : receivedAtMs - start.acknowledgedAtMs,
        status: 'unavailable', usageClass: 'unavailable', fraction: null, fractionField: null };
      if (!parsed.success) { stats.malformedReports++; sample.status = 'malformed'; sample.usageClass = 'malformed'; sample.invalidFields = parsed.error.issues.slice(0, 4).map(issue => String(issue.path[0] ?? '$')); }
      else {
        const data = parsed.data;
        if (data.percentFull === undefined && data.value === undefined && data.eventCount === undefined) stats.unavailableReports++;
        else {
          stats.validReports++; sample.status = 'valid'; Object.assign(sample, data);
          if (data.percentFull !== undefined) { stats.percentFullReports++; sample.fraction = data.percentFull; sample.fractionField = 'percentFull'; }
          if (data.value !== undefined) { stats.valueReports++; if (sample.fraction === null || data.value > sample.fraction) { sample.fraction = data.value; sample.fractionField = 'value'; } }
          if (data.eventCount !== undefined) stats.eventCountReports++;
          sample.usageClass = sample.fraction === null ? 'event-count-only' : sample.fraction === 0 ? 'empty' : sample.fraction === 1 ? 'full' : 'partial';
          if (sample.fraction !== null && (peak === null || sample.fraction > (peak.fraction ?? -1))) peak = sample;
          if (data.percentFull !== undefined && (peakPercentFull === null || data.percentFull > (peakPercentFull.percentFull ?? -1))) peakPercentFull = sample;
          if (data.value !== undefined && (peakValue === null || data.value > (peakValue.value ?? -1))) peakValue = sample;
          if (data.eventCount !== undefined && (peakEventCount === null || data.eventCount > (peakEventCount.eventCount ?? -1))) peakEventCount = sample;
        }
      }
      if (first.length < sampleLimit / 2) first.push(sample); else { last.push(sample); if (last.length > sampleLimit / 2) last.shift(); }
    },
    snapshot() { return { ...stats, sampleLimit, first, last, peak, peaksByReportedField: { percentFull: peakPercentFull, value: peakValue, eventCount: peakEventCount },
      configured: { reportingIntervalMs: start.request.bufferUsageReportingInterval, bufferSizeOverride: 'explicit CDP memory-buffer request; not measured capacity',
        traceConfigSupplied: true, tracingOptionsSupplied: false, includedCategories: start.request.traceConfig.includedCategories, recordMode: start.request.traceConfig.recordMode,
        traceBufferSizeInKb: start.request.traceConfig.traceBufferSizeInKb, requestedCapacityMiB: start.request.traceConfig.traceBufferSizeInKb / 1024, requestedCapacityBytes: start.request.traceConfig.traceBufferSizeInKb * 1024 },
      effective: { startAcknowledged: start.acknowledgedAtMs !== null, reporting: stats.validReports > 0 ? 'observed-valid' : stats.reports === 0 ? 'unobserved' : stats.malformedReports > 0 ? 'malformed-without-valid-data' : 'reported-unavailable', bufferCapacityBytes: null, bufferCapacityObservation: 'unobserved' },
      protocolDocumentation: { defaultBufferSize: '200 MB', defaultRecordMode: 'recordUntilFull', authority: 'installed Tracing.TraceConfig protocol documentation; not a historical/effective capacity measurement' },
      limitation: 'Peak is the maximum of actual reported samples only; occupancy between reports and effective buffer capacity are unobserved. Buffer reports are never end-wait progress.' }; },
  };
}

// Canonical structural digest only for end-wait deduplication; no serialization or wire-byte estimate.
function packetFingerprint(values: readonly unknown[]) {
  const hash = createHash('sha256'), path = new WeakSet<object>();
  const visit = (value: unknown): void => {
    if (value === null) { hash.update('null;'); return; }
    if (typeof value !== 'object') { const text = String(value); hash.update(`${typeof value}:${text.length}:${text};`); return; }
    if (path.has(value)) { hash.update('cycle;'); return; }
    path.add(value);
    if (Array.isArray(value)) { hash.update(`array:${value.length}:`); for (const item of value) visit(item); }
    else { const keys = Object.keys(value).sort(); hash.update(`object:${keys.length}:`); for (const key of keys) { visit(key); visit((value as Record<string, unknown>)[key]); } }
    path.delete(value);
  };
  visit(values); return hash.digest('hex');
}
function createTraceCollector(clock: TraceClock = traceClock) {
  const events: Record<string, number> = Object.fromEntries(eventNames.map(name => [name, 0]));
  const first: TimestampSample[] = [], last: TimestampSample[] = [];
  const categoryLimitPerName = 16, categoryLengthLimit = 1024;
  const categories = new Map<string, { selected: number; missing: number; malformed: number; unretained: number; reported: Map<string, number> }>(eventNames.map(name => [name, { selected: 0, missing: 0, malformed: 0, unretained: 0, reported: new Map<string, number>() }]));
  const stats = { receivedEvents: 0, selectedEvents: 0, malformedPackets: 0, packets: 0, validPackets: 0, emptyPackets: 0, nonemptyPackets: 0,
    maxPacketEvents: 0, lastPacketEvents: 0, firstReceiveAtMs: null as number | null, lastReceiveAtMs: null as number | null,
    lastNonemptyReceiveAtMs: null as number | null, lastGenuineEndProgressAtMs: null as number | null,
    duplicateEndPackets: 0, genuineEndPackets: 0, collectorCpuMs: 0, maxCollectorCpuMs: 0, fingerprintCpuMs: 0,
    wireBytes: null, wireBytesObservation: 'unobserved: CDPSession ReportEvents exposes decoded objects, not transport bytes' };
  let lastNonempty: unknown[] | undefined, ending: { seen: Set<string>; progress: (arrival: number) => void } | undefined;
  const fingerprint = (values: unknown[]) => { const start = clock.now(), result = packetFingerprint(values); stats.fingerprintCpuMs += clock.now() - start; return result; };
  return { events, first, last, stats,
    categorySnapshot() { return { perNameLimit: categoryLimitPerName, categoryLengthLimit, names: [...categories].map(([name, row]) => ({ name, selected: row.selected, missing: row.missing, malformed: row.malformed, unretained: row.unretained, categories: [...row.reported].map(([category, count]) => ({ category, count })) })), qualification: 'Exact Chrome-reported cat strings of valid selected events only; no category inferred from event name; unretained strings counted explicitly.' }; },
    beginEnding(progress: (arrival: number) => void) { ending = { seen: new Set(lastNonempty ? [fingerprint(lastNonempty)] : []), progress }; },
    stopEnding() { ending = undefined; lastNonempty = undefined; },
    collect(packet: unknown) {
      const cpuStart = clock.now(), arrival = cpuStart, receivedAt = clock.wall();
      stats.packets++; stats.firstReceiveAtMs ??= receivedAt; stats.lastReceiveAtMs = receivedAt;
      try {
        const parsed = packetSchema.safeParse(packet);
        if (!parsed.success) { stats.malformedPackets++; return; }
        const values = parsed.data.value; stats.validPackets++; stats.lastPacketEvents = values.length; stats.maxPacketEvents = Math.max(stats.maxPacketEvents, values.length);
        if (!values.length) { stats.emptyPackets++; return; }
        stats.nonemptyPackets++; stats.lastNonemptyReceiveAtMs = receivedAt;
        for (const value of values) {
          stats.receivedEvents++;
          if (!value || typeof value !== 'object') continue;
          const name = (value as { name?: unknown }).name;
          if (name !== 'FramePresented' && name !== 'DrawFrame' && name !== 'SubmitCompositorFrame') continue;
          const parsedEvent = eventSchema.safeParse(value);
          if (!parsedEvent.success) continue;
          const event = parsedEvent.data;
          events[event.name] = (events[event.name] ?? 0) + 1; stats.selectedEvents++;
          const category = (value as { cat?: unknown }).cat, row = categories.get(event.name)!; row.selected++;
          if (category === undefined) row.missing++;
          else if (typeof category !== 'string') row.malformed++;
          else if (row.reported.has(category)) row.reported.set(category, row.reported.get(category)! + 1);
          else if (row.reported.size < categoryLimitPerName && category.length <= categoryLengthLimit) row.reported.set(category, 1);
          else row.unretained++;
          if (event.ts === undefined) continue;
          const sample = { name: event.name, timestampUs: event.ts };
          if (first.length < 48) first.push(sample); else { last.push(sample); if (last.length > 48) last.shift(); }
        }
        if (ending) {
          const key = fingerprint(values);
          if (ending.seen.has(key)) stats.duplicateEndPackets++;
          else { ending.seen.add(key); stats.genuineEndPackets++; stats.lastGenuineEndProgressAtMs = receivedAt; ending.progress(arrival); }
        }
        lastNonempty = values;
      } finally { const elapsed = clock.now() - cpuStart; stats.collectorCpuMs += elapsed; stats.maxCollectorCpuMs = Math.max(stats.maxCollectorCpuMs, elapsed); }
    },
  };
}
function beginTraceEnd(session: CDPSession, collector: ReturnType<typeof createTraceCollector>, absoluteMs: number, clock: TraceClock = traceClock) {
  const began = clock.now(), idleMs = 15_000;
  let idleDeadline = began + idleMs, settled = false, ack = false, complete = false;
  let idleTimer: ReturnType<typeof setTimeout> | undefined, absoluteTimer: ReturnType<typeof setTimeout> | undefined;
  const receipt = { beganAtMs: clock.wall(), idleLimitMs: idleMs, absoluteLimitMs: absoluteMs, endRequestAtMs: null as number | null,
    endAckAtMs: null as number | null, tracingCompleteAtMs: null as number | null, dataLossOccurred: null as boolean | null,
    lastProgressAtMs: null as number | null, progressPackets: 0, sessionHealthy: true, succeeded: false,
    settledAtMs: null as number | null, idleTimerLatenessMs: null as number | null, absoluteTimerLatenessMs: null as number | null, error: null as string | null };
  let resolve!: () => void, reject!: (error: unknown) => void;
  const done = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  const cleanup = () => { if (idleTimer !== undefined) clock.clear(idleTimer); if (absoluteTimer !== undefined) clock.clear(absoluteTimer);
    collector.stopEnding(); session.off('Tracing.tracingComplete', completed); session.off('close', closed); };
  const finish = (error?: unknown) => {
    if (settled) return; settled = true; receipt.settledAtMs = clock.wall(); cleanup();
    if (error !== undefined) { receipt.error = error instanceof Error ? error.message : String(error); reject(error); }
    else { receipt.succeeded = true; resolve(); }
  };
  const deadline = () => {
    if (clock.now() >= began + absoluteMs) { finish(new Error('carbon:recording: CDP trace end absolute deadline exceeded')); return false; }
    if (clock.now() >= idleDeadline) { finish(new Error('carbon:recording: CDP trace end no-progress idle timeout')); return false; }
    return true;
  };
  const maybeFinish = () => { if (!settled && deadline() && ack && complete) finish(); };
  function completed(payload: unknown) {
    if (settled) return;
    receipt.tracingCompleteAtMs = clock.wall();
    if (!payload || typeof payload !== 'object' || typeof (payload as { dataLossOccurred?: unknown }).dataLossOccurred !== 'boolean') { finish(new Error('carbon:recording: malformed tracingComplete payload')); return; }
    receipt.dataLossOccurred = (payload as { dataLossOccurred: boolean }).dataLossOccurred;
    if (complete) { finish(new Error('carbon:recording: duplicate tracingComplete')); return; }
    complete = true;
    if (receipt.dataLossOccurred) finish(new Error('carbon:recording: CDP tracingComplete dataLossOccurred'));
    else maybeFinish();
  }
  function closed() { receipt.sessionHealthy = false; finish(new Error('carbon:recording: CDP session closed before trace end finished')); }
  const armIdle = () => { if (idleTimer !== undefined) clock.clear(idleTimer); idleTimer = clock.set(() => {
    receipt.idleTimerLatenessMs = Math.max(0, clock.now() - idleDeadline); finish(new Error('carbon:recording: CDP trace end no-progress idle timeout'));
  }, Math.max(0, idleDeadline - clock.now())); };
  session.on('Tracing.tracingComplete', completed); session.on('close', closed);
  if (!Number.isFinite(absoluteMs) || absoluteMs <= 0) { finish(new Error('carbon:recording: no test deadline budget for CDP trace end')); return { done, receipt }; }
  armIdle(); absoluteTimer = clock.set(() => { receipt.absoluteTimerLatenessMs = Math.max(0, clock.now() - began - absoluteMs); finish(new Error('carbon:recording: CDP trace end absolute deadline exceeded')); }, absoluteMs);
  try {
    collector.beginEnding(arrival => {
      if (settled) return;
      // Charge validation CPU time to diagnostics, not to an already-arrived genuine packet's idle gap.
      if (clock.now() >= began + absoluteMs) { finish(new Error('carbon:recording: CDP trace end absolute deadline exceeded')); return; }
      if (arrival >= idleDeadline) { finish(new Error('carbon:recording: CDP trace end no-progress idle timeout')); return; }
      idleDeadline = arrival + idleMs; receipt.lastProgressAtMs = collector.stats.lastGenuineEndProgressAtMs; receipt.progressPackets++;
      if (deadline()) armIdle();
    });
    if (deadline()) {
      receipt.endRequestAtMs = clock.wall();
      void session.send('Tracing.end').then(() => { receipt.endAckAtMs = clock.wall(); ack = true; maybeFinish(); }, error => finish(error));
    }
  } catch (error) { finish(error); }
  return { done, receipt };
}

/** Observe the managed built-in page; recording/trace/context lifetime remain Playwright-owned. */
export async function startCarbonObservation(page: Page, baseURL: string, info: TestInfo) {
  const startedAtMs = Date.now();
  const identity = await readQaIdentity();
  if (baseURL !== identity.web_origin || process.env.STEELFLOW_QA_MANAGED !== '1' || info.project.use.channel !== 'chrome')
    throw new Error('carbon:recording: managed default Chrome page and owned origin required');
  await assertOwnedMutation(page.request, identity.web_origin);
  const defaultVideo = page.video();
  if (!defaultVideo) throw new Error('carbon:recording: built-in page video required');
  const video = defaultVideo;
  const context = page.context(), failures = captureBrowserFailures(context, baseURL);
  const guard = await guardBrowserMutations(context);
  const collector = createTraceCollector(), { events, first, last } = collector;
  const collect = collector.collect;
  const traceStart: TraceStartReceipt = { request: traceStartRequest, requestedAtMs: null, acknowledgedAtMs: null, errorAtMs: null, error: null };
  const bufferUsage = createBufferUsageObserver(startedAtMs, traceStart);
  let session: CDPSession | undefined, tracingStarted = false, sessionHealthy = true;
  let traceEnd: ReturnType<typeof beginTraceEnd>['receipt'] | null = null;
  const sessionErrors: string[] = [];
  const closedUnexpectedly = () => { sessionHealthy = false; sessionErrors.push('carbon:recording: actual CDP session closed unexpectedly'); };
  const setupErrors: string[] = [];
  let subscribedSession: CDPSession | undefined;
  const unsubscribe = () => {
    const current = subscribedSession; subscribedSession = undefined;
    if (!current) return;
    current.off('Tracing.dataCollected', collect); current.off('Tracing.bufferUsage', bufferUsage.collect); current.off('close', closedUnexpectedly);
    bufferUsage.detached();
  };
  try {
    session = await context.newCDPSession(page);
    subscribedSession = session;
    session.on('Tracing.dataCollected', collect);
    session.on('Tracing.bufferUsage', bufferUsage.collect); bufferUsage.attached();
    session.on('close', closedUnexpectedly);
    traceStart.requestedAtMs = Date.now();
    await session.send('Tracing.start', traceStartRequest);
    traceStart.acknowledgedAtMs = Date.now();
    tracingStarted = true;
  } catch (error) {
    traceStart.errorAtMs = Date.now(); traceStart.error = error instanceof Error ? error.message : String(error); setupErrors.push(traceStart.error);
    unsubscribe();
    if (session) { try { await session.detach(); } catch (detachError) { setupErrors.push(detachError instanceof Error ? detachError.message : String(detachError)); } session = undefined; }
  }

  let completion: ReturnType<typeof finalize> | undefined;
  async function finalize() {
    const errors = [...setupErrors];
    if (session && tracingStarted) {
      // This cap is separate from progress and leaves the original test deadline/teardown intact.
      // Read-only installed Playwright start witness includes time spent before this recorder.
      // Missing/foreign start metadata fails closed instead of extending the original test deadline.
      const testStartedAtMs = (info as TestInfo & { _startWallTime?: number })._startWallTime;
      const validStart = typeof testStartedAtMs === 'number' && Number.isFinite(testStartedAtMs) && testStartedAtMs <= startedAtMs;
      const absoluteMs = validStart ? Math.min(60_000, Math.max(0, info.timeout - (Date.now() - testStartedAtMs) - 2_000)) : 0;
      const ending = beginTraceEnd(session, collector, absoluteMs); traceEnd = ending.receipt;
      Object.assign(traceEnd, { testStartedAtMs: testStartedAtMs ?? null, testTimeoutMs: info.timeout, teardownReserveMs: 2_000 });
      try { await ending.done; }
      catch (error) { errors.push(error instanceof Error ? error.message : String(error)); }
    }
    if (session) {
      unsubscribe();
      try { await session.detach(); } catch (error) { errors.push(error instanceof Error ? error.message : String(error)); }
    }
    errors.push(...sessionErrors);
    if (!traceEnd?.succeeded || !sessionHealthy || !((events.FramePresented ?? 0) > 0)) errors.push('carbon:recording: genuine healthy CDP end ACK, lossless completion and presented-frame observations required');
    const { receivedEvents, selectedEvents, malformedPackets } = collector.stats;
    const relative = (at: number | null | undefined) => at === null || at === undefined ? null : at - startedAtMs;
    const tracingLifecycle = { start: traceStart, startStatus: traceStart.error !== null ? traceStart.requestedAtMs === null ? 'setup-failed-before-request' : 'request-failed' : traceStart.acknowledgedAtMs !== null ? 'acknowledged' : traceStart.requestedAtMs !== null ? 'pending' : 'unrequested',
      end: traceEnd, relativeToRecorderStartMs: { startRequest: relative(traceStart.requestedAtMs), startAck: relative(traceStart.acknowledgedAtMs), endRequest: relative(traceEnd?.endRequestAtMs), endAck: relative(traceEnd?.endAckAtMs), tracingComplete: relative(traceEnd?.tracingCompleteAtMs) } };
    const bufferDiagnostics = bufferUsage.snapshot(), selectedCategories = collector.categorySnapshot();
    try { await guard.dispose(); } catch (error) { errors.push(error instanceof Error ? error.message : String(error)); }
    failures.dispose();
    // Only this page is closed. The standard fixture tears down its context/browser.
    try { if (!page.isClosed()) await page.close(); } catch (error) { errors.push(error instanceof Error ? error.message : String(error)); }
    let recorderPath: string | null = null;
    try { recorderPath = await video.path(); }
    catch (error) { errors.push(error instanceof Error ? error.message : String(error)); }
    // The native fixture finalizes/moves the only video after this test returns.
    // Its canonical attachment and the runner's post-teardown media.json provide
    // the final bytes/hash; a pre-teardown file hash must not claim finality.
    const chromePath = await recordJson(info, 'carbon-frame-event-sampling', {
      scope: 'actual CDP event counts and bounded first/last timestamp samples; no full raw timeline retained',
      startedAtMs, endedAtMs: Date.now(), receivedEvents, selectedEvents, events, malformedPackets,
      transport: collector.stats, traceEnd, sessionHealthy, tracingLifecycle, bufferUsage: bufferDiagnostics, selectedCategories,
      progressDeduplication: 'canonical decoded packet values; last pre-end packet and all end-wait packets; no wire-byte estimate',
      timestampUnit: 'Chrome tracing microseconds', timestampSampleLimit: 96, first, last,
      presentedFrameEvents: events.FramePresented ?? 0, presentationConfirmed: (events.FramePresented ?? 0) > 0,
      limitation: 'DrawFrame/SubmitCompositorFrame do not establish presentation; counts are observed browser trace events, not per-variant frame attribution. Per-variant bindings are the actual inspector diagnostic streams.',
    });
    const media = {
      video: { owner: 'Playwright built-in page fixture', testId: info.testId, attachmentName: 'video', observedRecorderPath: recorderPath, finalHashAuthority: 'existing runner media.json after fixture teardown', manualSaveAsCopies: 0 },
      chrome: { artifact: await artifact(chromePath), events, presentedFrameEvents: events.FramePresented ?? 0,
        presentationConfirmed: (events.FramePresented ?? 0) > 0, scope: 'event counts and at most 96 timestamp samples' },
      trace: { owner: 'Playwright built-in fixture', mode: 'on', testId: info.testId, retry: info.retry,
        attachmentName: 'trace', finalizer: 'managed context fixture teardown after test returns',
        screenshots: false, snapshots: true, sources: true, attachments: false,
        artifactDelivery: 'actual trace attachment in the standard Playwright result; indexed by the existing reporter/runner after teardown' },
    };
    await recordJson(info, 'carbon-managed-page-observation', { identity, testId: info.testId, startedAtMs, endedAtMs: Date.now(),
      media, traceEnd, sessionHealthy, transport: collector.stats, tracingLifecycle, bufferUsage: bufferDiagnostics, selectedCategories, browserFailures: failures.failures, refusedMutations: guard.refused, errors,
      recorder: 'built-in page.video(); no additional context or recorder configured',
      videoDelivery: 'unchanged canonical Playwright video attachment only; no manual saved copy or additional recorder',
    });
    failures.assertHealthy();
    if (guard.refused.length || malformedPackets || errors.length || !recorderPath) throw new Error(`carbon:recording: ${JSON.stringify({ errors, malformedPackets, refused: guard.refused })}`);
    return media;
  }
  return {
    identity,
    assertReady() { if (setupErrors.length) throw new Error(`carbon:recording: ${setupErrors.join('; ')}`); },
    finish() { completion ??= finalize(); return completion; },
  };
}
