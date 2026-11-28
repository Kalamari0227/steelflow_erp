import ky from 'ky';
import { Box3, Group, OrthographicCamera, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { OreHandoffScene } from './oreHandoffScene';
import type { PostBFRecord } from './postBFRecord';
import type { PostBFPhase } from './postBFPlayback';
import { createPostBFNativeTap, observePostBFNode } from './postBFNative';
import { disposeRouteGroup, fitRouteCamera } from './routeScene';
import { TransferSourceError } from './chargeTransferSource';

export async function loadPostBFScene(record: PostBFRecord, nativeBF: OreHandoffScene, signal: AbortSignal) {
  if (nativeBF.bf.userData.sourceSha256 !== record.bf.sha256) throw new TransferSourceError('invalid', '후속 BF 원본 해시');
  const url = new URL('/' + record.bof.path.replace(/^public\//, ''), window.location.origin);
  const bytes = await ky.get(url, { signal, retry: 0, timeout: 30000 }).arrayBuffer();
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('');
  if (hash !== record.bof.sha256) throw new TransferSourceError('invalid', '후속 BOF 원본 SHA-256');
  const native = await new GLTFLoader().parseAsync(bytes, new URL('.', url).href), bof = new Group();
  bof.name = 'postBFNativeBOF'; bof.position.fromArray(record.bof.position_m); bof.rotation.y = record.bof.yaw_rad; bof.scale.fromArray(record.bof.scale); bof.add(native.scene);
  const tap = createPostBFNativeTap(nativeBF.bf, nativeBF.animations, record.discharge.clip_name);
  const group = new Group(); group.name = 'postBFSourceInspection'; group.add(bof);
  try {
    if (signal.aborted) throw new DOMException('고로 후속 검사 취소', 'AbortError');
    const contact = (root: Group, contacts: PostBFRecord['bf']['contacts'], id: string) => {
      const definition = contacts.find(value => value.id === id), node = definition && root.getObjectByName(definition.node_id);
      if (!definition || !node) throw new TransferSourceError('invalid', `후속 원본 ${id} 접촉`);
      root.updateMatrixWorld(true);
      return node.localToWorld(new Vector3(...definition.offset_m));
    };
    const exit = contact(nativeBF.bf, record.bf.contacts, 'exit'), entry = contact(bof, record.bof.contacts, 'entry');
    const drill = nativeBF.bf.getObjectByName('tap_control'), runner = nativeBF.bf.getObjectByName('tap_race');
    if (!drill || !runner) throw new TransferSourceError('invalid', '후속 원본 드릴·러너');
    const targetFor = (phase: PostBFPhase) => {
      switch (phase) {
        case 'landed': case 'conversion': return nativeBF.bf.localToWorld(new Vector3(-.3, .8, 0));
        case 'gate': return nativeBF.bf.localToWorld(new Vector3(-.3, 9.35, 0));
        case 'drill': return drill.getWorldPosition(new Vector3());
        case 'runner': return runner.getWorldPosition(new Vector3());
        case 'exit': return exit.clone();
        case 'vehicle-reference': return exit.clone();
        case 'bof-boundary': case 'UNLOADING': case 'ARRIVED': return entry.clone();
        case 'WAITING': case 'LOADING': case 'IN_TRANSIT': return exit.clone();
      }
    };
    return {
      group,
      sample: (phase: PostBFPhase, elapsedS: number) => {
        const nativeTap = tap.sample(phase === 'drill' ? elapsedS : 0);
        return { scene_group_uuid: group.uuid, bf_uuid: nativeBF.bf.uuid, bof_uuid: bof.uuid, phase, native_tap: nativeTap, bf_exit_world_m: exit.toArray(), bof_entry_world_m: entry.toArray(), bof: observePostBFNode(bof), physical_travel_m: 0, physical_receipt: false, source_pins: record.sources };
      },
      focus: (camera: OrthographicCamera, phase: PostBFPhase, width: number, height: number) => {
        const target = targetFor(phase);
        const hearth = phase === 'landed' || phase === 'conversion';
        const receiver = phase === 'bof-boundary' || phase === 'UNLOADING' || phase === 'ARRIVED';
        if (receiver) {
          camera.zoom = 1; camera.up.set(0, 0, -1);
          camera.position.copy(target).add(new Vector3(0, 20, 0));
          camera.top = .75; camera.bottom = -.75; camera.right = .75 * width / height; camera.left = -camera.right;
          camera.near = 19.85; camera.far = 20.15;
          camera.lookAt(target); camera.updateProjectionMatrix();
          return target;
        }
        const size = receiver ? 6 : phase === 'runner' || phase === 'exit' || phase === 'vehicle-reference' ? 4.5 : 3;
        const bounds = new Box3().setFromCenterAndSize(target, new Vector3(size, size, size));
        fitRouteCamera(camera, bounds, width, height, false);
        camera.position.copy(target).add(hearth ? new Vector3(0, 0, 20) : receiver ? new Vector3(7, 5, 9) : new Vector3(2, 1.4, 5));
        camera.near = hearth ? 19.7 : .001; camera.far = hearth ? 20.3 : 10000;
        camera.lookAt(target); camera.updateProjectionMatrix();
        return target;
      },
      dispose: () => { tap.dispose(); disposeRouteGroup(group); },
    };
  } catch (error) { tap.dispose(); disposeRouteGroup(group); throw error; }
}
export type PostBFScene = Awaited<ReturnType<typeof loadPostBFScene>>;
