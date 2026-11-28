import type { OrthographicCamera } from 'three';
import type { CastStrandSlotAnchor } from './castStrandSlotSection';

export function createCastStrandSlotLabels(canvas: HTMLCanvasElement) {
  const root = document.createElement('div'), svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  root.dataset.testid = 'cast-strand-slot-labels'; root.dataset.displayOnly = 'true'; root.setAttribute('aria-label', '실제 단면 좌표의 선택 부품 설명');
  Object.assign(root.style, { position: 'absolute', inset: '0', pointerEvents: 'none', zIndex: '1' });
  Object.assign(svg.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', overflow: 'hidden' }); root.append(svg); root.hidden = true;
  const notice = document.createElement('div'); notice.dataset.testid = 'cast-strand-slot-display-error'; notice.hidden = true;
  Object.assign(notice.style, { position: 'absolute', bottom: '8px', left: '12px', padding: '3px 6px', color: '#8c2e12', background: 'var(--route-surface, #fffefa)', fontSize: '12px' }); root.append(notice);
  const labels = new Map<string, { readonly text: HTMLDivElement; readonly line: SVGLineElement }>();
  const hide = () => { root.hidden = true; };
  const apply = (anchors: readonly CastStrandSlotAnchor[], camera: OrthographicCamera, width: number, height: number, diagnostics: readonly string[] = []) => {
    if (!root.parentElement && canvas.parentElement) canvas.parentElement.append(root);
    root.hidden = false; svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    notice.hidden = diagnostics.length === 0; notice.textContent = diagnostics.length ? `단면 표시 확인 필요 · ${diagnostics.join(' · ')}` : '';
    for (const row of labels.values()) { row.text.hidden = true; row.line.style.display = 'none'; }
    return anchors.map(anchor => {
      let row = labels.get(anchor.id);
      if (!row) {
        const text = document.createElement('div'), line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        text.className = 'route-scene-label'; text.dataset.testid = `cast-strand-slot-label-${anchor.id}`;
        Object.assign(text.style, { padding: '2px 5px', background: 'var(--route-surface, #fffefa)', color: 'var(--route-ink, #25313d)', border: '1px solid #82939b', borderRadius: '3px', whiteSpace: 'nowrap', fontSize: '12px', lineHeight: '1.4' });
        line.setAttribute('stroke', '#637782'); line.setAttribute('stroke-width', '1'); line.setAttribute('stroke-dasharray', '3 2');
        root.append(text); svg.append(line); row = { text, line }; labels.set(anchor.id, row);
      }
      const point = anchor.point.clone().project(camera), px = (point.x + 1) * width / 2, py = (1 - point.y) * height / 2;
      const x = Math.max(12, Math.min(width - 12, px + anchor.dx)), y = Math.max(100, Math.min(height - 18, py + anchor.dy));
      row.text.textContent = anchor.text; row.text.hidden = false; row.text.dataset.anchorM = JSON.stringify(anchor.point.toArray());
      row.text.style.left = `${x}px`; row.text.style.top = `${y}px`; row.text.style.transform = `translate(${anchor.align === 'right' ? '-100%' : '0'}, -50%)`;
      row.line.style.display = ''; row.line.setAttribute('x1', String(px)); row.line.setAttribute('y1', String(py)); row.line.setAttribute('x2', String(x)); row.line.setAttribute('y2', String(y));
      return { id: anchor.id, text: anchor.text, anchor_m: anchor.point.toArray(), anchor_px: [px, py], label_px: [x, y], align: anchor.align, display_only: true };
    });
  };
  return { apply, hide, dispose: () => { root.remove(); labels.clear(); } };
}
