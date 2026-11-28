import { expect, it } from 'vitest';
import { sampleTorpedoBofMotion, TORPEDO_BOF_TRAVEL_S } from './torpedoBofMotion';

it('locks on the stationary low platform and releases the lift only after upper support engagement', () => {
  for (const fraction of [0, .01, .25, .5, .75, .99, 1]) {
    const lock = sampleTorpedoBofMotion(20.5 + .5 * fraction);
    expect(lock.position.toArray()).toEqual([172.3, .34, 10.11]);
    expect(lock.platformLock).toBeCloseTo(fraction, 12);
    expect(lock.locked).toBe(fraction === 1);
    const release = sampleTorpedoBofMotion(31.5 + .5 * fraction);
    expect(release.position.toArray()).toEqual([172.3, 5.2, 9.4]);
    expect(release.upperEngagement).toBe(1);
    expect(release.liftRelease).toBeCloseTo(fraction, 12);
  }
  expect(TORPEDO_BOF_TRAVEL_S).toBe(39);
  expect(sampleTorpedoBofMotion(21.001).position.z).toBeLessThan(10.11);
  expect(sampleTorpedoBofMotion(32.001).position.x).toBeGreaterThan(172.3);
});

it('keeps every actuator and car pose continuous at all handover boundaries in either direction', () => {
  for (const time of [.5, 20.5, 21, 23, 31, 31.5, 32, 37, 38.5]) {
    const before = sampleTorpedoBofMotion(time - 1e-8), after = sampleTorpedoBofMotion(time + 1e-8);
    expect(before.position.distanceTo(after.position)).toBeLessThan(1e-7);
    for (const key of ['platformLock', 'upperEngagement', 'liftRelease', 'chock'] as const) {
      expect(Math.abs(before[key] - after[key])).toBeLessThan(1e-7);
    }
  }
});
