import type { RefObject } from 'react';
import { CameraToolbar } from '../scene/CameraToolbar';
import type { CameraAction } from '../scene/cameraControls';
import type { RouteTopology } from './routeTopology';
import { modeLabel } from './routeTopology';
import { modeColor, routePalette } from './routeScene';
import type { RouteSceneLabel } from './routeViewportLabels';

type Props = {
  readonly host: RefObject<HTMLDivElement | null>; readonly labels: readonly RouteSceneLabel[]; readonly error: string;
  readonly top: boolean; readonly assetCount: number; readonly primitiveCount: number; readonly data: RouteTopology;
  readonly onRetry: () => void; readonly onAction: (action: CameraAction) => void; readonly onTopToggle: () => void;
};
export function RouteViewportSurface({ host, labels, error, top, assetCount, primitiveCount, data, onRetry, onAction, onTopToggle }: Props) {
  return <section className="route-viewport-section" aria-label="공장 배치와 실제 경로">
    <div className="route-canvas" ref={host}>{labels.map(row => <span className={row.endpoint ? 'route-scene-label route-endpoint' : 'route-scene-label'} key={row.id} style={{ left: row.x, top: row.y }}>{row.endpoint && <i />}{row.text}</span>)}</div>
    {error && <div role="alert"><p>{error}</p><button onClick={onRetry}>3D 장면 다시 읽기</button></div>}
    <div className="route-viewport-controls"><CameraToolbar onAction={onAction} /><button aria-pressed={top} onClick={onTopToggle}>{top ? '입체 시점' : '수직 평면 시점'}</button></div>
    <div className="route-legend" aria-label="공장 배치 범례">{[...new Set(data.edges.map(row => row.mode))].map(mode => <span key={mode}><i style={{ backgroundColor: modeColor(mode) }} />{modeLabel(mode)} 위상 중심선</span>)}<span><i style={{ backgroundColor: routePalette.shedTeal }} />실제 설비 외곽</span><span><i style={{ backgroundColor: routePalette.selectionAmber }} />선택 경로 · 원료 덱 분리</span><span><i style={{ backgroundColor: routePalette.routeTeal }} />선택 검토 기하·실제 설계 덱</span></div>
    <p className="route-scene-help">드래그 회전 · 휠 확대 · 오른쪽 드래그 이동 · 선택 경로의 설비 클릭으로 단계 선택. 도로·철도는 원본 중심선이며, 파란 윤곽은 작업 홀 경계입니다.{assetCount > 0 && ` 원본 GLB ${assetCount}개 SHA-256 확인 · 롤러 받침은 별도 신규 설계입니다.`}</p>
    {primitiveCount > 0 && <p className="route-scene-help">신규 설계 형상 {primitiveCount}개: 롤러·받침·컨베이어·정차장 등 공유 자료에 있는 형상을 실제 미터 좌표로 표시합니다. 구동·순환·차량 적하·하중 승인은 대기 중입니다.</p>}
    {data.east_route !== undefined && <p className="route-scene-help">선박은 비공개 실제 원본의 측정 외곽입니다. 선택한 해상 간선 시작 자세만 표시하며, 실제 운항·하역 상태를 나타내지 않습니다.</p>}
  </section>;
}
