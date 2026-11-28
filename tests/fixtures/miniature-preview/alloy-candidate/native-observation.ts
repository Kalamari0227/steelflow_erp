import { z } from 'zod';
import { inspectSelectedMaterial } from './material-inspection';
import type { MaterialAsset } from './material-sources';

let packets: Record<string, unknown> = {};
export function setMaterialSources(input: unknown) { packets = z.record(z.string(), z.unknown()).parse(input); }
export function nativeForOwner(asset: MaterialAsset, loadedGlbs: MaterialAsset['lods']) {
  return inspectSelectedMaterial(asset, { payload: packets[asset.owner], loadedGlbs });
}
export function nativeView(result: ReturnType<typeof nativeForOwner>) {
  switch (result.status) {
    case 'not_selected': return { status: result.status, operationalAcceptance: false };
    case 'invalid_join': return { status: result.status, code: result.code, operationalAcceptance: false };
    case 'bound': return { status: result.status, display: result.display, scope: result.scope,
      owner: result.owner, runId: result.run.id, packetSha256: result.packetSha256,
      routeStepId: result.process.route_step_id, processId: result.process.id,
      input: result.input, outputs: result.outputs, splitLineage: result.edges,
      timesMs: result.custodyTiming, acquisition: result.acquisition,
      dimensions: result.dimensions, worldPose: 'unknown', v3Binding: result.v3Binding,
      operationalAcceptance: false };
  }
}
