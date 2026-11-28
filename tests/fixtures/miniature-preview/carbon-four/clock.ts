import type { FourMode } from './contract';
/** Mutable wall-clock state owned by RAF; observation never advances it. */
export class FourClock {
  mode: FourMode = 'idle';
  elapsed = 0;
  private last: number | null = null;
  tick(now: number) {
    if (this.last !== null && this.mode === 'running') {
      this.elapsed = Math.min(3, this.elapsed + (now - this.last) / 1000);
      if (this.elapsed >= 3) this.mode = 'complete';
    }
    this.last = now;
  }
  hold(mode: 'paused' | 'blocked') {
    this.mode = mode;
    this.last = null;
  }
  play() {
    if (this.mode === 'complete') this.elapsed = 0;
    this.mode = 'running';
    this.last = null;
  }
  reset() {
    this.elapsed = 0;
    this.mode = 'idle';
    this.last = null;
  }
  contact() {
    this.elapsed = 1.5;
    this.mode = 'paused';
    this.last = null;
  }
}
