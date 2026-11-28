import ky from 'ky';
import { z } from 'zod';
import { Mesh } from 'three';
import type { Object3D } from 'three';
import { FourError } from './schema';
export interface FourGeometry {
  readonly id: string;
  readonly primitive: number;
  readonly positions: number[];
  readonly indices: number[];
  readonly matrixWorld: number[];
}
export function exportGeometry(
  ids: ReadonlyMap<string, Object3D>,
): FourGeometry[] {
  return Array.from(ids).flatMap(([id, node]) => {
    if (!(node instanceof Mesh)) return [];
    const position = node.geometry.getAttribute('position'),
      index = node.geometry.index;
    return [
      {
        id,
        primitive: 0,
        matrixWorld: node.matrixWorld.toArray(),
        positions: Array.from(
          { length: position.count * 3 },
          (_, i) => position.array[i] ?? 0,
        ),
        indices: Array.from(
          { length: index?.count ?? position.count },
          (_, i) => (index ? index.getX(i) : i),
        ),
      },
    ];
  });
}
export async function requireOwnedQa(signal: AbortSignal) {
  const attempt = new URLSearchParams(location.search).get('qa-attempt');
  if (
    location.hostname !== '127.0.0.1' ||
    location.protocol !== 'http:' ||
    !attempt
  )
    throw new FourError('qa_ownership', 'managed loopback qa-attempt required');
  const health = z
    .object({
      status: z.literal('ok'),
      qa: z.object({
        attempt_id: z.string(),
        db_fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
        pid: z.number().int().positive(),
      }),
    })
    .parse(
      await ky
        .get('/health', {
          signal,
          retry: 0,
          timeout: 5000,
          redirect: 'error',
          cache: 'no-store',
        })
        .json(),
    );
  if (health.qa.attempt_id !== attempt)
    throw new FourError('qa_ownership', 'health attempt mismatch');
}
