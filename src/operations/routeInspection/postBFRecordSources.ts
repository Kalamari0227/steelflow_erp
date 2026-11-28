import { z } from 'zod';
import { transferTextSha, TransferSourceError } from './chargeTransferSource';

export const POST_BF_SOURCES = {
  stock: { path: 'backend/app/data/factory_stock_policy_v1.json', sha256: 'd21f41b20acfca4e53b2dc3353a48f86902e3a093aa6d2e9aca5f8f5dae994c3' },
  operations: { path: 'backend/app/data/operations_routes.json', sha256: '249afb25771f6b4659e7e7cb681f947cce1a095241af9bfe82800f4acd1f1d25' },
  recipe: { path: 'assets/source/steelmaking/recipe.json', sha256: 'ec4b81a55baf0df34361ffed324a64079a72a37b2372c6a387509c62b3e28479' },
  mechanics: { path: 'assets/source/steelmaking/mechanics.json', sha256: '96506b74be6a14c5bd7c115f97a095ae790ca58eb1d3618ebe5bbff4a60e5d2e' },
  upstream: { path: 'assets/source/steelmaking/upstream.py', sha256: '537474577cae5788c83f07f0e761c5b50dc358e4386ff7e3fd52f4af39a494b4' },
  manifest: { path: 'public/assets/steelworks/steelmaking/manifest.json', sha256: '0d7b7354c59ec8c32aad8d19ec1b03ba4d40a75badc0f39a53237f0ff59320d0' },
  layout: { path: 'shared/factory-layout.json', sha256: '6f399dba3052095d78ac6a9c458f0c8cb5790b413a868892a99ccbe8a5d3dc01' },
  transport: { path: 'backend/app/operations/transport.py', sha256: '6d9f2bab525bf0f51253e2127a1cdad42a837931afac8fce68fa0543e339be8e' },
  travel: { path: 'backend/app/operations/travel.py', sha256: '3a298cad4f2d9c8abd3337c400a72f918fcc908c0f6390a87da25a136bbc4689' },
  replay: { path: 'shared/miniature-post-bf-operations.json', sha256: 'd982c2febe6ca527b6ae5d335567de02b85274a4dcf8f0993c8ecab78a31bbe3' },
} as const;
export const POST_BF_SOURCE_KEYS = ['stock', 'operations', 'recipe', 'mechanics', 'upstream', 'manifest', 'layout', 'transport', 'travel', 'replay'] as const;
export type PostBFSourceTexts = { readonly [K in keyof typeof POST_BF_SOURCES]: string };
export const postBFFail = (detail: string): never => { throw new TransferSourceError('invalid', `post-BF ${detail}`); };

const point = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const rotation = z.tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()]);
const transform = z.object({ position_m: point, rotation_xyzw: rotation });
const contact = z.object({ id: z.string(), node_id: z.string(), role: z.string(), forms: z.array(z.string()), transform });
const step = z.object({ key: z.string(), ordinal: z.number().int(), source_step_id: z.string(), equipment_id: z.string(), role: z.string(), input_form: z.string(), output_form: z.string(), duration_ms: z.number().int().positive() });
const stock = z.object({ routes: z.array(z.object({ route_id: z.string(), product: z.string(), steps: z.array(step) })) });
const operations = z.object({ recipes: z.array(z.object({ product_id: z.string(), blocks: z.array(z.string()) })), upstream: z.array(z.object({ id: z.string(), steps: z.array(z.object({ id: z.string(), equipment_kind: z.string(), input_form: z.string(), output_form: z.string(), duration_ms: z.number().positive() })) })) });
const recipe = z.object({ models: z.array(z.object({ key: z.string(), variant: z.string(), kind: z.string(), forms: z.array(z.string()), motion_recipe: z.string() })) });
const mechanics = z.object({ models: z.array(z.object({ variant: z.string(), canonical_parts: z.array(z.string()), contacts: z.array(contact) })) });
const manifest = z.object({ assets: z.array(z.object({ id: z.string(), variant: z.string(), sockets: z.array(contact), nodes: z.array(z.object({ id: z.string(), parent_id: z.string().nullable(), transform })),
  lods: z.array(z.object({ level: z.number(), artifact: z.object({ path: z.string().regex(/^public\/assets\//), sha256: z.string().regex(/^[0-9a-f]{64}$/) }) })),
  moving_parts: z.array(z.object({ id: z.string(), node_id: z.string(), range: z.object({ min: z.number(), max: z.number(), unit: z.string() }), binding: z.object({ clip_id: z.string().optional(), clock: z.string().optional(), phase: z.string().optional() }) })),
})) });
const layout = z.object({ routes: z.array(z.object({ product_id: z.string(), equipment_ids: z.array(z.string()), path_ids: z.array(z.string()) })),
  paths: z.array(z.object({ id: z.string(), mode: z.string(), network: z.string(), from_location_id: z.string(), to_location_id: z.string(), vehicle_id: z.string().nullish(), pickup_crane_id: z.string().nullish(), drop_crane_id: z.string().nullish(), points: z.array(point).min(2) })),
  vehicles: z.array(z.object({ id: z.string(), mode: z.string(), network: z.string(), location_id: z.string(), capacity_kg: z.number().positive() })),
  cranes: z.array(z.object({ id: z.string(), location_id: z.string(), capacity_kg: z.number().positive() })),
});

export async function parsePostBFSources(texts: PostBFSourceTexts) {
  await Promise.all(POST_BF_SOURCE_KEYS.map(async key => {
    if (typeof texts[key] !== 'string') throw new TransferSourceError('missing', POST_BF_SOURCES[key].path);
    if (await transferTextSha(texts[key]) !== POST_BF_SOURCES[key].sha256) return postBFFail(`${key} SHA-256`);
  }));
  return { stock: stock.parse(JSON.parse(texts.stock)), operations: operations.parse(JSON.parse(texts.operations)), recipe: recipe.parse(JSON.parse(texts.recipe)), mechanics: mechanics.parse(JSON.parse(texts.mechanics)), manifest: manifest.parse(JSON.parse(texts.manifest)), layout: layout.parse(JSON.parse(texts.layout)) };
}

const files = {
  ...import.meta.glob<string>('../../../backend/app/data/{factory_stock_policy_v1,operations_routes}.json', { import: 'default', query: '?raw' }),
  ...import.meta.glob<string>('../../../backend/app/operations/{transport,travel}.py', { import: 'default', query: '?raw' }),
  ...import.meta.glob<string>('../../../assets/source/steelmaking/{recipe.json,mechanics.json,upstream.py}', { import: 'default', query: '?raw' }),
  ...import.meta.glob<string>('../../../public/assets/steelworks/steelmaking/manifest.json', { import: 'default', query: '?raw' }),
  ...import.meta.glob<string>('../../../shared/factory-layout.json', { import: 'default', query: '?raw' }),
  ...import.meta.glob<string>('../../../shared/miniature-post-bf-operations.json', { import: 'default', query: '?raw' }),
};
export async function loadPostBFSourceTexts(): Promise<PostBFSourceTexts> {
  const read = async (key: keyof PostBFSourceTexts) => {
    const load = files[`../../../${POST_BF_SOURCES[key].path}`];
    if (!load) throw new TransferSourceError('missing', POST_BF_SOURCES[key].path);
    return load();
  };
  const [stock, operations, recipe, mechanics, upstream, manifest, layout, transport, travel, replay] = await Promise.all(POST_BF_SOURCE_KEYS.map(read));
  if (stock === undefined || operations === undefined || recipe === undefined || mechanics === undefined || upstream === undefined || manifest === undefined || layout === undefined || transport === undefined || travel === undefined || replay === undefined) throw new TransferSourceError('missing', 'post-BF source bundle');
  return { stock, operations, recipe, mechanics, upstream, manifest, layout, transport, travel, replay };
}
