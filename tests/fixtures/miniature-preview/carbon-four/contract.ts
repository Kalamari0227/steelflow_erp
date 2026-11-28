export type { FourCase, FourArtifact, FourManifest } from './schema';
export type FourMode = 'idle' | 'running' | 'paused' | 'blocked' | 'complete';
export type FourAngle =
  | 'front'
  | 'side'
  | 'rear'
  | 'detail'
  | 'crop-detail'
  | 'cutoff-detail';
export interface FourWitness {
  readonly id: string;
  readonly triangleIndex: number;
  readonly vertexIndices: readonly number[];
  readonly vertices: readonly (readonly number[])[];
  readonly point: readonly number[];
  readonly normal: readonly number[];
  readonly matrixWorld: readonly number[];
  readonly triangles: number;
}
export interface FourContact {
  readonly id: string;
  readonly kind: string;
  readonly active: boolean;
  readonly rule: string;
  readonly nominal: readonly number[];
  readonly machine: FourWitness;
  readonly stock: FourWitness;
  readonly signedSupportGapM: number;
  readonly machineErrorM: number;
  readonly gapM: number;
  readonly limitM: number | null;
  readonly accepted: boolean;
}
export interface FourIdentity {
  readonly originalSourceSha256: string;
  readonly bindingSha256: string;
  readonly sourceSha256: string;
  readonly candidateSha256: string;
  readonly manifestSha256: string;
  readonly equipment: { readonly sha256: string; readonly bytes: number };
  readonly sample: { readonly sha256: string; readonly bytes: number };
}
export interface FourFrame {
  readonly sequence: number;
  readonly renderSequence: number;
  readonly performanceNow: number;
  readonly timeOrigin: number;
  readonly generation: number;
  readonly asset: string;
  readonly selectionId: string;
  readonly lod: number;
  readonly angle: FourAngle;
  readonly mode: FourMode;
  readonly elapsedSeconds: number;
  readonly nativeFrame: number;
  readonly identity: FourIdentity;
  readonly clip: {
    readonly name: string;
    readonly duration: number;
    readonly tracks: readonly string[];
  };
  readonly matrices: Readonly<Record<string, readonly number[]>>;
  readonly materials: readonly {
    readonly id: string;
    readonly color: readonly number[];
    readonly metalness: number;
    readonly roughness: number;
  }[];
  readonly cycleProof: import('./collision').CycleProof;
  readonly collisions: readonly import('./collision').BodyCollision[];
  readonly contacts: readonly FourContact[];
  readonly machineTriangles: number;
  readonly stockTriangles: number;
  readonly selectedPart: string;
  readonly visibility: readonly {
    readonly id: string;
    readonly visible: boolean;
    readonly inFrustum: boolean;
    readonly pixelBounds: readonly number[];
    readonly triangles: number;
  }[];
  readonly camera: {
    readonly world: readonly number[];
    readonly projection: readonly number[];
    readonly viewport: readonly number[];
  };
  readonly renderer: {
    readonly calls: number;
    readonly triangles: number;
    readonly contextLost: boolean;
  };
}
export interface FourAction {
  readonly sequence: number;
  readonly action: string;
  readonly trusted: boolean;
  readonly acceptedAt: number;
  readonly beforeMode: FourMode;
  readonly elapsedSeconds: number;
  readonly nativeEventTime: number;
  readonly asset: string;
  readonly lod: number;
}
export interface FourSnapshot {
  readonly phase: 'loading' | 'ready' | 'error';
  readonly error: string | null;
  readonly asset: string;
  readonly lod: number;
  readonly angle: FourAngle;
  readonly mode: FourMode;
  readonly elapsedSeconds: number;
  readonly nativeFrame: number;
  readonly durationSeconds: number;
  readonly generation: number;
  readonly latest: FourFrame | null;
  readonly rejected: FourFrame | null;
  readonly dropped: number;
  readonly actions: readonly FourAction[];
  readonly manifestSha256: string;
}
export interface FourInspector {
  geometry(): import('./qa').FourGeometry[];
  mutateGeometry(kind: 'pivot' | 'support'): Promise<{
    readonly token: string;
    readonly target: string;
    readonly beforeHash: string;
    readonly afterHash: string;
  }>;
  restoreGeometry(token: string): void;
  snapshot(): FourSnapshot | null;
  drain(): FourFrame[];
  actions(): readonly FourAction[];
  catalog(): readonly import('./schema').FourCase[];
  inspect(): FourFrame;
}
declare global {
  interface Window {
    carbonFourInspector?: FourInspector;
  }
}
