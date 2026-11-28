import {
  AmbientLight,
  Box3,
  Color,
  DirectionalLight,
  HemisphereLight,
  PerspectiveCamera,
  Mesh,
  Scene,
  Vector3,
  WebGLRenderer,
} from 'three';
import { FourError } from './schema';
import type { FourCase } from './schema';
import { catalog, digest, dispose, loadOriginal } from './source';
import type { FourLoaded } from './source';
import { FourClock } from './clock';
import { observe } from './observer';
import { assertBodies, bodyCollisions, cycleFrames } from './collision';
import type { CycleProof } from './collision';
import { assertContacts, measureContacts } from './geometry';
import { exportGeometry, requireOwnedQa } from './qa';
import { FOUR_MANIFEST_SHA256 } from './pin';
import type {
  FourAction,
  FourAngle,
  FourFrame,
  FourSnapshot,
} from './contract';
import './style.css';

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  testid: string,
  text?: string,
) {
  const e = document.createElement(tag);
  e.dataset.testid = testid;
  if (text) e.textContent = text;
  return e;
}
function select(
  testid: string,
  label: string,
  options: readonly (readonly [string, string])[],
) {
  const wrapper = document.createElement('label');
  wrapper.textContent = label;
  const input = element('select', testid);
  input.setAttribute('aria-label', label);
  for (const [value, text] of options) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = text;
    input.append(option);
  }
  wrapper.append(input);
  return { wrapper, input };
}
export function mountFourPanel(host: HTMLElement, onBack: () => void) {
  const lifecycle = new AbortController(),
    scene = new Scene();
  scene.background = new Color('#e9eef1');
  scene.add(
    new AmbientLight(0xffffff, 0.65),
    new HemisphereLight(0xffffff, 0x69757d, 2),
  );
  const light = new DirectionalLight(0xffffff, 3);
  light.position.set(7, 12, 8);
  scene.add(light);
  const camera = new PerspectiveCamera(35, 1, 0.01, 200);
  const renderer = new WebGLRenderer({
    antialias: true,
    alpha: false,
    preserveDrawingBuffer: true,
  });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  const panel = element('main', 'carbon-four-panel'),
    heading = document.createElement('h1');
  heading.textContent = '탄소강 family · 추가 원본 네 설비';
  panel.append(heading);
  const back = element(
    'button',
    'carbon-four-back',
    '기존 탄소강 family로 돌아가기',
  );
  back.addEventListener('click', onBack, { signal: lifecycle.signal });
  panel.append(back);
  const scope = document.createElement('p');
  scope.textContent =
    '원본 합성 시연 · 실제 GLB와 저작 동작 · 24 fps / 3초. 업무 배치·공정 승인과 분리된 family 검사입니다.';
  panel.append(scope);
  const controls = element('div', 'carbon-four-controls');
  controls.className = 'four-controls';
  panel.append(controls);
  const assetSelect = select('carbon-four-asset', '추가 설비', []),
    lodSelect = select('carbon-four-lod', 'LOD', [
      ['0', 'LOD 0'],
      ['1', 'LOD 1'],
      ['2', 'LOD 2'],
    ]),
    angleSelect = select('carbon-four-angle', '시점', [
      ['front', '정면'],
      ['side', '측면'],
      ['rear', '후면'],
      ['detail', '선택 부품 근접'],
      ['crop-detail', '황삭 전단 근접'],
      ['cutoff-detail', '사상 전단 근접'],
    ]),
    partSelect = select('carbon-four-part', '선택 부품', []);
  controls.append(
    assetSelect.wrapper,
    lodSelect.wrapper,
    angleSelect.wrapper,
    partSelect.wrapper,
  );
  const buttons = new Map<string, HTMLButtonElement>();
  for (const [id, label] of [
    ['play', 'Play'],
    ['pause', 'Pause'],
    ['block', 'Block'],
    ['resume', 'Resume'],
    ['reset', 'Reset'],
    ['contact', '원본 f37 중앙 팁 자세 (최초 절입 아님)'],
  ] as const) {
    const button = element('button', 'carbon-four-' + id, label);
    buttons.set(id, button);
    controls.append(button);
  }
  const status = element('output', 'carbon-four-status');
  status.setAttribute('aria-live', 'polite');
  panel.append(status);
  const errorBox = element('p', 'carbon-four-error');
  errorBox.setAttribute('role', 'alert');
  panel.append(errorBox);
  const note = element('p', 'carbon-four-scope');
  panel.append(note);
  renderer.domElement.dataset.testid = 'carbon-four-canvas';
  renderer.domElement.setAttribute(
    'aria-label',
    '추가 설비의 실제 3D 장비와 소재',
  );
  panel.append(renderer.domElement);
  host.replaceChildren(panel);
  const clock = new FourClock();
  let assets: FourCase[] = [],
    asset: FourCase | undefined,
    sample: FourLoaded | undefined,
    equipment: FourLoaded | undefined,
    loading: AbortController | undefined;
  let phase: FourSnapshot['phase'] = 'loading',
    error: string | null = null,
    lod = 0,
    angle: FourAngle = 'front',
    generation = 0,
    selectedPart = '',
    sequence = 0,
    renderSequence = 0,
    latest: FourFrame | null = null,
    rejected: FourFrame | null = null,
    dropped = 0,
    lastObservation = -Infinity,
    raf = 0,
    closed = false;
  let cycleProof: CycleProof = {
    frames: [],
    forbidden: [],
    testedPairs: 0,
    maximumInterpolationStep: 0.5,
    method: 'not yet checked',
  };
  const identities = element('pre', 'carbon-four-identities');
  panel.append(identities);
  const contactsOutput = element('pre', 'carbon-four-contacts');
  contactsOutput.tabIndex = 0;
  contactsOutput.setAttribute('aria-label', '전체 실제 양면 접촉 증거');
  panel.append(contactsOutput);
  const frames: FourFrame[] = [],
    actions: FourAction[] = [];
  let mutation:
    | {
        token: string;
        target: import('three').Object3D;
        geometry: import('three').BufferGeometry | null;
        quaternion: import('three').Quaternion;
        mode: import('./contract').FourMode;
        beforeHash: string;
        beforeState: string;
      }
    | undefined;
  function fail(reason: unknown) {
    if (closed) return;
    phase = 'error';
    error = reason instanceof Error ? reason.message : String(reason);
    errorBox.textContent = error;
    clock.hold('paused');
    rejected = latest;
    latest = null;
    update();
  }
  function updateClock() {
    status.textContent = `${asset?.label ?? '준비 중'} · LOD ${lod} · ${clock.mode === 'blocked' ? 'blocked · 차단 유지' : clock.mode === 'paused' ? 'paused · 정지 유지' : clock.mode === 'complete' ? 'complete · 복귀 완료' : clock.mode} · 실제 ${clock.elapsed.toFixed(3)} / 3.000 s · 원본 frame ${(1 + clock.elapsed * 24).toFixed(2)} / 73`;
  }
  function update() {
    updateClock();
    if (asset)
      identities.textContent = `보존 원본 SHA ${asset.originalSourceSha256}\n현재 ${asset.sourceSha256 === asset.originalSourceSha256 ? '원본' : '파생'} SHA ${asset.sourceSha256}\nNative binding SHA ${asset.bindingSha256}`;
    if (latest)
      contactsOutput.textContent = JSON.stringify(latest.contacts, null, 2);
    for (const option of angleSelect.input.options)
      if (['crop-detail', 'cutoff-detail'].includes(option.value))
        option.disabled = asset?.slug !== 'wire-shears';
    assetSelect.input.disabled = assets.length === 0;
    lodSelect.input.disabled = phase === 'loading';
    for (const [id, b] of buttons)
      b.disabled =
        phase !== 'ready' ||
        (id === 'resume' && !['blocked', 'paused'].includes(clock.mode)) ||
        (id === 'play' && clock.mode === 'running');
  }
  function act(action: string, event: Event) {
    const beforeMode = clock.mode;
    actions.push({
      sequence: (actions.at(-1)?.sequence ?? 0) + 1,
      action,
      trusted: event.isTrusted,
      acceptedAt: performance.now(),
      beforeMode,
      elapsedSeconds: clock.elapsed,
      nativeEventTime: event.timeStamp,
      asset: asset?.slug ?? '',
      lod,
    });
    if (actions.length > 64) actions.shift();
  }
  function view() {
    if (!sample) return;
    const bounds = new Box3().setFromObject(sample.gltf.scene),
      center = bounds.getCenter(new Vector3()),
      size = bounds.getSize(new Vector3());
    const span = Math.max(size.x, size.y, size.z),
      focus = new Vector3(...(asset?.focus ?? [0, 1, 0]));
    if (angle === 'crop-detail' || angle === 'cutoff-detail') {
      const target = angle === 'crop-detail' ? [-4, 1.65, 0] : [4.1, 1.5, 0];
      focus.set(target[0]!, target[1]!, target[2]!);
      camera.position.copy(focus).add(new Vector3(1.8, 1.1, 2.2));
      camera.lookAt(focus);
    } else if (angle === 'detail') {
      const part = sample.ids.get(selectedPart);
      if (part) {
        new Box3().setFromObject(part).getCenter(focus);
      }
      camera.position.copy(focus).add(new Vector3(2.8, 1.6, 3.1));
      camera.lookAt(focus);
    } else {
      const distance = (span * 1.55) / Math.min(1, camera.aspect);
      const direction =
        angle === 'front'
          ? new Vector3(0.32, 0.32, 1)
          : angle === 'side'
            ? new Vector3(1, 0.28, 0.05)
            : new Vector3(-0.32, 0.32, -1);
      camera.position
        .copy(center)
        .add(direction.normalize().multiplyScalar(distance));
      camera.lookAt(center);
    }
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
  }
  function resize() {
    if (closed) return;
    const width = Math.max(320, panel.clientWidth),
      height = Math.max(360, Math.min(680, innerHeight * 0.66));
    renderer.setSize(width, height);
    camera.aspect = width / height;
    view();
  }
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(panel);
  function capture() {
    if (phase === 'error' && rejected) return rejected;
    if (
      !asset ||
      !sample ||
      !equipment ||
      (phase !== 'ready' && phase !== 'error')
    )
      throw new FourError('not_ready', 'observer');
    const frame = observe({
      cycleProof,
      asset,
      sample,
      equipment,
      camera,
      renderer,
      sequence: ++sequence,
      renderSequence,
      generation,
      lod,
      angle,
      mode: clock.mode,
      elapsed: clock.elapsed,
      selectedPart,
    });
    latest = frame;
    return frame;
  }
  function evaluate() {
    if (!sample || !equipment) return;
    for (const original of [sample, equipment]) {
      original.mixer.setTime(Math.min(clock.elapsed, 3 - 1e-8));
      original.gltf.scene.updateMatrixWorld(true);
    }
  }
  function validatePair() {
    if (!sample || !equipment) return;
    for (const [id, node] of equipment.ids) {
      const paired = sample.ids.get(id);
      if (
        !paired ||
        Math.max(
          ...node.matrixWorld.elements.map((x, i) =>
            Math.abs(x - (paired.matrixWorld.elements[i] ?? Infinity)),
          ),
        ) > 1e-5
      )
        throw new FourError('equipment_sample_matrix', id);
    }
  }
  function releaseOriginal(original: FourLoaded) {
    scene.remove(original.gltf.scene);
    original.mixer.stopAllAction();
    original.mixer.uncacheRoot(original.gltf.scene);
    dispose(original.gltf);
  }
  function releaseOriginals() {
    for (const original of [sample, equipment])
      if (original) releaseOriginal(original);
    sample = undefined;
    equipment = undefined;
  }
  async function load(reset: boolean) {
    if (closed) return;
    if (mutation) throw new FourError('qa_restore_required', mutation.token);
    loading?.abort();
    loading = new AbortController();
    const ticket = ++generation,
      controller = loading;
    phase = 'loading';
    error = null;
    errorBox.textContent = '';
    latest = null;
    rejected = null;
    frames.length = 0;
    dropped = 0;
    const priorMode = clock.mode;
    clock.hold(priorMode === 'blocked' ? 'blocked' : 'paused');
    if (reset) clock.reset();
    else if (priorMode !== 'running') clock.mode = priorMode;
    releaseOriginals();
    update();
    if (!asset) return;
    note.textContent = asset.scope;
    try {
      const results = await Promise.allSettled([
        loadOriginal(asset, lod, 'equipment', controller.signal),
        loadOriginal(asset, lod, 'sample', controller.signal),
      ]);
      if (closed || ticket !== generation) {
        for (const result of results)
          if (result.status === 'fulfilled') releaseOriginal(result.value);
        return;
      }
      const eq = results[0],
        sa = results[1];
      if (eq?.status !== 'fulfilled' || sa?.status !== 'fulfilled') {
        for (const r of results)
          if (r.status === 'fulfilled') releaseOriginal(r.value);
        fail(
          eq?.status === 'rejected'
            ? eq.reason
            : sa?.status === 'rejected'
              ? sa.reason
              : new FourError('load', 'empty'),
        );
        return;
      }
      equipment = eq.value;
      sample = sa.value;
      const saved = clock.elapsed,
        proofFrames = cycleFrames(asset);
      let testedPairs = 0;
      for (const frame of proofFrames) {
        clock.elapsed = (frame - 1) / 24;
        evaluate();
        validatePair();
        const checked = bodyCollisions(asset, sample.ids, frame);
        testedPairs += checked.testedPairs;
        assertBodies(checked.collisions);
        assertContacts(measureContacts(asset, sample.ids, frame));
      }
      clock.elapsed = saved;
      evaluate();
      cycleProof = {
        frames: proofFrames,
        forbidden: [],
        testedPairs,
        maximumInterpolationStep: 0.5,
        method:
          'actual loaded triangles; all native keys/midpoints/boundaries + independently pinned native continuous clearance evidence',
      };
      scene.add(sample.gltf.scene);
      phase = 'ready';
      if (!selectedPart || !sample.ids.has(selectedPart))
        selectedPart = asset.parts[0]?.id ?? asset.id + '/root';
      partSelect.input.replaceChildren();
      for (const [id] of sample.ids) {
        const option = document.createElement('option');
        option.value = id;
        option.textContent = id.slice(asset.id.length + 1);
        partSelect.input.append(option);
      }
      partSelect.input.value = selectedPart;
      evaluate();
      validatePair();
      resize();
      update();
    } catch (reason) {
      if (closed || ticket !== generation) return;
      releaseOriginals();
      fail(reason);
    }
  }
  assetSelect.input.addEventListener(
    'change',
    (event) => {
      act('select-asset', event);
      asset = assets.find((a) => a.slug === assetSelect.input.value);
      if (
        asset?.slug !== 'wire-shears' &&
        ['crop-detail', 'cutoff-detail'].includes(angle)
      ) {
        angle = 'front';
        angleSelect.input.value = 'front';
      }
      selectedPart = '';
      void load(true).catch(fail);
    },
    { signal: lifecycle.signal },
  );
  lodSelect.input.addEventListener(
    'change',
    (event) => {
      act('select-lod', event);
      lod = Number(lodSelect.input.value);
      void load(false).catch(fail);
    },
    { signal: lifecycle.signal },
  );
  angleSelect.input.addEventListener(
    'change',
    (event) => {
      act('select-angle', event);
      const value = angleSelect.input.value;
      if (
        value === 'front' ||
        value === 'side' ||
        value === 'rear' ||
        value === 'detail' ||
        value === 'crop-detail' ||
        value === 'cutoff-detail'
      )
        angle = value;
      view();
    },
    { signal: lifecycle.signal },
  );
  partSelect.input.addEventListener(
    'change',
    (event) => {
      act('select-part', event);
      selectedPart = partSelect.input.value;
      if (angle === 'detail') view();
    },
    { signal: lifecycle.signal },
  );
  for (const [id, button] of buttons)
    button.addEventListener(
      'click',
      (event) => {
        if (phase !== 'ready') return;
        act(id, event);
        if (id === 'play' || id === 'resume') clock.play();
        else if (id === 'pause') clock.hold('paused');
        else if (id === 'block') clock.hold('blocked');
        else if (id === 'reset') clock.reset();
        else if (id === 'contact') clock.contact();
        update();
      },
      { signal: lifecycle.signal },
    );
  const geometry = () => {
    if (!sample) throw new FourError('not_ready', 'geometry');
    return exportGeometry(sample.ids);
  };
  const geometryState = () => {
    if (!sample) throw new FourError('not_ready', 'geometry hash');
    return JSON.stringify({
      geometry: geometry(),
      matrices: Object.fromEntries(
        Array.from(sample.ids, ([id, node]) => [
          id,
          node.matrixWorld.toArray(),
        ]),
      ),
    });
  };
  async function mutateGeometry(kind: 'pivot' | 'support') {
    await requireOwnedQa(lifecycle.signal);
    if (
      !asset ||
      !sample ||
      phase !== 'ready' ||
      clock.mode === 'running' ||
      mutation
    )
      throw new FourError('qa_mutation_state', 'held original required');
    const targetId =
        kind === 'support'
          ? asset.contacts.find((c) => c.kind === 'support')?.machine
          : asset.parts[0]?.id,
      target = targetId ? sample.ids.get(targetId) : undefined;
    if (!target) throw new FourError('qa_mutation_target', kind);
    const ticket = generation,
      beforeState = geometryState(),
      beforeHash = await digest(new TextEncoder().encode(beforeState).buffer),
      token = crypto.randomUUID(),
      quaternion = target.quaternion.clone();
    if (closed || generation !== ticket || phase !== 'ready')
      throw new FourError('qa_mutation_state', 'selection changed during hash');
    mutation = {
      token,
      target,
      geometry: target instanceof Mesh ? target.geometry : null,
      quaternion,
      mode: clock.mode,
      beforeHash,
      beforeState,
    };
    if (kind === 'support') {
      if (!(target instanceof Mesh))
        throw new FourError('qa_mutation_target', 'mesh required');
      target.geometry = target.geometry.clone();
      target.geometry.translate(0, -0.03, 0);
    } else {
      target.quaternion.invert();
      if (target.quaternion.angleTo(quaternion) < 1e-5) target.rotateY(Math.PI);
    }
    sample.gltf.scene.updateMatrixWorld(true);
    renderer.render(scene, camera);
    renderSequence++;
    const rejected = capture();
    const afterHash = await digest(
      new TextEncoder().encode(geometryState()).buffer,
    );
    try {
      validatePair();
      assertContacts(rejected.contacts);
      assertBodies(rejected.collisions);
      throw new FourError('qa_mutation_undetected', targetId ?? kind);
    } catch (reason) {
      fail(reason);
    }
    return { token, target: targetId ?? kind, beforeHash, afterHash };
  }
  function restoreGeometry(token: string) {
    if (!mutation || mutation.token !== token || !sample)
      throw new FourError('qa_restore_token', token);
    const previous = mutation;
    if (previous.target instanceof Mesh && previous.geometry) {
      if (previous.target.geometry !== previous.geometry)
        previous.target.geometry.dispose();
      previous.target.geometry = previous.geometry;
    }
    previous.target.quaternion.copy(previous.quaternion);
    mutation = undefined;
    evaluate();
    sample.gltf.scene.updateMatrixWorld(true);
    if (geometryState() !== previous.beforeState)
      throw new FourError('qa_restore_hash', previous.target.name);
    clock.mode = previous.mode;
    phase = 'ready';
    rejected = null;
    error = null;
    errorBox.textContent = '';
    validatePair();
    renderer.render(scene, camera);
    renderSequence++;
    const restored = capture();
    assertContacts(restored.contacts);
    assertBodies(restored.collisions);
    update();
  }
  const inspector = {
    geometry,
    mutateGeometry,
    restoreGeometry,
    snapshot: (): FourSnapshot => ({
      phase,
      error,
      asset: asset?.slug ?? '',
      lod,
      angle,
      mode: clock.mode,
      elapsedSeconds: clock.elapsed,
      nativeFrame: 1 + clock.elapsed * 24,
      durationSeconds: 3,
      generation,
      latest,
      rejected,
      dropped,
      actions: [...actions],
      manifestSha256: FOUR_MANIFEST_SHA256,
    }),
    drain: () => frames.splice(0),
    actions: () => [...actions],
    catalog: () => assets,
    inspect: capture,
  };
  window.carbonFourInspector = inspector;
  function loop(now: number) {
    if (closed) return;
    raf = requestAnimationFrame(loop);
    try {
      if (phase !== 'ready' || mutation) return;
      clock.tick(now);
      evaluate();
      renderer.render(scene, camera);
      renderSequence++;
      updateClock();
      validatePair();
      if (now - lastObservation >= 100) {
        lastObservation = now;
        const frame = capture();
        assertContacts(frame.contacts);
        assertBodies(frame.collisions);
        frames.push(frame);
        if (frames.length > 128) {
          frames.shift();
          dropped++;
        }
        update();
      }
    } catch (reason) {
      fail(reason);
    }
  }
  raf = requestAnimationFrame(loop);
  void (async () => {
    try {
      const rows = await catalog(lifecycle.signal);
      if (closed) return;
      assets = rows;
      for (const row of assets) {
        const option = document.createElement('option');
        option.value = row.slug;
        option.textContent = row.label;
        assetSelect.input.append(option);
      }
      asset = assets[0];
      await load(true);
    } catch (reason) {
      if (!closed) fail(reason);
    }
  })();
  function close() {
    if (closed) return;
    closed = true;
    cancelAnimationFrame(raf);
    loading?.abort();
    lifecycle.abort();
    resizeObserver.disconnect();
    if (
      mutation?.target instanceof Mesh &&
      mutation.geometry &&
      mutation.target.geometry !== mutation.geometry
    ) {
      mutation.target.geometry.dispose();
      mutation.target.geometry = mutation.geometry;
    }
    mutation = undefined;
    releaseOriginals();
    renderer.dispose();
    if (window.carbonFourInspector === inspector)
      delete window.carbonFourInspector;
    host.replaceChildren();
  }
  addEventListener('pagehide', close, { signal: lifecycle.signal, once: true });
  return { close };
}
