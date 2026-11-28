import { createHash, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RouteInspection } from './RouteInspection';
import { parseRouteTopology, inspectionSearch } from './routeTopology';
import type { TransferArtifactText } from './chargeTransferSource';
import { readTransferArtifact, TransferSourceError } from './chargeTransferSource';

const loader = vi.hoisted(() => vi.fn<() => Promise<TransferArtifactText>>());
vi.mock('./chargeTransferArtifact', () => ({ loadTransferArtifact: loader }));
vi.mock('./RouteViewport', () => ({ RouteViewport: () => <div aria-label="단위 검증용 장면 자리" /> }));
const baselineText = readFileSync('shared/miniature-route-topology.json', 'utf8'), designText = readFileSync('shared/miniature-charge-bypass.json', 'utf8');
const baseline = parseRouteTopology(JSON.parse(baselineText));
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const artifact = { text: designText, sha256: sha(designText), baselineText, baselineSha256: sha(baselineText) };

beforeEach(() => {
  loader.mockReset(); loader.mockImplementation(() => readTransferArtifact(async () => designText, async () => baselineText));
  vi.stubGlobal('crypto', webcrypto);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

it('enters the source-linked preset from normal inspection and preserves gate state across camera views', async () => {
  const slab = baseline.routes.find(row => row.product_id === 'slab');
  const rawLeg = slab?.transitions.find(row => row.source_ids.includes('scope:raw-sea:process-feed') && row.material_form === 'ORE' && row.mode === 'conveyor');
  if (!slab || !rawLeg) throw new Error('actual raw-sea binding');
  window.history.replaceState(null, '', inspectionSearch({ routeId: slab.id, stageId: '', transitionId: rawLeg.id, branchId: rawLeg.branch_id, view: 'focus' }));
  render(<RouteInspection />);
  const preset = await screen.findByRole('button', { name: '원료 이송 설계 표본' });
  fireEvent.click(preset);
  await screen.findByLabelText('원료 표본 상태');
  expect(new URLSearchParams(window.location.search).get('leg')).toBe(rawLeg.id);
  expect(new URLSearchParams(window.location.search).get('branch')).toBe(rawLeg.branch_id);
  fireEvent.click(screen.getByRole('button', { name: '국소 열림 · 원본 1.5초' }));
  fireEvent.click(screen.getByRole('button', { name: '공장 맥락 보기' }));
  fireEvent.click(screen.getByRole('button', { name: '선택 지점 확대' }));
  expect(screen.getByLabelText('원료 표본 상태')).toHaveAttribute('data-transfer-gate', 'open');
  fireEvent.change(screen.getByLabelText('원료 이송 설계 기구'), { target: { value: 'corner0' } });
  expect(screen.getByLabelText('원료 표본 상태')).toHaveAttribute('data-transfer-plan-id', 'corner0');
  expect(screen.getByLabelText('원료 표본 상태')).toHaveAttribute('data-transfer-time-s', '0');
  fireEvent.click(screen.getByRole('button', { name: '기존 경로 검사로 돌아가기' }));
  expect(screen.queryByLabelText('원료 표본 상태')).toBeNull();
  expect(window.location.search).not.toContain('preset=');
});

it('opens bare preset on a real original occurrence and refuses explicit unrelated URLs', async () => {
  window.history.replaceState(null, '', '?inspect=routes&preset=charge-transfer');
  const view = render(<RouteInspection />);
  await screen.findByLabelText('원료 표본 상태');
  view.unmount(); loader.mockClear();
  window.history.replaceState(null, '', '?inspect=routes&preset=charge-transfer&route=ROUTE-sts-cr');
  render(<RouteInspection />);
  await screen.findByText(/선택 주소가 원료 이송 설계/);
  expect(loader).not.toHaveBeenCalled();
  expect(screen.queryByLabelText('원료 표본 상태')).toBeNull();
});

it.each(['missing', 'stale'] as const)('refuses %s source in the real preset while leaving baseline details usable', async kind => {
  loader.mockImplementation(async () => {
    if (kind === 'missing') throw new TransferSourceError('missing', 'actual source');
    return { ...artifact, sha256: '0'.repeat(64) };
  });
  window.history.replaceState(null, '', '?inspect=routes&preset=charge-transfer');
  render(<RouteInspection />);
  await waitFor(() => expect(screen.getAllByRole('alert').some(row => row.textContent?.includes(kind === 'missing' ? '자료가 아직 없습니다' : 'SHA-256 불일치'))).toBe(true));
  expect(screen.queryByLabelText('원료 표본 상태')).toBeNull();
  expect(screen.getByLabelText('기하 연결 집계')).toBeInTheDocument();
  expect(within(screen.getByLabelText('제품 경로 단계')).getAllByRole('button').length).toBeGreaterThan(1);
});
