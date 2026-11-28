import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RouteInspection } from './RouteInspection';
import { TransferSourceError } from './chargeTransferSource';
import { inspectionSearch, parseRouteTopology } from './routeTopology';
import topology from '../../../shared/miniature-route-topology.json';
import { readOreLoaderArtifact } from './oreLoaderSource';

const loader = vi.hoisted(() => vi.fn());
vi.mock('./oreLoaderArtifact', () => ({ loadOreLoaderArtifact: loader }));
vi.mock('./RouteViewport', () => ({ RouteViewport: () => <div aria-label="단위 검증용 장면 자리" /> }));
const baseline = parseRouteTopology(topology);
beforeEach(() => { loader.mockReset(); loader.mockRejectedValue(new TransferSourceError('missing', '야적장 투입 원본')); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

it('runs the real prepared-source plan through normal controls, camera pause, original comparison and explicit restart', async () => {
  const source = readFileSync(process.env.T7_ORE_LOADER_SOURCE ?? 'shared/miniature-ore-loader.json', 'utf8');
  const original = readFileSync('shared/miniature-route-topology.json', 'utf8'), charge = readFileSync('shared/miniature-charge-bypass.json', 'utf8');
  vi.stubGlobal('crypto', webcrypto);
  loader.mockImplementation(() => readOreLoaderArtifact(async () => source, async () => original, async () => charge));
  let frameId = 0, now = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++frameId, callback); return frameId; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  const tick = () => act(() => { now += 100; const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(callback => callback(now)); });
  window.history.replaceState(null, '', '?inspect=routes&preset=ore-loader');
  render(<RouteInspection />);
  const output = await screen.findByLabelText('원료 표본 상태');
  expect(output).toHaveAttribute('data-transfer-position', '[80.5,3.99,-402]');
  fireEvent.change(screen.getByLabelText('표본 재생 시간 배율'), { target: { value: '20' } });
  fireEvent.click(screen.getByRole('button', { name: '표본 이동 시작' })); tick(); tick();
  fireEvent.click(screen.getByRole('button', { name: '표본 일시정지' }));
  const paused = output.getAttribute('data-transfer-time-s'); tick();
  fireEvent.click(screen.getByRole('button', { name: '20mm 표본 따라보기' }));
  expect(output).toHaveAttribute('data-transfer-time-s', paused);
  expect(output).toHaveAttribute('data-transfer-status', 'paused');
  fireEvent.click(screen.getByRole('button', { name: '표본 이동 계속' }));
  for (let i = 0; i < 72; i++) tick();
  expect(output).toHaveAttribute('data-transfer-status', 'finished');
  expect(output).toHaveAttribute('data-transfer-position', '[76.5,12.01,-520]');
  expect(screen.getByLabelText('첫 벨트 하류 이동 거리')).toHaveAttribute('data-ore-loader-belt-distance-m', '4');
  fireEvent.click(screen.getByRole('button', { name: '표본 처음 위치' }));
  expect(output).toHaveAttribute('data-transfer-time-s', '0');
  expect(output).toHaveAttribute('data-transfer-status', 'ready');
  fireEvent.click(screen.getByRole('button', { name: '원본 더미·첫 벨트' }));
  expect(screen.queryByLabelText('원료 표본 상태')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '신규 로더 설계' }));
  expect(screen.getByLabelText('원료 표본 상태')).toHaveAttribute('data-transfer-time-s', '0');
  expect(frames.size).toBe(0);
});

it('opens source-linked loading from existing ore detail and preserves its raw-sea occurrence on missing source', async () => {
  const route = baseline.routes.find(row => row.product_id === 'slab');
  const leg = route?.transitions.find(row => row.branch_id === 'slab:raw-sea' && row.material_form === 'ORE' && row.source_ids.includes('scope:raw-sea:process-feed'));
  if (!route || !leg) throw new Error('actual raw-sea source');
  window.history.replaceState(null, '', inspectionSearch({ routeId: route.id, stageId: '', transitionId: leg.id, branchId: leg.branch_id, view: 'focus' }));
  render(<RouteInspection />);
  fireEvent.click(await screen.findByRole('button', { name: '야적장 → 첫 벨트 투입 검사' }));
  await screen.findByText(/야적장 투입 원본/);
  const query = new URLSearchParams(window.location.search);
  expect(query.get('preset')).toBe('ore-loader');
  expect(query.get('leg')).toBe(leg.id);
  expect(query.get('branch')).toBe(leg.branch_id);
  expect(screen.queryByLabelText('원료 표본 상태')).toBeNull();
  expect(screen.queryByRole('heading', { name: '원료 이송 설계 표본' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '기존 경로 검사로 돌아가기' }));
  expect(screen.queryByRole('region', { name: '원료 야적장 투입 표본' })).toBeNull();
});

it('refuses stale source at the normal home-inspector entry without enabling playback', async () => {
  loader.mockRejectedValue(new TransferSourceError('stale', '야적장 투입 SHA-256'));
  window.history.replaceState(null, '', '?inspect=routes');
  render(<RouteInspection />);
  fireEvent.click(await screen.findByRole('button', { name: '원료 야적장 투입 표본' }));
  await screen.findByText(/야적장 투입 SHA-256/);
  expect(screen.getByRole('heading', { name: '원료 야적장 → 첫 벨트 투입 표본' })).toBeInTheDocument();
  expect(screen.queryByLabelText('원료 표본 상태')).toBeNull();
  expect(screen.getByLabelText('기하 연결 집계')).toBeInTheDocument();
});

it('does not load or substitute a stockpile preview for a malformed explicit route selection', async () => {
  window.history.replaceState(null, '', '?inspect=routes&preset=ore-loader&route=ROUTE-slab&leg=hr:process:transition:000');
  render(<RouteInspection />);
  await screen.findByText(/선택 주소가 원료 이송 설계/);
  expect(loader).not.toHaveBeenCalled();
  expect(screen.queryByRole('region', { name: '원료 야적장 투입 표본' })).toBeNull();
  expect(screen.queryByLabelText('원료 표본 상태')).toBeNull();
});
