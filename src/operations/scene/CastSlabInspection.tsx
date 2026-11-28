import { useEffect, useRef, useState } from 'react';
import { CastSlabViewport } from './CastSlabViewport';
import { CAST_CONTACT_TOLERANCE_M, disposeCastModel, loadCastInspection } from './castInspectionAsset';
import type { CastInspectionAsset } from './castInspectionAsset';

export function CastSlabInspection() {
  const [glb, setGlb] = useState<File | null>(null), [report, setReport] = useState<File | null>(null);
  const [asset, setAsset] = useState<CastInspectionAsset | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const generation = useRef(0);
  useEffect(() => {
    const ticket = ++generation.current;
    setAsset(null); setError(''); setBusy(!!glb && !!report);
    if (!glb || !report) return;
    void Promise.all([glb.arrayBuffer(), report.text()]).then(async ([bytes, text]) => {
      const loaded = await loadCastInspection(bytes, JSON.parse(text));
      if (generation.current === ticket) setAsset(loaded); else disposeCastModel(loaded.gltf.scene);
    }).catch((reason: unknown) => {
      if (generation.current === ticket) setError(reason instanceof Error ? reason.message : '파일을 읽을 수 없습니다.');
    }).finally(() => { if (generation.current === ticket) setBusy(false); });
    return () => { generation.current += 1; };
  }, [glb, report]);
  useEffect(() => () => { if (asset) disposeCastModel(asset.gltf.scene); }, [asset]);
  const select = (files: FileList | null) => {
    if (!files?.length) return;
    const models = Array.from(files).filter(file => /\.glb$/i.test(file.name));
    const reports = Array.from(files).filter(file => /\.json$/i.test(file.name));
    if (models.length > 1 || reports.length > 1 || models.length + reports.length !== files.length) { generation.current += 1; setAsset(null); setBusy(false); setError('GLB 1개와 JSON 1개만 선택하세요.'); return; }
    if (models[0]) setGlb(models[0]);
    if (reports[0]) setReport(reports[0]);
  };
  const result = asset?.report;
  return <main className="cast-inspection">
    <style>{styles}</style>
    <header><div><a href="/">SteelFlow 운영 화면</a><h1>CAST-SLAB 스테이션 검사</h1><p>로컬 R4 근거 관측 · 전체 홀·정격 검증 및 운영 승인 아님</p></div>
    <section aria-label="로컬 검사 파일">
      <label className="cast-file">R4 GLB와 검사 JSON 선택<input type="file" accept=".glb,.json" multiple onChange={event => { select(event.target.files); event.target.value = ''; }} /></label>
      <details><summary>로컬 검사 파일</summary>
      <p>같은 생성본의 두 파일을 함께 또는 차례로 선택하세요. 파일은 이 브라우저에서만 읽습니다.</p>
      <p>GLB: {glb?.name ?? '미선택'} · JSON: {report?.name ?? '미선택'}</p>
      </details>
    </section>
    </header>
    <p role="status">{busy ? 'SHA-256 대조 및 실제 메시 읽는 중' : error ? '검사 파일 확인 실패' : asset ? result?.status === 'blocked' ? '차단 · 원본 정지 자세 · 경로 재생 금지' : asset.clip ? '로컬 검증 보고 · 실제 접근·복귀 클립 준비' : '로컬 검증 보고 · 원본 정지 자세 · 재생 클립 없음' : 'GLB와 JSON을 선택하세요'}{result && <span> · 보고 이동 거리 {result.travelM.toFixed(3)} m</span>}</p>
    {error && <p role="alert">{error}</p>}
    {asset && result && <>
      <CastSlabViewport key={result.assetSha256 + JSON.stringify(result)} asset={asset} />
      <details className="cast-provenance"><summary>근거</summary>
      <dl>
        <dt>근거</dt><dd>SHA-256 일치 · 실제 메시 {asset.meshCount}개</dd>
        <dt>범위</dt><dd>{result.scope ?? '로컬 CAST-SLAB 스테이션'} · 전체 홀·정격 미검증</dd>
        <dt>좌표 적용</dt><dd>R4 Y-up · 월드 평행이동 [530, 0, 10] m 1회</dd>
        <dt>보고 상태</dt><dd>{result.status} · {asset.clip?.name ?? '클립 재생 안 함'}</dd>
        {result.obstruction && <><dt>간섭 쌍 · 원본 이름</dt><dd>{result.obstruction.moving} ↔ {result.obstruction.fixed}</dd><dt>접점 월드 [X, Y, Z]</dt><dd>{result.obstruction.pointWorldM.map(value => value.toFixed(6)).join(', ')} m</dd><dt>접점 검증</dt><dd>두 실제 메시의 월드 경계 안 · 허용오차 {CAST_CONTACT_TOLERANCE_M} m</dd></>}
        <dt>자산 SHA-256</dt><dd>{result.assetSha256}</dd>
      </dl>
      </details>
    </>}
  </main>;
}

const styles = `
.cast-inspection{padding:clamp(16px,2vw,24px);max-width:1800px;margin:auto;color:var(--ink);font:16px/1.5 system-ui}
.cast-inspection header{display:grid;grid-template-columns:minmax(0,1fr) minmax(320px,.8fr);gap:16px;align-items:center;margin-bottom:12px}
.cast-inspection section,.cast-inspection dl{margin-bottom:12px}
.cast-inspection h1{font-size:clamp(24px,2vw,28px);margin:8px 0}
.cast-inspection header p{font-size:14px}
.cast-inspection p{margin:8px 0;overflow-wrap:anywhere}
.cast-inspection a{color:var(--ink);text-decoration:underline;text-underline-offset:4px}
.cast-inspection [role=status]{padding:8px 12px;border-left:4px solid var(--accent);background:var(--paper);font-weight:600}
.cast-inspection [role=alert]{padding:12px;border:1px solid currentColor;color:var(--ink);background:var(--paper)}
.cast-file{display:grid;gap:8px;font-weight:600}.cast-file input{max-width:100%;min-height:44px;font:inherit}
.cast-inspection dl{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:8px 24px;margin-top:12px}
.cast-inspection dt{color:var(--muted)}.cast-inspection dd{margin:0;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.cast-stage{display:flex;flex-direction:column;height:calc(100dvh - 224px);min-height:420px;max-height:900px;scroll-margin:12px}
.cast-controls{display:flex;flex-shrink:0;flex-wrap:wrap;align-items:center;gap:8px 12px;margin:8px 0}
.cast-controls button{min-height:44px;border:1px solid var(--line);background:var(--paper);border-radius:5px;padding:8px 16px;font:inherit;color:var(--ink)}
.cast-controls button:hover:not(:disabled){border-color:var(--ink)}.cast-controls button:active:not(:disabled){background:var(--line)}
.cast-controls button:disabled{opacity:.5;cursor:not-allowed}.cast-controls label{display:flex;align-items:center;flex-wrap:wrap;gap:8px}
.cast-controls input{min-height:44px;max-width:100%;accent-color:var(--accent)}
.cast-inspection :focus-visible{outline:3px solid var(--accent);outline-offset:3px}
.cast-viewport{width:100%;flex:1;min-height:280px;overflow:hidden;border:1px solid var(--line);border-radius:5px;background:var(--paper)}
.cast-viewport canvas{display:block;touch-action:none}
.cast-pose-table{max-height:20rem;overflow:auto}.cast-pose-table td,.cast-pose-table th{font:14px/1.5 system-ui;white-space:normal;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.cast-inspection output{display:block;flex-shrink:0;margin-bottom:8px;font-variant-numeric:tabular-nums}
.cast-stage>p{flex-shrink:0;font-size:14px}.cast-inspection summary{min-height:32px;cursor:pointer;padding:4px 0}
@media(max-width:800px){.cast-inspection header{grid-template-columns:minmax(0,1fr)}.cast-stage{height:auto;max-height:none;min-height:0}.cast-viewport{flex:none;height:55dvh;min-height:320px}}
@media(max-width:600px){.cast-inspection dl{grid-template-columns:minmax(0,1fr);gap:4px}.cast-inspection dd{margin-bottom:12px}}
`;
