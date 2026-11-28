import { Box3, Vector3 } from 'three';
import type { OrthographicCamera, Scene } from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { TorpedoBofScene } from './torpedoBofScene';
import type { TorpedoBofState } from './torpedoBofState';
import { createBofProcessScene } from './bofProcessScene';
import type { BofProcessScene } from './bofProcessScene';
import { bofProcessBindingKey } from './bofProcessBinding';
import type { BofProcessOwner, BofProcessReceipt } from './bofProcessBinding';
import type { BofProcessState, BofProcessView } from './bofProcessState';
import { loadBofProcessSource } from './bofProcessSource';
import type { BofProcessSource } from './bofProcessSource';
import { BofProcessGeometryError } from './bofProcessDesign';
import { createFirstLadleLfViewport } from './firstLadleLfViewport';
import type { FirstLadleLfCallbacks, FirstLadleLfSnapshot } from './firstLadleLfViewport';

export type BofProcessSnapshot = { readonly state: BofProcessState; readonly view: BofProcessView; readonly firstLadleLf?: FirstLadleLfSnapshot };
export type BofProcessReceiptCallback = (receipt: BofProcessReceipt | null, reason: string, owner: BofProcessOwner) => void;
type Surface = { readonly scene: Scene; readonly camera: OrthographicCamera; readonly controls: OrbitControls; readonly canvas: HTMLCanvasElement };
type Context = { readonly transport: TorpedoBofScene; readonly torpedo: TorpedoBofState; readonly owner: BofProcessOwner; readonly snapshot: BofProcessSnapshot; readonly active: boolean; readonly width: number; readonly height: number };
export function createBofProcessViewport(surface: Surface, callback: BofProcessReceiptCallback, render: () => void, lfCallbacks?: FirstLadleLfCallbacks) {
  let layer: BofProcessScene | null = null, source: BofProcessSource | null = null, attempted = '', generation = 0, closed = false, boundTransport: TorpedoBofScene | null = null, pending: (() => void) | null = null;
  const { canvas, camera, controls, scene } = surface;
  const firstLadleLf = lfCallbacks ? createFirstLadleLfViewport(surface, lfCallbacks, render) : null;
  const clear = () => { firstLadleLf?.invalidate(); layer?.dispose(); layer = null; source = null; boundTransport = null; };
  return {
    apply: (context: Context): boolean => {
      const { transport, torpedo, owner, snapshot, active, width, height } = context;
      canvas.dataset.bofProcessActive = 'false';
      const key = `${owner.contextKey}:${owner.tappingEpoch}:${owner.torpedoEpoch}:${transport.bofPool.uuid}`;
      if (torpedo.stage !== 'returned' || torpedo.status !== 'finished') {
        if (attempted) { generation++; attempted = ''; clear(); callback(null, '', owner); }
        delete canvas.dataset.bofProcessObservation; return false;
      }
      const update = () => {
        if (closed || !source) return false;
        if (!layer) {
          try {
            if (source.product_id !== transport.binding.product_id) throw new BofProcessGeometryError('선택 제품 BOF 원본 불일치');
            layer = createBofProcessScene(transport, torpedo); boundTransport = transport; scene.add(layer.group); callback(layer.receipt, '', owner);
          } catch (error: unknown) { callback(null, error instanceof Error ? error.message : 'BOF 신규 배출 기하를 확인하지 못했습니다.', owner); return false; }
        }
        const bound = snapshot.state.bindingKey === bofProcessBindingKey(layer.receipt), visible = active && snapshot.view !== 'source' && bound;
        layer.prepare(visible);
        if (!bound) return false;
        let observation: ReturnType<BofProcessScene['observe']>;
        try { observation = layer.apply(snapshot.state, visible); }
        catch (error: unknown) { layer.prepare(false); callback(null, error instanceof Error ? error.message : 'BOF 실제 기하 바인딩 확인 실패', owner); delete canvas.dataset.bofProcessObservation; return false; }
        let stage = 'source';
        if (visible) {
          const target = snapshot.view === 'outlet' ? new Vector3(178.3, 1.135, 9.6) : snapshot.view === 'flow' ? new Vector3(178.3, .74, 9.6) : snapshot.view === 'receiver' ? new Vector3(178.3, .545, 9.6) : new Vector3(178.3, .83, 9.6);
          const extent = snapshot.view === 'outlet' ? new Vector3(.10, .10, .10) : snapshot.view === 'flow' ? new Vector3(.07, .10, .07) : snapshot.view === 'receiver' ? new Vector3(.15, .15, .15) : new Vector3(.25, .78, .25);
          const bounds = new Box3().setFromCenterAndSize(target, extent), section = snapshot.view === 'outlet';
          camera.zoom = 1; camera.up.set(0, 1, 0); camera.position.copy(target).add(section ? new Vector3(0, 0, .4) : snapshot.view === 'flow' ? new Vector3(.025, .015, .12) : snapshot.view === 'receiver' ? new Vector3(.10, .30, .16) : new Vector3(.18, -.15, .25)); controls.target.copy(target); camera.lookAt(target); camera.updateMatrixWorld(true);
          camera.near = section ? .399 : .001; camera.far = snapshot.view === 'design' ? 10000 : 2;
          let half = 0;
          for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) for (const z of [bounds.min.z, bounds.max.z]) {
            const p = new Vector3(x, y, z).applyMatrix4(camera.matrixWorldInverse); half = Math.max(half, Math.abs(p.y), Math.abs(p.x) * height / Math.max(1, width));
          }
          camera.top = half * 1.3; camera.bottom = -camera.top; camera.right = camera.top * width / Math.max(1, height); camera.left = -camera.right; camera.updateProjectionMatrix();
          stage = section ? 'new-bottom-bore-optical-section' : snapshot.view === 'flow' ? 'free-fall-observation-closeup' : snapshot.view === 'receiver' ? 'first-ladle-closeup' : 'new-bottom-discharge-context';
          canvas.setAttribute('aria-label', '동일 BOF 시료 용선→용강 변환과 신규 저부 관통 배출·첫 래들 수신');
        }
        const lfFocused = firstLadleLf && snapshot.firstLadleLf ? firstLadleLf.apply({ process: layer, bofState: snapshot.state, snapshot: snapshot.firstLadleLf, active, width, height }) : false;
        observation = layer.observe();
        canvas.dataset.bofProcessActive = String(visible); canvas.dataset.bofProcessStage = snapshot.state.stage;
        canvas.dataset.bofProcessObservation = JSON.stringify({ ...observation, source, camera: { stage: lfFocused ? 'first-ladle-lf-camera' : stage, position_m: camera.position.toArray(), target_m: controls.target.toArray(), near_m: camera.near, far_m: camera.far, vertical_m: camera.top - camera.bottom, optical_section_only: !lfFocused && snapshot.view === 'outlet' } });
        return visible || lfFocused;
      };
      pending = update;
      if (attempted !== key || boundTransport && boundTransport !== transport) {
        generation++; const run = generation; attempted = key; clear(); callback(null, '', owner);
        void loadBofProcessSource(transport.binding.product_id).then(loaded => { if (closed || generation !== run) return; source = loaded; pending?.(); render(); }).catch((error: unknown) => { if (!closed && generation === run) callback(null, error instanceof Error ? error.message : 'BOF 원본 자료 확인 실패', owner); });
      }
      return update();
    },
    invalidate: (owner: BofProcessOwner) => { generation++; attempted = ''; clear(); callback(null, '', owner); delete canvas.dataset.bofProcessObservation; canvas.dataset.bofProcessActive = 'false'; },
    dispose: () => { closed = true; generation++; clear(); firstLadleLf?.dispose(); },
  };
}
