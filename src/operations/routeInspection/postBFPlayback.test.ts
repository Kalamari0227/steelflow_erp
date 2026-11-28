// @vitest-environment node
import { expect, it } from 'vitest';
import { advancePostBF, initialPostBFState, inspectPostBFPhase, pausePostBF, postBFDuration, samplePostBF, startPostBF } from './postBFPlayback';

it('requires actual upstream completion and source readiness before starting or resuming', () => {
  const ready = initialPostBFState();
  expect(startPostBF(ready, { upstreamFinished: false, sourceReady: true })).toBe(ready);
  expect(startPostBF(ready, { upstreamFinished: true, sourceReady: false })).toBe(ready);
  const running = startPostBF(ready, { upstreamFinished: true, sourceReady: true });
  const paused = pausePostBF(advancePostBF(running, 2));
  expect(advancePostBF(paused, 10)).toBe(paused);
  expect(startPostBF(paused, { upstreamFinished: true, sourceReady: false })).toBe(paused);
  expect(inspectPostBFPhase(ready, 'ARRIVED')).toBe(ready);
});

it('ends at a physical boundary and phase inspection pauses without creating a live receipt', () => {
  const running = startPostBF(initialPostBFState(), { upstreamFinished: true, sourceReady: true });
  const end = advancePostBF(running, 10000);
  expect(end).toEqual({ status: 'boundary', time_s: postBFDuration(null) });
  expect(samplePostBF(end.time_s).id).toBe('ARRIVED');
  expect(startPostBF(end, { upstreamFinished: true, sourceReady: true })).toBe(end);
  const drill = inspectPostBFPhase(end, 'drill');
  expect(drill.status).toBe('paused');
  expect(samplePostBF(drill.time_s).id).toBe('drill');
  expect(() => advancePostBF(running, NaN)).toThrow(RangeError);
});
