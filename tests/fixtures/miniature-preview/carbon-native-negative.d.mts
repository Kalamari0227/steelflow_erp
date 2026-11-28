type Pin = { path: string; bytes: number; sha256: string };
export function nativeMutationPayloads(root: string): readonly {
  mode: string; family: string; assetId: string; manifest: string; manifestSha256: string;
  parentManifestSha256: string; originalManifestHashes: string[];
  parentManifest: Pin; canonicalManifest: Pin; originalGlb: Pin; editableSource: Pin;
  artifactUrl: string; bytes: Uint8Array; originalGlbSha256: string; changedGlbSha256: string | null;
}[];

export function verifyNativeNegativeInputs(root: string): {
  original: { originals: number; assets: number; lods: number; sourceSeal: string; originalSeal: string };
  isolated: Pin[]; isolatedManifest: Pin; nativeIndex: Pin; native: Pin[];
};
