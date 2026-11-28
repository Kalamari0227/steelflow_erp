export function inspectCarbon(root: string): Promise<{ counts: { steelmaking: number; 'hot-rolling': number; stainless: number }; assets: readonly unknown[] }>;
export function rejectMutations(root: string): Promise<readonly { code: string; error: string; originalSha256: string; syntheticMutation: boolean }[]>;
export function mutationPayloads(root: string): readonly { mode: string; family: string; manifest: string; manifestSha256: string; originalManifestHashes: string[]; originalGlbSha256: string; changedGlbSha256: string | null; artifactUrl: string; bytes: Uint8Array; assetId: string }[];
export function verifyCarbonInputs(root: string): { originals: number; assets: number; lods: number; sourceSeal: string; originalSeal: string };
