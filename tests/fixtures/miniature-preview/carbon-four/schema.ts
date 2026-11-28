import { z } from 'zod';
export const vectorSchema = z.tuple([
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
]);
const artifactSchema = z.object({
  role: z.enum(['equipment', 'sample']),
  lod: z.number().int().min(0).max(2),
  url: z.string().startsWith('/assets/steelworks/carbon-four/'),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z.number().int().positive(),
  nodes: z.array(
    z.object({
      id: z.string(),
      pickId: z.string(),
      name: z.string(),
      mesh: z.boolean(),
    }),
  ),
  materials: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      color: z.array(z.number()),
      metalness: z.number(),
      roughness: z.number(),
    }),
  ),
  clip: z.string(),
});
export const caseSchema = z.object({
  slug: z.enum([
    'plate-ultrasonic',
    'plate-marking',
    'plate-gas-cut',
    'wire-shears',
  ]),
  id: z.string(),
  label: z.string(),
  requirement: z.string(),
  originalSourceSha256: z.string(),
  evidence: z
    .object({
      nativeBindingSha256: z.string(),
      validationSha256: z.string(),
      cycleValidationBundleSha256: z.string(),
      status: z.literal('native-validated'),
      bladeWindows: z.array(
        z.object({
          member: z.string(),
          stock: z.string(),
          entry: z.number(),
          exit: z.number(),
        }),
      ),
    })
    .optional(),
  sourceSha256: z.string(),
  candidateSha256: z.string(),
  bindingSha256: z.string(),
  focus: vectorSchema,
  parts: z.array(
    z.object({
      id: z.string(),
      functionId: z.string(),
      motion: z.enum(['translation', 'rotation']),
      axis: vectorSchema,
      pivot: vectorSchema,
      range: z.array(z.number()),
      sourceAction: z.string(),
    }),
  ),
  sourceFrames: z.array(
    z.object({
      frame: z.number(),
      matrices: z.record(z.string(), z.array(z.number()).length(16)),
    }),
  ),
  durationSeconds: z.literal(3),
  fps: z.literal(24),
  artifacts: z.array(artifactSchema).length(6),
  contacts: z.array(
    z.object({
      kind: z.enum(['support', 'tool-contact', 'authored-tool-contact']),
      id: z.string(),
      machine: z.string(),
      stock: z.string(),
      local: vectorSchema,
      maxGap: z.literal(0.01),
      frames: z.tuple([z.number(), z.number()]),
    }),
  ),
  authority: z.object({
    kind: z.literal('unresolved'),
    binding_status: z.literal('pending_delivery'),
  }),
  scope: z.string(),
});
export const manifestSchema = z.object({
  version: z.literal(1),
  released: z.boolean(),
  cases: z.array(caseSchema).length(4),
});
export type FourCase = z.infer<typeof caseSchema>;
export type FourArtifact = z.infer<typeof artifactSchema>;
export type FourManifest = z.infer<typeof manifestSchema>;
export class FourError extends Error {
  constructor(
    readonly code: string,
    readonly reference: string,
  ) {
    super(`carbon-four:${code}: ${reference}`);
    this.name = 'FourError';
  }
}
