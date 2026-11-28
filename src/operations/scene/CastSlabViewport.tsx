import { useEffect, useRef, useState } from 'react';
import { AmbientLight, Box3, Color, DirectionalLight, DoubleSide, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, PerspectiveCamera, Scene, SphereGeometry, Vector3, WebGLRenderer } from 'three';
import type { Material } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { originalCastName } from './castInspectionAsset';
import type { CastInspectionAsset } from './castInspectionAsset';
import { CastPlayback } from './castPlayback';

type Sample = {
  readonly seconds: number; readonly duration: number; readonly playing: boolean; readonly frame: number; readonly renderedAtMs: number;
  readonly positions: readonly { readonly name: string; readonly worldM: readonly number[] }[];
};
type ViewControls = { readonly fit: () => void; readonly contact: () => void; readonly seek: (seconds: number) => void; readonly toggle: () => void };

export function CastSlabViewport({ asset }: { readonly asset: CastInspectionAsset }) {
  const host = useRef<HTMLDivElement>(null), controller = useRef<ViewControls | null>(null);
  const [sample, setSample] = useState<Sample>({ seconds: 0, duration: asset.clip?.duration ?? 0, playing: false, frame: 0, renderedAtMs: 0, positions: [] });
  const [contactView, setContactView] = useState(false), [error, setError] = useState('');
  useEffect(() => {
    const container = host.current;
    if (!container) return;
    let renderer: WebGLRenderer;
    try { renderer = new WebGLRenderer({ antialias: true }); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'WebGL을 시작할 수 없습니다.'); return; }
    const scene = new Scene();
    scene.background = new Color('#e8e4d9');
    const world = new Group();
    world.position.fromArray(asset.report.worldFromR4M);
    world.add(asset.gltf.scene);
    scene.add(world, new AmbientLight('#ffffff', 2));
    const light = new DirectionalLight('#ffffff', 3);
    light.position.set(540, 30, 35);
    scene.add(light);
    const camera = new PerspectiveCamera(42, 1, .01, 10000), orbit = new OrbitControls(camera, renderer.domElement);
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.domElement.setAttribute('aria-label', 'CAST-SLAB 실제 GLB 메시');
    container.append(renderer.domElement);
    const playback = asset.clip ? new CastPlayback(asset.gltf.scene, asset.clip) : null;
    const originals = new Map<Mesh, { readonly material: Material | Material[]; readonly renderOrder: number }>(), highlights: Material[] = [];
    const marker = new Mesh(new SphereGeometry(.025, 12, 8), new MeshBasicMaterial({ color: '#d12b67', transparent: true, opacity: 1, depthTest: false, depthWrite: false }));
    if (asset.contact) marker.position.copy(asset.contact.point);
    marker.visible = false; marker.renderOrder = 100;
    scene.add(marker);
    let focused = false, frameCount = 0, lastUi = -Infinity;
    const restore = () => { for (const [mesh, original] of originals) { mesh.material = original.material; mesh.renderOrder = original.renderOrder; } originals.clear(); highlights.splice(0).forEach(material => material.dispose()); marker.visible = false; };
    const frame = (target: Vector3, radius: number) => {
      const distance = radius / Math.sin(Math.min(camera.fov * Math.PI / 360, Math.atan(Math.tan(camera.fov * Math.PI / 360) * camera.aspect))) * 1.15;
      orbit.target.copy(target);
      camera.position.copy(target).add(new Vector3(1, .7, 1).normalize().multiplyScalar(distance));
      camera.near = Math.max(.001, distance / 10000); camera.far = Math.max(1000, distance * 100);
      camera.updateProjectionMatrix(); orbit.update();
    };
    const fitCurrent = () => {
      if (focused && asset.contact) frame(asset.contact.point, 1.2);
      else { const bounds = new Box3().setFromObject(world, true); frame(bounds.getCenter(new Vector3()), Math.max(bounds.getSize(new Vector3()).length() / 2, .1)); }
    };
    controller.current = {
      fit: () => { focused = false; setContactView(false); restore(); fitCurrent(); },
      contact: () => {
        if (!asset.contact) return;
        restore(); focused = true; setContactView(true);
        asset.gltf.scene.traverse(node => {
          if (!(node instanceof Mesh)) return;
          originals.set(node, { material: node.material, renderOrder: node.renderOrder });
          const selected = node === asset.contact?.moving || node === asset.contact?.fixed;
          const material = new MeshStandardMaterial({ color: node === asset.contact?.fixed ? '#dd781e' : selected ? '#0898ac' : '#84909a', transparent: true, opacity: selected ? .55 : .06, depthWrite: false, roughness: .7, side: DoubleSide });
          if (selected) { material.emissive.copy(material.color); material.emissiveIntensity = .35; }
          highlights.push(material); node.material = material; node.renderOrder = selected ? 2 : 0;
        });
        marker.visible = true; fitCurrent();
      },
      seek: value => playback?.seek(value),
      toggle: () => { if (playback?.playing) playback.pause(performance.now()); else playback?.play(performance.now()); },
    };
    const resize = new ResizeObserver(() => {
      const { width, height } = container.getBoundingClientRect();
      renderer.setSize(Math.max(1, width), Math.max(1, height)); camera.aspect = width / Math.max(1, height);
      camera.updateProjectionMatrix(); fitCurrent();
    });
    resize.observe(container);
    renderer.setAnimationLoop(() => {
      const now = performance.now();
      playback?.advance(now); orbit.update(); renderer.render(scene, camera); frameCount += 1;
      if (now - lastUi >= 100) {
        setSample({ seconds: playback?.seconds ?? 0, duration: asset.clip?.duration ?? 0, playing: playback?.playing ?? false, frame: frameCount, renderedAtMs: now,
          positions: asset.motionNodes.map(node => ({ name: originalCastName(node), worldM: node.getWorldPosition(new Vector3()).toArray() })) });
        lastUi = now;
      }
    });
    fitCurrent();
    return () => {
      controller.current = null; resize.disconnect(); renderer.setAnimationLoop(null); restore();
      playback?.dispose(); marker.geometry.dispose(); marker.material.dispose(); orbit.dispose();
      world.remove(asset.gltf.scene); renderer.dispose(); renderer.domElement.remove();
    };
  }, [asset]);
  return <section aria-label="실제 모델 관측">
    <div className="cast-stage">
    <div className="cast-controls">
      <button onClick={() => controller.current?.fit()}>모델 전체 맞춤</button>
      <button disabled={!asset.contact || !!error} aria-pressed={contactView} onClick={() => controller.current?.contact()}>접점 확대</button>
      <button disabled={!asset.clip || !!error} aria-pressed={sample.playing} onClick={() => controller.current?.toggle()}>{sample.playing ? '일시정지' : '검증 경로 재생'}</button>
      <label>클립 시간 <input aria-label="클립 시간" type="range" min="0" max={asset.clip?.duration ?? 0} step="0.01" value={sample.seconds} disabled={!asset.clip || !!error} onChange={event => controller.current?.seek(Number(event.target.value))} /></label>
    </div>
    <output role="timer" aria-label="클립 경과 시간" data-cast-sample={JSON.stringify(sample)}>경과 {sample.seconds.toFixed(2)} / {sample.duration.toFixed(2)} s · {sample.playing ? '재생 중' : sample.duration > 0 && sample.seconds >= sample.duration ? '완료 · 마지막 자세 유지' : '정지'}</output>
    {contactView && <p>검증된 보고 접점 · 청록: {asset.report.obstruction?.moving} · 주황: {asset.report.obstruction?.fixed} · 분홍: 접점 표식 · 주변 메시 반투명</p>}
    {error && <p role="alert">3D 표시 실패: {error}</p>}
    <div className="cast-viewport" ref={host} />
    </div>
    <p>드래그: 회전 · 휠/두 손가락: 확대 · 오른쪽 드래그: 이동</p>
    {!!sample.positions.length && <details><summary>실제 가동부 월드 좌표 · m · 원본 노드명</summary><div className="cast-pose-table"><table aria-label="실제 가동부 월드 좌표"><thead><tr><th>원본 노드명</th><th>X (m)</th><th>Y (m)</th><th>Z (m)</th></tr></thead><tbody>{sample.positions.map(node => <tr key={node.name}><td>{node.name}</td>{node.worldM.map((value, index) => <td key={index}>{value.toFixed(3)}</td>)}</tr>)}</tbody></table></div></details>}
  </section>;
}
