import { AnimationMixer, LoopOnce } from 'three';
import type { AnimationAction, AnimationClip, Object3D } from 'three';

export class CastPlayback {
  private readonly mixer: AnimationMixer;
  private readonly action: AnimationAction;
  private startedAtMs: number | null = null;
  private startSeconds = 0;
  private elapsed = 0;
  constructor(root: Object3D, readonly clip: AnimationClip) {
    this.mixer = new AnimationMixer(root);
    this.action = this.mixer.clipAction(clip);
    this.action.setLoop(LoopOnce, 1);
    this.action.clampWhenFinished = true;
    this.seek(0);
  }
  get seconds(): number { return this.elapsed; }
  get playing(): boolean { return this.startedAtMs !== null; }
  seek(seconds: number): void {
    this.startedAtMs = null;
    this.elapsed = Math.max(0, Math.min(this.clip.duration, seconds));
    this.action.reset().play();
    this.mixer.setTime(this.elapsed);
  }
  play(nowMs: number): void {
    if (this.elapsed >= this.clip.duration) this.seek(0);
    if (this.playing) return;
    this.startSeconds = this.elapsed;
    this.startedAtMs = nowMs;
  }
  pause(nowMs: number): void { this.advance(nowMs); this.startedAtMs = null; }
  advance(nowMs: number): void {
    if (this.startedAtMs === null) return;
    this.elapsed = Math.min(this.clip.duration, this.startSeconds + Math.max(0, nowMs - this.startedAtMs) / 1000);
    this.mixer.setTime(this.elapsed);
    if (this.elapsed >= this.clip.duration) this.startedAtMs = null;
  }
  dispose(): void { this.mixer.stopAllAction(); this.mixer.uncacheRoot(this.mixer.getRoot()); }
}
