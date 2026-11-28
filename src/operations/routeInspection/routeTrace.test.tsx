import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RouteTraceControls } from './RouteTraceControls';
import { prepareRouteTrace, RouteTraceError, sampleRouteTrace, traceCursorAt } from './routeTrace';
import type { RouteTrace, TraceCursor, TracePathInput } from './routeTrace';
import type { RouteEdge } from './routeTopology';
import { parseRouteTopology } from './routeTopology';
import topology from '../../../shared/miniature-route-topology.json';

const bent: TracePathInput = {id:'bent-leg',edges:[{id:'bend',from_node_id:'a',to_node_id:'b',mode:'road',points_m:[[0,2,0],[0,2,4],[3,2,4]],length_m:7}]};

function ready(path: TracePathInput = bent): RouteTrace {
  const result = prepareRouteTrace(path);
  if (result.status !== 'ready') throw new Error(result.detail);
  return result.trace;
}

class MotionPreference extends EventTarget implements MediaQueryList {
  matches = false;
  readonly media = '(prefers-reduced-motion: reduce)';
  onchange: MediaQueryList['onchange'] = null;
  addListener(): void { throw new Error('Deprecated media subscription'); }
  removeListener(): void { throw new Error('Deprecated media subscription'); }
}

let now = 0, nextFrame = 0;
const frames = new Map<number,FrameRequestCallback>();
let motion = new MotionPreference();
beforeEach(() => {
  now = 0; nextFrame = 0; frames.clear(); motion = new MotionPreference();
  vi.spyOn(performance,'now').mockImplementation(() => now);
  vi.stubGlobal('requestAnimationFrame',(callback: FrameRequestCallback) => { const id = ++nextFrame; frames.set(id,callback); return id; });
  vi.stubGlobal('cancelAnimationFrame',(id: number) => frames.delete(id));
  vi.stubGlobal('matchMedia',() => motion);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function frame(milliseconds: number): void {
  now += milliseconds;
  const pending = [...frames.values()]; frames.clear();
  act(() => { for (const callback of pending) callback(now); });
}

function recorder() {
  const values: (TraceCursor | null)[] = [];
  return {values,onCursor:(cursor: TraceCursor | null) => { values.push(cursor); }};
}

describe('actual path geometry cursor', () => {
  it('measures distance along the bend rather than interpolating endpoint chords', () => {
    const prepared = prepareRouteTrace(bent);
    expect(prepared.status).toBe('ready');
    if (prepared.status !== 'ready') throw new Error('Actual continuous bent leg should be available');
    expect(prepared.trace.length_m).toBe(7);
    expect(sampleRouteTrace(prepared.trace, 5).position_m).toEqual([1,2,4]);
    expect(sampleRouteTrace(prepared.trace, 99).position_m).toEqual([3,2,4]);
  });

  it('uses true three-dimensional segment length and removes only repeated points', () => {
    const trace = ready({id:'vertical',edges:[{id:'up',from_node_id:'a',to_node_id:'b',mode:'roller',length_m:5,
      points_m:[[1,2,3],[1,2,3],[1,5,7],[1,5,7]]}]});
    expect(trace.length_m).toBe(5);
    expect(trace.segments).toHaveLength(1);
    expect(sampleRouteTrace(trace,2.5).position_m).toEqual([1,3.5,5]);
    expect(sampleRouteTrace(trace,-1).position_m).toEqual([1,2,3]);
  });

  it('retains directed handoff coordinates between two actual edges', () => {
    const trace = ready({id:'two',edges:[...bent.edges,{id:'last',from_node_id:'b',to_node_id:'c',mode:'road',points_m:[[3,2,4],[6,2,4]],length_m:3}]});
    expect(sampleRouteTrace(trace,7).position_m).toEqual([3,2,4]);
    expect(sampleRouteTrace(trace,8)).toEqual({position_m:[4,2,4],distance_m:8,edgeId:'last'});
    expect(traceCursorAt(trace,'selection',99,2,'running')).toMatchObject({status:'finished',position_m:[6,2,4],distance_m:10,duration_s:5});
  });

  const second: RouteEdge = {id:'next',from_node_id:'b',to_node_id:'c',mode:'road',points_m:[[3,2,4],[6,2,4]],length_m:3};
  it.each([
    {code:'node_discontinuity',edge:{...second,from_node_id:'unconnected'}},
    {code:'coordinate_discontinuity',edge:{...second,points_m:[[3.0000000001,2,4],[6,2,4]]}},
    {code:'mode_handoff',edge:{...second,mode:'rail'}},
    {code:'zero_length_edge',edge:{...second,length_m:0,points_m:[[3,2,4],[3,2,4],[3,2,4]]}},
    {code:'length_mismatch',edge:{...second,length_m:3000}},
    {code:'invalid_point',edge:{...second,points_m:[[3,2,4],[NaN,2,4]]}},
    {code:'invalid_point',edge:{...second,points_m:[[3,2,4],[6,2]]}},
    {code:'invalid_point',edge:{...second,points_m:[]}},
  ])('refuses $code without exposing a partial cursor', ({code,edge}) => {
    expect(prepareRouteTrace({id:'broken',edges:[...bent.edges,edge]})).toMatchObject({status:'refused',code});
  });

  it('does not skip a zero-length node handoff between otherwise moving edges', () => {
    expect(prepareRouteTrace({id:'hidden-handoff',edges:[...bent.edges,
      {...second,id:'zero',length_m:0,points_m:[[3,2,4],[3,2,4]]},
      {...second,id:'moving-again',from_node_id:'c',to_node_id:'d'}]})).toMatchObject({status:'refused',code:'zero_length_edge'});
    expect(prepareRouteTrace({id:'none',edges:[]})).toMatchObject({status:'refused',code:'empty_path'});
  });

  it.each([0,-1,NaN,Infinity])('refuses invalid preview speed %s', speed => {
    expect(() => traceCursorAt(ready(),'key',0,speed,'running')).toThrow(RouteTraceError);
  });

  it('refuses non-finite distance and arithmetic overflow from source coordinates', () => {
    expect(() => sampleRouteTrace(ready(),NaN)).toThrow(RouteTraceError);
    expect(prepareRouteTrace({id:'overflow',edges:[{...second,points_m:[[-Number.MAX_VALUE,0,0],[Number.MAX_VALUE,0,0]]}]})).toMatchObject({status:'refused',code:'invalid_point'});
  });

  it('refuses a previously named node returning at a different physical coordinate', () => {
    expect(prepareRouteTrace({id:'false-loop',edges:[
      {id:'out',from_node_id:'a',to_node_id:'b',mode:'road',length_m:4,points_m:[[0,2,0],[0,2,4]]},
      {id:'back',from_node_id:'b',to_node_id:'a',mode:'road',length_m:3,points_m:[[0,2,4],[3,2,4]]},
    ]})).toMatchObject({status:'refused',code:'coordinate_discontinuity'});
  });

  it('refuses a positive source segment lost through floating-point distance accumulation', () => {
    expect(prepareRouteTrace({id:'lost-step',edges:[
      {id:'large',from_node_id:'a',to_node_id:'b',mode:'road',length_m:1e16,points_m:[[1e16,0,0],[0,0,0]]},
      {id:'small',from_node_id:'b',to_node_id:'c',mode:'road',length_m:1,points_m:[[0,0,0],[0,0,1]]},
    ]})).toMatchObject({status:'refused',code:'invalid_point'});
  });

  it('samples the delivered actual CAST work to CUT work source edges in world metres', () => {
    const actual = parseRouteTopology(topology);
    const transition = actual.routes.find(row => row.product_id === 'hr')?.transitions.find(row => row.source_ids.includes('connection:hr:006'));
    if (!transition || transition.status !== 'connected') throw new Error('Missing actual connected CAST→CUT source transition');
    const sourceEdges = new Map(actual.edges.map(edge => [edge.id,edge]));
    const edges = transition.edge_ids.map(id => {
      const edge = sourceEdges.get(id);
      if (!edge) throw new Error(`Missing source edge ${id}`);
      return edge;
    });
    const trace = ready({id:transition.id,edges});
    expect(edges).toHaveLength(3);
    expect(trace.first[0]).toBeCloseTo(544.4,6);
    expect(trace.last[0]).toBeCloseTo(607.2,6);
    expect(sampleRouteTrace(trace,10).position_m[0]).toBeCloseTo(554.4,6);
    expect(sampleRouteTrace(trace,trace.length_m).position_m).toEqual(edges.at(-1)?.points_m.at(-1));
  });
});

describe('selected real path review controls', () => {
  it('starts pauses resumes at the same distance and stops at the last true point', () => {
    const report = recorder();
    render(<RouteTraceControls selectionKey="route|leg" paths={[bent]} onCursor={report.onCursor} initialSpeedMPerS={2} />);
    expect(report.values.at(-1)).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'경로 따라가기 시작'}));
    frame(2500);
    expect(report.values.at(-1)).toMatchObject({distance_m:5,position_m:[1,2,4],status:'running',duration_s:3.5});
    fireEvent.click(screen.getByRole('button',{name:'경로 따라가기 일시정지'}));
    frame(10000);
    expect(report.values.at(-1)).toMatchObject({distance_m:5,status:'paused'});
    expect(frames.size).toBe(0);
    fireEvent.click(screen.getByRole('button',{name:'경로 따라가기 계속'}));
    frame(1000);
    expect(report.values.at(-1)).toMatchObject({distance_m:7,position_m:[3,2,4],status:'finished'});
    expect(screen.getByLabelText('경로 커서 위치')).toHaveAttribute('data-trace-status','finished');
    expect(frames.size).toBe(0);
    fireEvent.click(screen.getByRole('button',{name:'경로 따라가기 초기화'}));
    expect(report.values.at(-1)).toBeNull();
    expect(screen.getByLabelText('경로 커서 위치')).toHaveAttribute('data-trace-distance-m','0');
  });

  it('cancels on selection change and unmount while ignoring stale frame callbacks', () => {
    const report = recorder();
    const view = render(<RouteTraceControls selectionKey="first" paths={[bent]} onCursor={report.onCursor} />);
    fireEvent.click(screen.getByRole('button',{name:'경로 따라가기 시작'}));
    const stale = [...frames.values()]; frame(200);
    view.rerender(<RouteTraceControls selectionKey="second" paths={[bent]} onCursor={report.onCursor} />);
    act(() => { for (const callback of stale) callback(20000); });
    expect(report.values.at(-1)).toBeNull();
    expect(screen.getByLabelText('경로 커서 위치')).toHaveAttribute('data-trace-status','ready');
    fireEvent.click(screen.getByRole('button',{name:'경로 따라가기 시작'}));
    view.unmount();
    expect(report.values.at(-1)).toBeNull();
    expect(frames.size).toBe(0);
  });

  it('does not reset a moving cursor when the parent recreates the same source path objects', () => {
    const report = recorder();
    const view = render(<RouteTraceControls selectionKey="same" paths={[bent]} onCursor={report.onCursor} initialSpeedMPerS={1} />);
    fireEvent.click(screen.getByRole('button',{name:'경로 따라가기 시작'})); frame(1000);
    view.rerender(<RouteTraceControls selectionKey="same" paths={[structuredClone(bent)]} onCursor={report.onCursor} initialSpeedMPerS={1} />);
    frame(1000);
    expect(report.values.at(-1)).toMatchObject({distance_m:2,status:'running'});
  });

  it('selects each partial path separately and never jumps to another path at the end', () => {
    const report = recorder();
    const other: TracePathInput = {id:'separate',edges:[{id:'other',from_node_id:'x',to_node_id:'y',mode:'road',points_m:[[100,2,0],[104,2,0]],length_m:4}]};
    render(<RouteTraceControls selectionKey="multiple" paths={[bent,other]} onCursor={report.onCursor} />);
    fireEvent.click(screen.getByRole('button',{name:'경로 따라가기 시작'})); frame(5000);
    expect(report.values.at(-1)).toMatchObject({pathId:'bent-leg',position_m:[3,2,4],status:'finished'});
    fireEvent.change(screen.getByLabelText('따라갈 실제 부분 경로'),{target:{value:'separate'}});
    expect(report.values.at(-1)).toBeNull();
    expect(screen.getByLabelText('경로 커서 위치')).toHaveAttribute('data-trace-status','ready');
    fireEvent.click(screen.getByRole('button',{name:'경로 따라가기 시작'})); frame(200);
    expect(report.values.at(-1)).toMatchObject({pathId:'separate',position_m:[101,2,0]});
  });

  it('requires explicit reduced-motion opt-in and pauses when motion is disallowed', () => {
    motion.matches = true;
    const report = recorder();
    render(<RouteTraceControls selectionKey="reduce" paths={[bent]} onCursor={report.onCursor} />);
    expect(screen.getByRole('button',{name:'경로 따라가기 시작'})).toBeDisabled();
    fireEvent.click(screen.getByLabelText('동작 줄이기 환경에서 커서 이동 허용'));
    fireEvent.click(screen.getByRole('button',{name:'경로 따라가기 시작'})); frame(200);
    fireEvent.click(screen.getByLabelText('동작 줄이기 환경에서 커서 이동 허용')); frame(1000);
    expect(report.values.at(-1)).toMatchObject({distance_m:1,status:'paused'});
    expect(frames.size).toBe(0);
  });

  it('refuses invalid geometry and invalid speed without emitting a moving marker', () => {
    const report = recorder();
    const view = render(<RouteTraceControls selectionKey="invalid" paths={[{id:'bad',edges:[]}]} onCursor={report.onCursor} />);
    expect(screen.getByRole('alert')).toHaveTextContent('거부');
    expect(report.values.at(-1)).toBeNull();
    view.rerender(<RouteTraceControls selectionKey="valid" paths={[bent]} onCursor={report.onCursor} />);
    fireEvent.change(screen.getByLabelText('기하 검토 미리보기 속도 (m/s)'),{target:{value:'0'}});
    expect(screen.getByRole('button',{name:'경로 따라가기 시작'})).toBeDisabled();
    expect(frames.size).toBe(0);
  });

  it('pauses at the same position on preview speed change and reports the new duration', () => {
    const report = recorder();
    render(<RouteTraceControls selectionKey="speed" paths={[bent]} onCursor={report.onCursor} initialSpeedMPerS={1} />);
    fireEvent.click(screen.getByRole('button',{name:'경로 따라가기 시작'})); frame(1000);
    fireEvent.change(screen.getByLabelText('기하 검토 미리보기 속도 (m/s)'),{target:{value:'2'}});
    expect(report.values.at(-1)).toMatchObject({distance_m:1,status:'paused',previewSpeed_m_per_s:2,duration_s:3.5});
    fireEvent.click(screen.getByRole('button',{name:'경로 따라가기 계속'})); frame(1000);
    expect(report.values.at(-1)).toMatchObject({distance_m:3,status:'running',previewSpeed_m_per_s:2});
  });

  it('cancels when source geometry changes even if selected IDs are unchanged', () => {
    const report = recorder();
    const view = render(<RouteTraceControls selectionKey="same-id" paths={[bent]} onCursor={report.onCursor} />);
    fireEvent.click(screen.getByRole('button',{name:'경로 따라가기 시작'})); frame(100);
    const altered: TracePathInput = {id:bent.id,edges:[{id:'bend',from_node_id:'a',to_node_id:'b',mode:'road',length_m:2,points_m:[[10,2,0],[12,2,0]]}]};
    view.rerender(<RouteTraceControls selectionKey="same-id" paths={[altered]} onCursor={report.onCursor} />);
    expect(report.values.at(-1)).toBeNull(); expect(frames.size).toBe(0);
    expect(screen.getByLabelText('경로 커서 위치')).toHaveAttribute('data-trace-x','10');
  });

  it('pauses when the user enables reduced motion after playback has started', () => {
    const report = recorder();
    render(<RouteTraceControls selectionKey="motion-change" paths={[bent]} onCursor={report.onCursor} />);
    fireEvent.click(screen.getByRole('button',{name:'경로 따라가기 시작'})); frame(100);
    act(() => { motion.matches = true; motion.dispatchEvent(new Event('change')); });
    expect(report.values.at(-1)).toMatchObject({distance_m:.5,status:'paused'});
    expect(screen.getByRole('button',{name:'경로 따라가기 계속'})).toBeDisabled();
    expect(frames.size).toBe(0);
  });

  it('pauses when the document hides and never catches up by jumping on return', () => {
    const report = recorder();
    render(<RouteTraceControls selectionKey="visibility" paths={[bent]} onCursor={report.onCursor} />);
    fireEvent.click(screen.getByRole('button',{name:'경로 따라가기 시작'})); frame(100);
    vi.spyOn(document,'hidden','get').mockReturnValue(true);
    act(() => document.dispatchEvent(new Event('visibilitychange'))); frame(100000);
    expect(report.values.at(-1)).toMatchObject({distance_m:.5,status:'paused'});
    expect(frames.size).toBe(0);
  });
});
