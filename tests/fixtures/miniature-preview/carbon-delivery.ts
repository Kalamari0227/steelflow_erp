import { z } from 'zod';
import indexText from '../../../assets/source/steelmaking/miniature/carbon/delivery/native-delivery-index.json?raw';
import pins from '../../../assets/source/steelmaking/miniature/carbon/provenance.json';
import { sha256 } from '../../../src/operations/scene/worldContractBundle';
import type { AssetReader } from '../../../src/operations/scene/assets/loader';

const releaseHash = '6bbbc58e7a6161c721082df27303c295f5171584985a23490db19bedeb49a94d';
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const pin = z.object({ path: z.string(), bytes: z.number().int().positive(), sha256: digest });
type Pin = z.infer<typeof pin>;
const indexSchema = z.object({
  version: z.literal(1), namespace: z.literal('t8-native-positive-v1'),
  families: z.array(z.object({ family: z.string(), canonical: pin, manifest: pin })).length(2),
  assets: z.array(z.object({ id: z.string(), family: z.string(), source: pin, lods: z.array(pin.extend({
    level: z.number().int(), url: z.string(), semantic_geometry_sha256: digest })).length(3) })).length(31),
});
export async function deliveryIndex() {
  if (await sha256(new TextEncoder().encode(indexText)) !== releaseHash) throw new Error('carbon:provenance: delivery index');
  return indexSchema.parse(JSON.parse(indexText));
}
export type DeliveryIndex = Awaited<ReturnType<typeof deliveryIndex>>;
export type OriginMode = 'native' | 'canonical-shared' | 'qa-canonical' | 'qa-native';
export type Received = { url: string; bytes: number; sha256: string };
export type ManifestIdentity = { canonical: Received; parent: Received; manifest: Received; mode: OriginMode };
export function publicUrl(path: string, origin: string) {
  if (!path.startsWith('public/assets/steelworks/')) throw new Error('carbon:provenance: unowned path');
  return new URL('/'+path.slice(7), origin).href;
}
async function body(url: string, signal: AbortSignal, limit: number) {
  const scoped = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
  const response = await fetch(url, { redirect:'error', signal:scoped });
  if (!response.ok || response.url !== url || !response.body) throw new Error('carbon:missing_dependency: '+url);
  const reader = response.body.getReader(), parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read();
      scoped.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > limit) { await reader.cancel(); throw new Error('carbon:provenance: oversized '+url); }
      parts.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const part of parts) { bytes.set(part,offset); offset += part.byteLength; }
  return { bytes, received:{ url:response.url, bytes:size, sha256:await sha256(bytes) } };
}
export async function readManifest(expected: Pin, origin: string) {
  const result = await body(publicUrl(expected.path,origin),new AbortController().signal,expected.bytes);
  if (result.received.sha256 !== expected.sha256 || result.received.bytes !== expected.bytes) throw new Error('carbon:provenance: '+expected.path);
  return { raw:new TextDecoder('utf-8',{fatal:true}).decode(result.bytes), received:result.received };
}
export function trackedReader(approved: ReadonlyMap<string,{ sha256:string; bytes?:number }>) {
  const reads = new Map<string,Received>();
  const read: AssetReader = async (url, signal) => {
    const expected = approved.get(url);
    if (!expected) throw new Error('carbon:provenance: unexpected loader URL '+url);
    const {bytes,received} = await body(url,signal,expected.bytes ?? 64*1024*1024);
    if (received.sha256 !== expected.sha256 || expected.bytes !== undefined && expected.bytes !== received.bytes)
      throw new Error('carbon:provenance: '+url);
    signal.throwIfAborted(); reads.set(url,received);
    return bytes.buffer;
  };
  return {read,reads};
}
export function sourcePin(id: string, index: DeliveryIndex, native: boolean) {
  const source = (native ? index.assets : pins.assets).find(row=>row.id===id);
  if (!source) throw new Error('carbon:provenance: missing source '+id);
  return source;
}
