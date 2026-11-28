import { Component, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { Canvas } from '@react-three/fiber';
import { Mesh } from 'three';
import type { Group } from 'three';
import { AssetManifestError } from '../../../src/operations/scene/assets/manifest';
import { AssetInstance } from '../../../src/operations/scene/assets/AssetInstance';
import { visualTokens as tokens } from '../../../src/operations/scene/visualTokens';
import { MaterialEntity as SteelMaterial, FixtureCarrier } from '../steelmaking/material';
import { MaterialEntity as HotMaterial } from '../hot-rolling/material';
import { carbonSample } from './carbon-samples';
import type { CarbonFamilyRegistry } from './carbon-family';
import pins from '../../../assets/source/steelmaking/miniature/carbon/provenance.json';
import controlLaw from '../../../assets/source/steelmaking/miniature/carbon/delivery/control-law.json';
import { applyCarbonSurfaces } from './carbon-surfaces';
import type { CarbonPresentation, CarbonStyleLease } from './carbon-surfaces';
import { useInspectorClock } from './carbon-clock';
import type { InspectorMode } from './carbon-clock';
import { CarbonObservationProbe, createCarbonLog } from './carbon-observation';
import type { CarbonFailure } from './carbon-observation';

declare global { interface Window { carbonInspector?: { snapshot: () => unknown; controlState?: () => unknown; controlFrames?: () => readonly unknown[] }; } }
class CarbonBoundary extends Component<{ children: ReactNode }, { error: string }> {
  state = { error: '' };
  static getDerivedStateFromError(error: unknown) { return { error: error instanceof Error ? error.message : String(error) }; }
  render() { return this.state.error ? <p role="alert">{this.state.error}</p> : this.props.children; }
}
function pinnedControlLaw(source:CarbonFamilyRegistry,id:string){
  const asset=source.registry.asset(id),qa=source.identity.mode==='qa-native'||source.identity.mode==='qa-canonical';
  const declared=controlLaw.assets.find(row=>row.assetId===id&&row.family===asset.family&&
    (qa?(source.identity.mode==='qa-native'?row.manifest.sha256:row.canonical.sha256)===source.identity.parent.sha256:row.manifest.sha256===source.manifestHash));
  if(!declared||declared.frames.length!==65)throw new AssetManifestError('carbon:malformed_source',id+' missing pinned original family law');
  return declared;
}
function AssetView({ source, id }: { source: CarbonFamilyRegistry; id: string }) {
  const { registry, manifestHash } = source;
  const asset = registry.asset(id);
  const [error, setError] = useState(''), [lod, setLod] = useState(0), [angle, setAngle] = useState('front');
  const [committedStyle, setCommittedStyle] = useState<CarbonStyleLease | null>(null), [readyGeneration, setReadyGeneration] = useState<number | null>(null);
  const presentation = useRef<CarbonPresentation>({ phase: 'loading', generation: 0, requestedLevel: 0, selectionId: id, lease: null });
  const styled = committedStyle !== null && presentation.current.lease === committedStyle &&
    presentation.current.generation === committedStyle.stamp.generation && presentation.current.selectionId === id &&
    committedStyle.stamp.level === lod && ['styled', 'ready'].includes(presentation.current.phase);
  const ready = styled && presentation.current.phase === 'ready' && readyGeneration === committedStyle?.stamp.generation;
  const durationMs = useMemo(() => {
    const { envelope } = carbonSample(registry.manifest, asset, 0, 'paused', manifestHash).value;
    return envelope.phase_end_ms - envelope.phase_start_ms;
  }, [registry, asset, manifestHash]);
  const { time, index, act } = useInspectorClock(ready && !error, durationMs);
  const sample = useMemo(() => carbonSample(registry.manifest, asset, index, time.mode === 'running' ? 'running' : time.mode === 'blocked' ? 'blocked' : 'paused', manifestHash), [registry, asset, index, time.mode, manifestHash]);
  const controlFrames = useMemo(() => {
    const declared=pinnedControlLaw(source,id);
    return Object.freeze(declared.frames.map(frame=>Object.freeze({...frame,material:Object.freeze(frame.material),matrix:Object.freeze(frame.matrix),channels:Object.freeze(frame.channels.map(channel=>Object.freeze(channel)))})));
  }, [asset,manifestHash]);
  const { pose } = sample.value;
  const entity = useMemo(() => {
    registry.beginRun(pose.run_id, sample.value.envelope.bundle_hash);
    return registry.entity({ run_id: pose.run_id, entity_type: 'equipment', entity_id: pose.owner_id, bundle_hash: sample.value.envelope.bundle_hash }, asset.id);
  }, [registry, asset, pose.run_id, pose.owner_id, sample.value.envelope.bundle_hash]);
  const [log] = useState(createCarbonLog);
  const latestSample = useRef(sample); latestSample.current = sample;
  const activeStyle = useRef<CarbonStyleLease | null>(null);
  const presentationGroup = useRef<Group | null>(null);
  const actions = useRef<unknown[]>([]);
  const action = (mode: InspectorMode, event: ReactMouseEvent<HTMLButtonElement>) => {
    const handlerEnteredWallMs = performance.now(), row = log.latest, native = event.nativeEvent, button = event.currentTarget, rect = button.getBoundingClientRect();
    const hit = document.elementFromPoint(native.clientX,native.clientY);
    const clockReceipt = act(mode);
    if (actions.current.length < 16) actions.current.push({ sequence:actions.current.length+1, mode, sampledWallMs:clockReceipt.acceptedAtWallMs,
      beforeMode:clockReceipt.before.mode, beforeElapsedMs:time.elapsedMs, beforeSampledWallMs:row?.sampledWallMs??null, clockReceipt,
      native:{trusted:native.isTrusted,eventTimeStampMs:native.timeStamp,handlerEnteredWallMs,type:native.type,button:native.button,detail:native.detail,pointerType:'pointerType' in native?String(native.pointerType):'mouse',
        x:native.clientX,y:native.clientY,label:button.textContent?.trim(),hit:hit===button||!!hit&&button.contains(hit),rect:{x:rect.x,y:rect.y,width:rect.width,height:rect.height}},
      presentedFrame:row,
      binding:row&&presentation.current.phase==='ready'?{assetId:row.assetId,identity:row.identity,durationMs:row.durationMs,lease:row.lease,
        material:{id:row.material.id,attachment:row.material.attachment,version:row.material.version},manifestHash,bundleId:sample.value.envelope.bundle_id}:null });
  };
  const fail = useCallback((failure: CarbonFailure) => { setError(`${failure.code}: ${failure.reference} · ${JSON.stringify(failure.observed)}`); }, []);
  useEffect(() => {
    const controller = { controlFrames: () => controlFrames,
      controlState: () => ({ latest: log.latest, stream: log.stream, failure: log.failure, actions: actions.current,
        presentation: { phase: presentation.current.phase, committedStamp: presentation.current.lease?.stamp ?? null },
        source: { asset: asset.id, family: asset.family, manifestHash, evaluatedBundleHash: sample.value.envelope.bundle_hash, bundleId: sample.value.envelope.bundle_id } }),
      snapshot: () => ({ ...log, controlLaw:controlFrames, presentation: { phase: presentation.current.phase, generation: presentation.current.generation, requestedLevel: presentation.current.requestedLevel, selectionId: presentation.current.selectionId, committedStamp: presentation.current.lease?.stamp ?? null }, actions: actions.current, attempt: new URLSearchParams(location.search).get('qa-attempt'),
      source: { family: asset.family, manifestHash, evaluatedBundleHash: sample.value.envelope.bundle_hash, asset: asset.id, variant: asset.variant, placements: asset.placement_ids, lods: asset.lods, editableSource: asset.source.artifact, canonicalSource: pins.assets.find(row=>row.id===id)?.source, canonicalManifest: source.identity.canonical, parentManifest:source.identity.parent, receivedManifest:source.identity.manifest, mode:source.identity.mode, bundleId:sample.value.envelope.bundle_id },
      scope: 'family_authorized_synthetic_inspector', independentVisualApproval: 'pending' }) };
    window.carbonInspector = controller;
    return () => { if (window.carbonInspector === controller) delete window.carbonInspector; };
  }, [asset, id, log, manifestHash, source, controlFrames, sample.value.envelope.bundle_hash, sample.value.envelope.bundle_id]);
  const invalidatePresentation = (level: number) => {
    // This synchronous barrier precedes any style release or asynchronous scene replacement.
    entity.root.visible = false; if (presentationGroup.current) presentationGroup.current.visible = false;
    presentation.current = { ...presentation.current, phase: 'loading', generation: presentation.current.generation + 1, requestedLevel: level, selectionId: id };
    log.latest = null;
    setReadyGeneration(null); setCommittedStyle(null);
  };
  const requestLevel = (level: number) => {
    if (level === lod) return;
    invalidatePresentation(level); setLod(level);
  };
  const presented = useCallback((generation: number) => {
    if (presentation.current.phase === 'ready' && presentation.current.generation === generation) setReadyGeneration(generation);
  }, []);
  useLayoutEffect(() => {
    invalidatePresentation(lod); setError('');
    const generation = presentation.current.generation;
    let active = true;
    entity.applyPose(latestSample.current.value.pose);
    void entity.show(lod).then(() => {
      if (!active || presentation.current.generation !== generation || presentation.current.selectionId !== id || presentation.current.requestedLevel !== lod) return;
      if (entity.level !== lod) throw new Error(`carbon:lease_identity: loaded level ${entity.level}, requested ${lod}`);
      const previousStyle = activeStyle.current;
      const artifact = asset.lods.find(row=>row.level===lod)?.artifact;
      if (artifact?.status !== 'built') throw new Error('carbon:provenance: missing selected artifact');
      const receipt = source.received(artifact.path);
      if (receipt.sha256 !== artifact.sha256) throw new Error('carbon:provenance: selected scene receipt');
      const nextStyle = applyCarbonSurfaces(entity, generation, id, source.identity.mode, receipt);
      entity.setSelected(true);
      entity.root.traverse(node => { node.userData.carbonCandidate = true; if (node instanceof Mesh) { node.castShadow = true; node.receiveShadow = true; } });
      activeStyle.current = nextStyle;
      presentation.current = { phase: 'styled', generation, requestedLevel: lod, selectionId: id, lease: nextStyle };
      previousStyle?.release();
      setCommittedStyle(nextStyle);
      // Only the R3F layout commit that mounts matching material/probe may expose this root.
    }).catch((failure: unknown) => {
      if (!active || presentation.current.generation !== generation) return;
      entity.root.visible = false; presentation.current.phase = 'error'; log.latest = null;
      entity.hide(); activeStyle.current?.release(); activeStyle.current = null;
      const observed = failure instanceof Error ? failure.message : String(failure);
      log.failure = { code: 'carbon:load', reference: `${asset.variant}/LOD${lod}/generation${generation}`, observed };
      setError(observed);
    });
    return () => {
      active = false;
      if (presentation.current.generation === generation) {
        entity.root.visible = false; presentation.current.phase = 'loading'; presentation.current.generation++; log.latest = null;
      }
      // Keep the old style lease intact until the successor is styled, or final unmount.
    };
  }, [entity, asset, id, lod, source]);
  useEffect(() => { entity.applyPose(sample.value.pose); }, [entity, sample]);
  useLayoutEffect(() => () => {
    entity.root.visible = false; if (presentationGroup.current) presentationGroup.current.visible = false; presentation.current.phase = 'disposed'; presentation.current.generation++; log.latest = null;
    entity.hide(); activeStyle.current?.release(); activeStyle.current = null;
  }, [entity]);
  let actualTriangles = 0;
  entity.root.traverse(node => { if (node instanceof Mesh) actualTriangles += (node.geometry.index?.count ?? node.geometry.getAttribute('position').count) / 3; });
  return <>
    <p data-testid="carbon-status">{error ? '후보 오류' : ready ? '실제 후보 표시' : '읽는 중'}</p>
    {error && <p role="alert">{error}</p>}
    <span data-testid="carbon-target-triangles">{actualTriangles}</span>
    <div className="carbon-controls">
      <button disabled={!ready || !!error || !['idle', 'complete'].includes(time.mode)} onClick={event => action('running', event)}>Play</button>
      <button disabled={!ready || !!error || time.mode !== 'running'} onClick={event => action('paused', event)}>Pause</button>
      <button disabled={!ready || !!error || time.mode !== 'running'} onClick={event => action('blocked', event)}>Block</button>
      <button disabled={!ready || !!error || !['blocked', 'paused'].includes(time.mode)} onClick={event => action('running', event)}>Resume</button>
      <button disabled={!ready || !!error || time.mode === 'running'} onClick={event => action('idle', event)}>Reset to idle</button>
      <label>관측 각도 <select aria-label="관측 각도" value={angle} onChange={e => setAngle(e.target.value)}>{['front', 'side', 'rear', 'close'].map(value => <option key={value}>{value}</option>)}</select></label>
      {[0, 1, 2].map(level => <button key={level} disabled={!ready || !!error || time.mode === 'running'} aria-pressed={lod === level} onClick={() => requestLevel(level)}>LOD {level}</button>)}
    </div>
    <p data-testid="carbon-clock">{time.mode} · {Math.floor(time.elapsedMs)} / {durationMs} ms · 1× · live family sample {index}/64</p>
    <div className="carbon-viewport"><span className="carbon-label">T8 candidate · {asset.variant.split(':').at(-1)} · LOD {lod}</span><Canvas shadows frameloop="demand" dpr={1} camera={{ position: [16, 12, 18], fov: 42, near: .05, far: 2000 }} gl={{ preserveDrawingBuffer: true }}>
      <color attach="background" args={[tokens.palette.background]} />
      <ambientLight intensity={tokens.lighting.fillIntensity} color={tokens.lighting.fillColor} />
      <directionalLight position={[-6, 10, 5]} color={tokens.lighting.keyColor} intensity={tokens.lighting.keyIntensity} castShadow shadow-mapSize={[1024, 1024]} />
      <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow><planeGeometry args={[160, 160]} /><meshStandardMaterial color={tokens.palette.ground} {...tokens.materials.ground} /></mesh>
      <group ref={presentationGroup} visible={styled} dispose={null}><AssetInstance entity={entity} onPick={() => entity.setSelected(true)} />
      {styled && (sample.type === 'steel' ? <><FixtureCarrier kind={asset.kind} /><SteelMaterial pose={pose} kind={asset.kind} progress={index / 64} /></> :
        <HotMaterial pose={pose} kind={asset.kind} feed={sample.value.frame.feed} heat={sample.value.frame.heat} formingRange={(() => {
          const part = asset.moving_parts.find(part => ['winding_mandrel', 'laying_rotation'].includes(part.function) && part.binding.type !== 'mechanical_follower');
          return part ? { function: part.function, ...part.range } : undefined;
        })()} />)}
      {styled && committedStyle && <CarbonObservationProbe entity={entity} sample={sample} time={time} angle={angle} log={log} onFailure={fail} presentation={presentation} displayGroup={presentationGroup} styleLease={committedStyle} onPresented={presented} />}
      </group>
    </Canvas></div>
    <p data-testid="step-counter">Step {index} · {time.mode}</p>
    <details><summary>현재 family 승인 샘플 계약</summary><pre>{JSON.stringify({ envelope: sample.value.envelope, manifestHash })}</pre></details>
    <details><summary>수신 자산과 재질 원값</summary><pre data-testid="carbon-delivery-evidence">{JSON.stringify({
      mode: source.identity.mode, canonicalManifest: source.identity.canonical, receivedManifest: source.identity.manifest,
      editableSource: asset.source.artifact, canonicalSource: pins.assets.find(row => row.id === id)?.source,
      loaded: log.latest?.lease.received ?? null, surfaces: log.latest?.surfaces ?? [],
    }, null, 2)}</pre></details>
  </>;
}
export function CarbonViewer({ families }: { families: readonly CarbonFamilyRegistry[] }) {
  const query = new URLSearchParams(location.search), [id, setId] = useState(query.get('asset') ?? pins.assets[0]?.id ?? '');
  const selected = pins.assets.find(pin => pin.id === id), source = families.find(row => row.family === selected?.family);
  let missing = '';
  try {
    if (!source) throw new Error(`carbon:family_binding: unknown catalog asset ${id}`);
    source.registry.asset(id);
    pinnedControlLaw(source,id);
  } catch (error) { missing = error instanceof Error ? error.message : String(error); }
  return <main><h1>탄소강 · 열연 · 후판 · 선재 family 검사</h1>
    <p data-testid="carbon-scope">실제 GLB·기능 재질·승인된 합성 family 평가기. Play가 현재 단조 시계로 해당 family의 선언된 단계 길이를 1×로 구동합니다. 0..64 승인 샘플이며 Block/Pause는 소재와 기계를 고정합니다. 현재 제품 qualification에 대한 설명용 후보이며 산업 승인·독립 시각 수락과 구분합니다.</p>
    <p data-testid="visible-attempt">{query.get('qa-attempt') ?? 'interactive-family-inspection'}</p>
    <label>설비 <select aria-label="실제 자산" value={id} onChange={e => setId(e.target.value)}>
      {!selected && <option value={id}>요청 자산 누락 · {id}</option>}
      {pins.assets.map(a => <option key={a.id} value={a.id}>{a.key} · {a.family}</option>)}
    </select></label>
    {missing || !source ? <><p role="alert">{missing}</p><span data-testid="carbon-target-triangles">0</span></> : <CarbonBoundary key={id}><AssetView source={source} id={id} /></CarbonBoundary>}
  </main>;
}
