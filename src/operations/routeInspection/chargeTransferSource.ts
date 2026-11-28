export type TransferArtifactText = { readonly text: string; readonly sha256: string; readonly baselineText: string; readonly baselineSha256: string };
export const TRANSFER_SOURCE_SHA256 = '654d93a9f891b881134b14259113cf12b7debde7cec98b84e958e6410c06619e';
const verifiedArtifacts = new WeakSet<TransferArtifactText>();
export function assertTransferArtifact(artifact: TransferArtifactText): void {
  if (artifact.sha256 !== TRANSFER_SOURCE_SHA256) throw new TransferSourceError('stale', '검토한 설계 파일 SHA-256 불일치');
  if (!verifiedArtifacts.has(artifact) || !Object.isFrozen(artifact)) throw new TransferSourceError('invalid', '실제 파일 바이트 검증을 거치지 않은 자료');
}
export class TransferSourceError extends Error {
  constructor(readonly code: 'missing' | 'stale' | 'invalid' | 'unqualified', readonly reference: string) {
    super(`${({ missing: '신규 이송 설계 자료가 아직 없습니다.', stale: '설계 자료가 현재 기준 원본과 맞지 않습니다.', invalid: '설계 자료의 형식이나 실제 경로가 올바르지 않습니다.', unqualified: '이 기구의 설계 검증이 완료되지 않았습니다.' })[code]} ${reference}`);
    this.name = 'TransferSourceError';
  }
}
export async function transferTextSha(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('');
}
export async function readTransferArtifact(load: (() => Promise<string>) | undefined, baseline: (() => Promise<string>) | undefined): Promise<TransferArtifactText> {
  if (!load) throw new TransferSourceError('missing', 'miniature-charge-bypass.json');
  if (!baseline) throw new TransferSourceError('missing', 'miniature-route-topology.json');
  const [text, baselineText] = await Promise.all([load(), baseline()]);
  const [sha256, baselineSha256] = await Promise.all([transferTextSha(text), transferTextSha(baselineText)]);
  if (sha256 !== TRANSFER_SOURCE_SHA256) throw new TransferSourceError('stale', '검토한 설계 파일 SHA-256 불일치');
  const artifact = Object.freeze({ text, sha256, baselineText, baselineSha256 });
  verifiedArtifacts.add(artifact);
  return artifact;
}
