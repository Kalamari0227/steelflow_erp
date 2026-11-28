import { castStrandG08SupportMatches, snapshotCastStrandG08Observation, validCastStrandG08Fit } from './castStrandG08State';
import type { CastStrandG08Observation, CastStrandInstallationProfile } from './castStrandG08State';
import { Box3, Vector3 } from 'three';
import type { OrthographicCamera, Scene } from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { CastMoldScene } from './castMoldScene';
import type { CastMoldState } from './castMoldState';
import { castStrandBindingKey } from './castStrandBinding';
import type { CastStrandOwner, CastStrandReceipt } from './castStrandBinding';
import { createCastStrandScene } from './castStrandScene';
import type { CastStrandScene } from './castStrandScene';
import { pauseCastStrand } from './castStrandState';
import type { CastStrandCompletionProof, CastStrandState, CastStrandView } from './castStrandState';
import { CAST_STRAND_DESIGN as d } from './castStrandDesign';
import { createCastStrandSection } from './castStrandSection';
import { createCastStrandSlotSection } from './castStrandSlotSection';
import { createCastStrandSlotLabels } from './castStrandSlotLabels';

export type CastStrandSnapshot = { readonly state: CastStrandState; readonly installationProfile?: CastStrandInstallationProfile; readonly view: CastStrandView; readonly focused: boolean; readonly sourceTime_s?: number; readonly onApplied?: (state: CastStrandState, g08?: CastStrandG08Observation | null, preparationError?: string) => void };
export type CastStrandCallbacks = {
  readonly onReceipt: (receipt: CastStrandReceipt | null, reason: string, owner: CastStrandOwner) => void;
  readonly onComplete: (proof: CastStrandCompletionProof, owner: CastStrandOwner) => void;
};
type Surface = { readonly scene: Scene; readonly camera: OrthographicCamera; readonly controls: OrbitControls; readonly canvas: HTMLCanvasElement };
type Context = { readonly mold: CastMoldScene; readonly moldState: CastMoldState; readonly snapshot: CastStrandSnapshot; readonly active: boolean; readonly width: number; readonly height: number };
export function createCastStrandViewport({ scene, camera, controls, canvas }: Surface, callbacks: CastStrandCallbacks) {
  let lastPresented: CastStrandState | null = null, lastAcknowledged: CastStrandState | null = null;
  let installedProfile: CastStrandInstallationProfile | null = null;
  let layer: CastStrandScene | null = null, binding: CastMoldScene | null = null, key = '', epoch = -1;
  let section: ReturnType<typeof createCastStrandSection> | null = null;
  let slot: ReturnType<typeof createCastStrandSlotSection> | null = null;
  const slotLabels = createCastStrandSlotLabels(canvas);
  const clear = () => { installedProfile = null; lastPresented = null; lastAcknowledged = null; slotLabels.hide(); slot?.dispose(); slot = null; section?.dispose(); section = null; layer?.dispose(); layer = null; binding = null; key = ''; epoch = -1; canvas.dataset.castStrandActive = 'false'; delete canvas.dataset.castStrandObservation; delete canvas.dataset.castStrandStage; delete canvas.dataset.castStrandStatus; };
  return {
    apply: ({ mold, moldState, snapshot, active, width, height }: Context): boolean => {
      const owner = { moldBindingKey: moldState.bindingKey, moldEpoch: moldState.epoch };
      if (moldState.status !== 'finished' || moldState.stage !== 'received') { if (layer) { clear(); callbacks.onReceipt(null, '', owner); } return false; }
      try {
        if (snapshot.installationProfile && snapshot.state.installation_profile && snapshot.installationProfile !== snapshot.state.installation_profile) throw new Error('설치 프로필 snapshot/state 불일치');
        const nextKey = `${moldState.bindingKey}:${moldState.epoch}`;
        if (key !== nextKey || binding !== mold) {
          clear(); installedProfile = snapshot.installationProfile ?? snapshot.state.installation_profile ?? 'native-v5'; layer = createCastStrandScene(mold, moldState, scene, { installationProfile: installedProfile }); scene.add(layer.group, layer.comparison);
          const surface = layer.native.meshes.find(mesh => mesh.uuid === layer?.receipt.native_surface_uuid);
          if (!surface) throw new Error('실제 원본 지지 롤 단면의 표면 mesh가 없습니다.');
          section = createCastStrandSection(layer.native.meshes.filter(mesh => mesh.parent === surface.parent), layer.material, new Vector3(...d.native_roll_center_m)); scene.add(section.group);
          slot = createCastStrandSlotSection(layer.material, layer.hardware, [mold.hardware.collectorFloor, ...mold.hardware.collectorWalls]); scene.add(slot.group);
          binding = mold; key = nextKey; callbacks.onReceipt(layer.receipt, '', owner);
        }
        if (installedProfile !== (snapshot.installationProfile ?? snapshot.state.installation_profile ?? 'native-v5')) throw new Error('장면 생성 후 설치 프로필 변경 금지 · 새 원본 수신부터 설치를 선택하세요.');
        if (!layer || snapshot.state.bindingKey !== castStrandBindingKey(layer.receipt)) return false;
        if (epoch !== -1 && epoch !== snapshot.state.epoch) { layer.reset(); lastPresented = null; lastAcknowledged = null; } epoch = snapshot.state.epoch;
        const focused = active && snapshot.focused;
        const previous = lastPresented, requested = snapshot.state;
        const pending = previous && previous.bindingKey === requested.bindingKey && previous.epoch === requested.epoch
          && (requested.elapsed_s > previous.elapsed_s || requested.post_finish.elapsed_s > previous.post_finish.elapsed_s
            || requested.receiver_guide.elapsed_s > previous.receiver_guide.elapsed_s || requested.g08_receiver.elapsed_s > previous.g08_receiver.elapsed_s
            || requested.status === 'running' && previous.status !== 'running' || requested.post_finish.status === 'running' && previous.post_finish.status !== 'running'
            || requested.receiver_guide.status === 'running' && previous.receiver_guide.status !== 'running' || requested.g08_receiver.status === 'running' && previous.g08_receiver.status !== 'running');
        // A focus/source change can reach the viewport before the hook's pause commits.
        const appliedState = (!focused || snapshot.view === 'source') && pending ? pauseCastStrand(previous) : requested;
        const observation = layer.apply(appliedState, active && (focused || appliedState.stage !== 'ready'), focused ? snapshot.view : 'follow', snapshot.sourceTime_s ?? 0);
        lastPresented = appliedState;
        const rawG08 = observation.g08_receiver, native = rawG08 && 'native_positive_capacity_witness' in rawG08 ? rawG08.native_positive_capacity_witness : null;
        const g08: CastStrandG08Observation | null = rawG08 ? {
          ...snapshotCastStrandG08Observation(rawG08)!, physical_support_verified: rawG08.physical_support_verified && observation.support.valid,
          native_support: rawG08.native_support ?? {
            contact_roll_names: rawG08.native_contact.contacts.map(row => row.roll_name),
            simultaneous_distinct_native_contacts: rawG08.simultaneous_distinct_native_contacts,
            feasible: native?.valid === true, upward_fraction_range: native?.valid ? native.certified_upward_subrange : null,
            upward_witness_fraction: native?.valid ? native.upward_weight_fraction : null,
          },
        } : null;
        const display = section?.apply(focused && snapshot.view === 'contact') ?? null;
        const slotDisplay = slot?.apply(focused && snapshot.view === 'slot' && layer.group.visible) ?? null;
        slotLabels.hide();
        let labelFacts: ReturnType<typeof slotLabels.apply> = [], captionReserved = 0;
        if (focused) {
          const view = snapshot.view, x = d.initial_center_m[0], z = d.initial_center_m[2];
          const g08View = view === 'g08-mounted' || view === 'g08-close';
          const g08Fit = view === 'g08-mounted' ? g08?.camera_fit.mounted : view === 'g08-close' ? g08?.camera_fit.close : null;
          if (g08View && !validCastStrandG08Fit(g08Fit)) throw new Error('G08 실제 장착·접촉 기하의 카메라 경계 확인 대기');
          const g08Bounds = g08Fit ? new Box3().setFromPoints(g08Fit.points_m.map(point => new Vector3(...point))) : null;
          const bounds = g08Bounds ?? (view === 'guide' ? new Box3().setFromObject(layer.receiverGuide.hardware.group, true).union(new Box3().setFromObject(layer.receiverGuide.target, true)).union(new Box3(new Vector3(538.05, 3.3, 9.0), new Vector3(538.99, 4.5, 11.0))) : view === 'guide-contact' ? layer.receiverGuide.hardware.pockets.reduce((box, pocket) => box.union(new Box3().setFromObject(pocket.back, true)).union(new Box3().setFromObject(pocket.front, true)).union(new Box3().setFromObject(pocket.floor, true)), new Box3().setFromObject(layer.material, true)).expandByScalar(.025) : view === 'source' ? new Box3(new Vector3(x + 14 - 1.05, 4.30, z - 1.25), new Vector3(x + 14 + .55, 5.72, z + 1.25)) : view === 'follow' ? new Box3(new Vector3(538.06, 4.04, 8.60), new Vector3(539.58, 5.56, 11.40)) : view === 'mold' ? new Box3(new Vector3(x - .09, 4.78, z - .09), new Vector3(x + .09, 4.995, z + .34)) : slotDisplay?.bounds ?? display?.bounds ?? new Box3().setFromObject(layer.material, true).expandByScalar(.045));
          const target = bounds.getCenter(new Vector3()), offset = g08Fit ? new Vector3(...g08Fit.eye_offset_m) : view === 'guide-contact' ? new Vector3(.07, .01, .015) : view === 'guide' ? new Vector3(.4, -.5, -3) : view === 'source' ? new Vector3(2.6, 1.8, 4) : view === 'follow' ? new Vector3(1.4, 1.0, 3) : view === 'mold' ? new Vector3(.035, .30, .045) : view === 'section' || view === 'slot' && !slotDisplay ? new Vector3(0, .08, 0).applyQuaternion(layer.material.getWorldQuaternion(layer.material.quaternion.clone())).add(new Vector3(0, 0, .12)) : new Vector3(0, 0, .6);
          const caption = canvas.parentElement?.querySelector<HTMLElement>('[data-testid="ore-journey-caption"]');
          captionReserved = slotDisplay || view === 'guide-contact' || g08View ? Math.max(view === 'guide-contact' || g08View ? 100 : 90, (caption?.offsetTop ?? 12) + (caption?.offsetHeight ?? 0) + 8) : 0;
          const contentHeight = Math.max(1, height - captionReserved);
          camera.zoom = 1; camera.up.set(0, 1, 0); if (g08Fit) camera.up.fromArray(g08Fit.up ?? [0, 1, 0]); camera.near = display || slotDisplay ? .5999 : .001; camera.far = display || slotDisplay ? .6001 : view === 'source' ? 100 : g08Bounds ? Math.max(20, offset.length() + g08Bounds.getSize(new Vector3()).length() * 2) : 20; camera.position.copy(target).add(offset); controls.target.copy(target); camera.lookAt(target); camera.updateMatrixWorld(true);
          let half = 0;
          for (const bx of [bounds.min.x, bounds.max.x]) for (const by of [bounds.min.y, bounds.max.y]) for (const bz of [bounds.min.z, bounds.max.z]) { const point = new Vector3(bx, by, bz).applyMatrix4(camera.matrixWorldInverse); half = Math.max(half, Math.abs(point.y), Math.abs(point.x) * contentHeight / Math.max(1, width)); }
          camera.top = Math.max(.035, half) * 1.12 * height / contentHeight; camera.bottom = -camera.top; camera.right = camera.top * width / Math.max(1, height); camera.left = -camera.right;
          if (slotDisplay || view === 'guide-contact' || g08View) { const shift = camera.top * captionReserved / Math.max(1, height); if (g08Fit) { const displacement = camera.up.clone().normalize().multiplyScalar(shift); camera.position.add(displacement); controls.target.add(displacement); } else { camera.position.y += shift; controls.target.y += shift; } camera.lookAt(controls.target); camera.updateMatrixWorld(true); }
          camera.updateProjectionMatrix();
          if (slotDisplay) labelFacts = slotLabels.apply(slotDisplay.anchors, camera, width, height, slotDisplay.observation.diagnostics);
          canvas.setAttribute('aria-label', view === 'g08-mounted' ? installedProfile === 'original-guide-only' ? '원본 가이드 전용·실제 두 원본 롤 궤도 전체 보기' : 'G08 신규 수신 장치·실제 원본 장착부 전체 보기' : view === 'g08-close' ? installedProfile === 'original-guide-only' ? '같은 실제 시편·기존 가이드·원본 롤 접촉 근접 보기' : 'G08 같은 실제 시편·받침·접촉 근접 보기' : view === 'guide-contact' ? '실제 같은 시편·두 받침 포켓·분리 패드 근접 보기 · 신규 국소 설계' : view === 'guide' ? '신규 실제 수신 가이드·대체판 고정·두 원본 롤·전체 이송 경로' : slotDisplay ? '슬롯 통과 종단면 Z=10.035m · 앞쪽 접촉 패드·선택 부품 · 실제 경계1px표시 · 전체 연결은 FOLLOW' : view === 'slot' ? '실제 수신 판·liner 근접 보기 · 국소 슬롯 단면은 시작 후 표시' : display ? `${display.observation.label} · 청록 원본 롤·진한 주황 같은 시편·1px 파생 윤곽선·전면 기구 표시 절단` : view === 'source' ? '원본 GLB 몰드 진동 60mm 별도 비교 · 국소 시편 시각·소유권·기하 보존' : view === 'section' ? '같은 수신 판·liner·픽업·슬롯 근접 보기 · 실제 물리 기하 보존' : view === 'mold' ? '같은 실제 수신 판·신규 진공 픽업·옆으로 이동하는 collector·실제 열린 슬롯' : '원본 타워와 연결한 신규 국소 carrier·고화 시편·실제 원본 롤 지지 인출');
        }
        canvas.dataset.castStrandActive = String(focused && snapshot.view !== 'source'); canvas.dataset.castStrandStage = appliedState.stage; canvas.dataset.castStrandStatus = appliedState.status;
        canvas.dataset.castStrandObservation = JSON.stringify({ ...observation, focused, view: snapshot.view, display_section: display?.observation ?? null, display_slot_section: slotDisplay ? { ...slotDisplay.observation, caption_reserved_px: captionReserved, labels: labelFacts } : snapshot.view === 'slot' ? { active: false, fallback: '실제 수신 판·liner 근접 보기; 국소 대체판 비활성', sections: [] } : null, camera: { stage: `cast-strand-${snapshot.view}`, position_m: camera.position.toArray(), target_m: controls.target.toArray(), vertical_m: camera.top - camera.bottom, near_m: camera.near, far_m: camera.far, caption_reserved_px: captionReserved } });
        if (focused && snapshot.view !== 'source') { lastAcknowledged = appliedState; snapshot.onApplied?.(appliedState, g08, observation.g08_preparation_error ?? observation.g08_preparation.failure_reason ?? ''); }
        if (focused && snapshot.view !== 'source' && (snapshot.state.status === 'verifying' || snapshot.state.post_finish.status === 'verifying' || snapshot.state.receiver_guide.status === 'verifying' || snapshot.state.g08_receiver.status === 'verifying')) callbacks.onComplete({ bindingKey: snapshot.state.bindingKey, epoch: snapshot.state.epoch, supported: observation.receipt_verified, first_withdrawal_receipt: observation.first_withdrawal_receipt, post_finish_supported: observation.post_finish.receipt_verified, receiver_guide_supported: observation.receiver_guide.receipt_verified, g08_receiver: snapshot.state.g08_receiver.status === 'verifying' ? g08 : null }, owner);
        return focused;
      } catch (error: unknown) {
        slotLabels.hide(); slot?.apply(false); section?.apply(false);
        const reason = error instanceof Error ? error.message : '같은 시편·실제 원본 롤 인계 확인 실패';
        let held = false;
        // Physical apply owns rollback. Keep the old pose visible only if the real scene accepts it again.
        if (layer && lastAcknowledged && snapshot.state.g08_receiver.status !== 'idle' && active && snapshot.focused && snapshot.view !== 'source'
          && lastAcknowledged.bindingKey === snapshot.state.bindingKey && lastAcknowledged.epoch === snapshot.state.epoch) {
          try {
            const safe = pauseCastStrand(lastAcknowledged), observation = layer.apply(safe, true, snapshot.view, snapshot.sourceTime_s ?? 0);
            if (observation.support.valid && castStrandG08SupportMatches(safe, snapshotCastStrandG08Observation(observation.g08_receiver))) {
              lastPresented = safe; held = true; canvas.dataset.castStrandStage = safe.stage; canvas.dataset.castStrandStatus = safe.status;
              canvas.dataset.castStrandObservation = JSON.stringify({ ...observation, focused: true, view: snapshot.view, recovery_last_supported_pose: true, recovery_reason: reason });
            }
          } catch { /* The original failure stays visible; an unverified fallback cannot be shown. */ }
        }
        if (!held) { layer?.prepare(false); delete canvas.dataset.castStrandObservation; if (snapshot.state.g08_receiver.status !== 'idle') snapshot.onApplied?.(snapshot.state, null, reason); }
        canvas.dataset.castStrandActive = String(held); callbacks.onReceipt(null, reason, owner); return held;
      }
    }, invalidate: clear, dispose: () => { clear(); slotLabels.dispose(); },
  };
}
