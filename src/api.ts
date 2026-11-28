import { z } from 'zod';
import { factoryMaterialDetailSchema } from './operations/contractsV3';
import ky, { HTTPError, TimeoutError } from 'ky';
import { ApiCommandReplySchema, EventHistorySchema, ApiWorldSchema } from './contracts';
import type { ApiCommandReply, ScenarioId, ApiWorld } from './contracts';

const client = ky.create({ prefixUrl: '/api/v1', timeout: 8000, retry: 0 });
export const getWorld = async (): Promise<ApiWorld> => {
  try { return ApiWorldSchema.parse(await client.get('world').json()); }
  catch (error) { return unavailable(error); }
};
export async function fetchEventHistory(runId?: string) {
  return EventHistorySchema.parse(await client.get('events', { searchParams: runId ? { run_id: runId } : {} }).json());
}
export type SimulationCommand =
  | { readonly action: 'play'; readonly speed?: 1 | 2 | 4 }
  | { readonly action: 'speed'; readonly speed: 1 | 2 | 4 }
  | { readonly action: 'pause' | 'reset' | 'step' }
  | { readonly action: 'scenario'; readonly scenario: ScenarioId };
export type CommandEnvelope = SimulationCommand & { readonly run_id: string; readonly command_id: string; readonly expected_revision?: number };
export class CanonicalUnavailable extends Error {
  constructor() { super('승인된 공장 번들이 준비되지 않아 운영을 시작할 수 없습니다. 실행 구성과 번들 등록 상태를 확인해 주세요.'); }
}
async function unavailable(error: unknown): Promise<never> {
  if (error instanceof HTTPError && error.response.status === 503) {
    const body: unknown = await error.response.clone().json();
    const parsed = z.object({ code: z.literal('canonical_bundle_unavailable') }).safeParse(body);
    if (parsed.success) throw new CanonicalUnavailable();
  }
  throw error;
}
export async function getFactoryMaterial(id: string) {
  try { return factoryMaterialDetailSchema.parse(await client.get(`materials/${encodeURIComponent(id)}`).json()); }
  catch (error) { return unavailable(error); }
}
export class ApiResponseError extends Error {
  constructor(readonly status: number, readonly code: string, readonly detail: string) {
    super(`${code}${detail ? `: ${detail}` : ''}`);
  }
}
export class SceneFrameUnavailable extends ApiResponseError {
  constructor(code: string, detail = '') { super(503, code, detail); }
}
export class CommandConflict extends ApiResponseError {
  constructor(message: string, code = 'stale_revision') { super(409, code, message); }
}
export class CommandTransportError extends Error {}

export async function sendCommand(command: CommandEnvelope): Promise<ApiCommandReply> {
  const path = command.action === 'scenario' ? `scenarios/${command.scenario}/activate` : `simulation/${command.action}`;
  const { run_id, command_id, expected_revision } = command;
  const payload = { run_id, command_id, ...(expected_revision === undefined ? {} : { expected_revision }) };
  const json = command.action === 'play' || command.action === 'speed' ? { ...payload, ...(command.speed === undefined ? {} : { speed: command.speed }) } : command.action === 'step' ? { ...payload, steps: 1 } : payload;
  try {
    return ApiCommandReplySchema.parse(await client.post(path, { json }).json());
  } catch (error) {
    if (error instanceof HTTPError && error.response.status === 409) throw new CommandConflict('명령 충돌: 실행 상태가 변경되었습니다.');
    if (error instanceof TypeError || error instanceof TimeoutError) throw new CommandTransportError('명령 응답을 받지 못했습니다.');
    return unavailable(error);
  }
}


/** Preserve wire text: the Task18 boundary rejects duplicate keys and lexical numbers. */
export async function getSceneFrame(): Promise<string> {
  try { return await client.get('scene-frame', { cache: 'no-store' }).text(); }
  catch (error) { return sceneFailure(error); }
}
const sceneReceiptSchema = z.object({
  schema_version: z.literal(3), command_id: z.string().min(1),
  applied_run_id: z.string().min(1), applied_revision: z.number().int().safe().nonnegative(), replayed: z.boolean(),
}).transform(({ schema_version: _schema, ...receipt }) => receipt);
export type SceneCommandReceipt = z.infer<typeof sceneReceiptSchema>;

/** The server currently includes a world; only authoritative receipt metadata crosses this boundary. */
export async function sendSceneCommand(command: CommandEnvelope): Promise<SceneCommandReceipt> {
  const path = command.action === 'scenario' ? `scenarios/${command.scenario}/activate` : `simulation/${command.action}`;
  const { run_id, command_id, expected_revision } = command;
  const payload = { run_id, command_id, ...(expected_revision === undefined ? {} : { expected_revision }) };
  const json = command.action === 'play' || command.action === 'speed'
    ? { ...payload, ...(command.speed === undefined ? {} : { speed: command.speed }) }
    : command.action === 'step' ? { ...payload, steps: 1 } : payload;
  try { return sceneReceiptSchema.parse(await client.post(path, { json }).json()); }
  catch (error) {
    if (error instanceof TypeError || error instanceof TimeoutError) throw new CommandTransportError('명령 응답을 받지 못했습니다.');
    return sceneFailure(error);
  }
}
async function sceneFailure(error: unknown): Promise<never> {
  if (!(error instanceof HTTPError)) throw error;
  const status = error.response.status;
  let body: unknown;
  try { body = await error.response.clone().json(); } catch { body = null; }
  const parsed = z.object({ code: z.string(), detail: z.string().optional() }).safeParse(body);
  const code = parsed.success ? parsed.data.code : `http_${status}`;
  const detail = parsed.success ? parsed.data.detail ?? '' : error.response.statusText;
  if (status === 409) throw new CommandConflict(detail, code);
  if (status === 503) throw new SceneFrameUnavailable(code, detail);
  throw new ApiResponseError(status, code, detail);
}
