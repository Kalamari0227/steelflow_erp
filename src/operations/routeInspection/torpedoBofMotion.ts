import { Vector3 } from 'three';

export const TORPEDO_BOF_ROUTE = [
  { id: 'unlock', duration_s: .5, position_m: [118.25, .34, 10.11] },
  { id: 'loaded-travel', duration_s: 20, position_m: [172.3, .34, 10.11] },
  { id: 'platform-lock', duration_s: .5, position_m: [172.3, .34, 10.11] },
  { id: 'side-slide', duration_s: 2, position_m: [172.3, .34, 9.4] },
  { id: 'lift', duration_s: 8, position_m: [172.3, 5.2, 9.4] },
  { id: 'upper-engage', duration_s: .5, position_m: [172.3, 5.2, 9.4] },
  { id: 'lift-release', duration_s: .5, position_m: [172.3, 5.2, 9.4] },
  { id: 'upper-travel', duration_s: 5, position_m: [178.55, 5.2, 9.4] },
  { id: 'dock-slide', duration_s: 1.5, position_m: [178.55, 5.2, 9.6] },
  { id: 'dock-lock', duration_s: .5, position_m: [178.55, 5.2, 9.6] },
] as const;
export const TORPEDO_BOF_TRAVEL_S = TORPEDO_BOF_ROUTE.reduce((sum, row) => sum + row.duration_s, 0);
export type TorpedoBofMotionPhase = typeof TORPEDO_BOF_ROUTE[number]['id'];

export function sampleTorpedoBofMotion(timeS: number) {
  let previous = new Vector3(118.25, .34, 10.11), start = 0;
  let platformLock = 0, upperEngagement = 0, liftRelease = 0;
  const elapsed = Math.max(0, Math.min(TORPEDO_BOF_TRAVEL_S, timeS));
  for (const row of TORPEDO_BOF_ROUTE) {
    const end = start + row.duration_s, target = new Vector3(...row.position_m);
    const fraction = Math.max(0, Math.min(1, (elapsed - start) / row.duration_s));
    if (row.id === 'platform-lock') platformLock = fraction;
    if (row.id === 'upper-engage') upperEngagement = fraction;
    if (row.id === 'lift-release') liftRelease = fraction;
    if (elapsed <= end) {
      return { phase: row.id, position: previous.lerp(target, fraction), fraction, platformLock, upperEngagement, liftRelease, locked: platformLock === 1, chock: row.id === 'unlock' ? 1 - fraction : 0 };
    }
    previous = target; start = end;
  }
  return { phase: 'dock-lock' as const, position: previous, fraction: 1, platformLock: 1, upperEngagement: 1, liftRelease: 1, locked: true, chock: 0 };
}
