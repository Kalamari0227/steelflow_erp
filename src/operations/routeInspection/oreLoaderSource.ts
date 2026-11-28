import { transferTextSha, TransferSourceError } from './chargeTransferSource';

export const ORE_LOADER_SHA256 = '8b96f01ba30a52a7a7e0bedc36fdc24b7f4ef9bbaf75fa43025b079fe8ca4d09';
export const ORE_BASELINES = {
  topology: '3528d27d9c75ff50b9968b37f141d7d88ffc5963a7b7fdedeb5c03efdc0c65f6',
  bypass: '654d93a9f891b881134b14259113cf12b7debde7cec98b84e958e6410c06619e',
} as const;
export type OreLoaderArtifact = { readonly text: string; readonly sha256: string; readonly baselineText: string; readonly bypassText: string };
const verified = new WeakSet<OreLoaderArtifact>();
export function assertOreLoaderArtifact(artifact: OreLoaderArtifact): void {
  if (artifact.sha256 !== ORE_LOADER_SHA256 || !verified.has(artifact) || !Object.isFrozen(artifact)) throw new TransferSourceError('stale', '야적장 투입 원본 검증 불일치');
}
export async function readOreLoaderArtifact(load: (() => Promise<string>) | undefined, baseline: (() => Promise<string>) | undefined, bypass: (() => Promise<string>) | undefined): Promise<OreLoaderArtifact> {
  if (!load || !baseline || !bypass) throw new TransferSourceError('missing', '야적장 투입·기준 경로·기존 장입 설계 파일');
  const [text, baselineText, bypassText] = await Promise.all([load(), baseline(), bypass()]);
  const [sha256, baselineSha, bypassSha] = await Promise.all([transferTextSha(text), transferTextSha(baselineText), transferTextSha(bypassText)]);
  if (sha256 !== ORE_LOADER_SHA256 || baselineSha !== ORE_BASELINES.topology || bypassSha !== ORE_BASELINES.bypass) throw new TransferSourceError('stale', '야적장 투입·기준 경로·기존 장입 설계 SHA-256');
  const artifact = Object.freeze({ text, sha256, baselineText, bypassText }); verified.add(artifact);
  return artifact;
}
