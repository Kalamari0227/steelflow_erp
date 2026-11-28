import type { ChildProcess } from 'node:child_process';
export const workspace: string;
export function json(path: string, value: unknown): void;
export function hash(value: string | Buffer): string;
export function snapshot(paths: readonly string[]): Record<string, unknown>;
export function assertFrozenSnapshot(before: Record<string, unknown>, paths: readonly string[]): Record<string, unknown>;
export function assertBrowserResults(result: unknown, discoveredCount: number): void;
export type StoppedProcess = { readonly pid: number; readonly group: number; readonly owned: boolean; readonly observed_identity?: string | null; readonly already_exited: boolean; readonly terminated: boolean };
export type OwnedProcess = { readonly child: ChildProcess; readonly pid: number | undefined; readonly done: Promise<number> };
export type ProcessOwner = { readonly signal: AbortSignal; readonly failure: Error | undefined; readonly cleanupVerified: boolean | undefined; start(command: string, args: readonly string[], options?: { readonly cwd?: string }): OwnedProcess; execute(command: string, args: readonly string[], options?: { readonly cwd?: string }): Promise<OwnedProcess>; cleanup(): Promise<readonly StoppedProcess[]> };
export function processOwner(evidence: string, env: NodeJS.ProcessEnv): ProcessOwner;
export class QaProfileError extends Error { readonly code: string; }
export function selectQaProfile(env: NodeJS.ProcessEnv): { readonly name: 'legacy' | 'miniature-preview' | 'canonical'; readonly fixture: string | null; readonly backend: string; readonly mode: string };
export function startServices(owner: ProcessOwner, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<import('./ownership.mjs').OwnedIdentity>;
