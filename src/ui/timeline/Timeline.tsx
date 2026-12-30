/** The clip area: a scrolling canvas, the playhead over it, and the pointer. */
import { useEffect, useMemo, useRef } from 'react';
import type { MouseEvent, PointerEvent, ReactNode } from 'react';
import type { Id, Project, Region } from '../../model/types.ts';
import { regionEnd } from '../../model/ops.ts';
import { useStudio } from '../../model/store.ts';
import { createClip, selectedRegions, song } from '../actions.ts';
import { IconButton, type MenuItem, openMenu } from '../controls.tsx';
import { originalId, takesOf } from '../edits.ts';
import { formatBars } from '../format.ts';
import { divisionSeconds, SNAP_DIVISIONS } from '../grid.ts';
import { showKeys } from '../keys.ts';
import { type LaneInfo, shownLane } from '../lanes.ts';
import { gridSeconds, onFrame, showDock, transport, useTransportState, useView } from '../session.ts';
import { liveTakes } from '../recording.ts';
import { type Box, addLanePoint, clipGesture, type Gesture, type Keys, laneGesture, marqueeGesture, nearLine, type Point, pointAt, tap } from './gestures.ts';
import { type ClipHit, contentEnd, hitClip, layoutRows, type Row, rowAt, rowsHeight, type TrackRow } from './layout.ts';
import { clipMenu, emptyMenu, laneMenu, takeMenu } from './menus.ts';
import { type PadDrop, padDrop } from './pad-drop.ts';
import { paintTimeline } from './paint.ts';
import { peaksOf } from './peak-store.ts';
import { choosePoints, deletePoints, usePoints } from './points.ts';
import { useRedraw } from './redraw.ts';
import { Ruler } from './Ruler.tsx';
import { laneCounts, openComp, toggleTakes, useTakes } from '../takes-view.ts';
import { TakeLanes } from './TakeLanes.tsx';
import { usePinch } from './pinch.ts';
import { type ViewState, zoomTo } from '../view.ts';
import './timeline.css';

/** Lanes that open or close above the chosen track don't push it away. */
export function stayWithTrack(v: ViewState, old: ViewState): void {
  if (v.automation === old.automation) return;
  const { trackId } = useStudio.getState().selection;
  const row = (automation: boolean) => viewRows(song(), { ...v, automation }).find((r) => r.type === 'track' && r.track.id === trackId);
  const [was, is] = [row(old.automation), row(v.automation)];
  if (was && is && was.y < v.scrollY + v.height && was.y + was.height > v.scrollY) useView.setState({ scrollY: Math.max(0, Math.min(is.y, v.scrollY + is.y - was.y)) });
}

export const viewRows = (p: Project, v: Pick<ViewState, 'rowScale' | 'automation' | 'size'> & { folded?: ViewState['folded'] }): Row[] => (
  layoutRows(p, v.rowScale, v.automation, v.size === 'phone', laneCounts(p), v.folded)
);

/** Of a clip that is longer than the view, its beginning is enough. In pixels. */
const BEGINNING = 80;
/** Scroll just far enough to see all of a track, and where a clip on it begins. */
export function showClip(trackId: Id, { start, duration }: Region): void {
  const v = useView.getState(), row = viewRows(song(), v).find((r) => r.type === 'track' && r.track.id === trackId);
  if (!row) return;
  const x = start * v.pps, seen = Math.min(duration * v.pps, BEGINNING);
  useView.setState({ scrollX: Math.min(x, Math.max(v.scrollX, x + seen - v.width)), scrollY: Math.min(row.y, Math.max(v.scrollY, row.y + row.height - v.height)) });
}

/** The rows of the open song, shared by the timeline and the track heads. */
export function useRows(): Row[] {
  const project = useStudio((s) => s.project);
  const rowScale = useView((s) => s.rowScale);
  const automation = useView((s) => s.automation);
  const size = useView((s) => s.size);
  const folded = useView((s) => s.folded);
  const open = useTakes((s) => s.open);
  return useMemo(() => viewRows(project, { rowScale, automation, size, folded }), [project, rowScale, automation, size, folded, open]);
}

/** Room to work after the last clip. */
const widthOf = (p: Project, end: number, pps: number, visible: number, scrollX: number): number => (
  Math.max(visible + scrollX, (Math.max(end, p.loop.end) + divisionSeconds(p, 'bar', pps) * 8) * pps + visible / 2)
);

const CURSORS = { body: 'default', left: 'ew-resize', right: 'ew-resize', fadeIn: 'ew-resize', fadeOut: 'ew-resize', loop: 'cell', takes: 'pointer' } as const;

/** A finger that moves less than this has tapped. */
const TAP = 10;
const apart = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

/** Takes of each clip, worked out once per version of the song. */
let known: { project: Project | null; labels: Map<Id, string> } = { project: null, labels: new Map() };
function takeLabels(p: Project): Map<Id, string> {
  if (known.project === p) return known.labels;
  const labels = new Map<Id, string>();
  if (Object.keys(p.assets).some((id) => id.startsWith('take-'))) {
    for (const t of p.tracks) {
      for (const r of t.regions) {
        const takes = takesOf(p, r);
        if (takes.length) labels.set(r.id, `${takes.find((x) => r.type === 'audio' && x.assetId === originalId(p, r.assetId))?.number}/${takes.length}`);
      }
    }
  }
  known = { project: p, labels };
  return labels;
}

/** `children` lie over the clips and scroll with the finger that starts on them. */
export function Timeline({ children }: { children?: ReactNode }) {
  const rows = useRows();
  const scroller = useRef<HTMLDivElement>(null);
  const sizer = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const box = useRef<Box>(null);
  const gesture = useRef<{
    run: Gesture; at: { x: number; y: number }; keys: Keys; still: { x: number; y: number } | null;
    /** For an audio clip while a sampler is open, and whether the pointer is over that now. */
    pads: PadDrop | null; away: boolean;
  } | null>(null);
  /** Where a finger came down that may turn out to tap. The browser cancels it when it scrolls instead. */
  const finger = useRef<{ x: number; y: number } | null>(null);
  /** Leave everything as it was before the drag. */
  const abandon = useRef(() => {});
  const lane = (row: TrackRow): LaneInfo | null => (
    useView.getState().automation ? shownLane(song(), row.track, useView.getState().automationLane) : null
  );

  const draw = useRedraw(canvas, (ctx, width, height) => {
    const v = useView.getState();
    const { project, selection } = useStudio.getState();
    const { chosen } = usePoints.getState();
    if (v.size === 'phone' && (!width || !height)) return;
    const labels = takeLabels(project);
    paintTimeline({
      ctx, width, height, scrollX: v.scrollX, scrollY: v.scrollY, pps: v.pps, project, selected: selection.regionIds, trackId: selection.trackId,
      rows: viewRows(project, v), touch: v.size === 'phone', snapSeconds: gridSeconds(project), peaks: peaksOf, lane,
      takeLabel: (r: Region) => labels.get(r.id) ?? null,
      pointSelected: (trackId, key, time) => chosen?.trackId === trackId && chosen.key === key && chosen.times.has(time),
      box: box.current, live: liveTakes(), comp: (trackId) => openComp(project, trackId),
    });
  });
  useEffect(() => useTakes.subscribe(draw), [draw]);
  const showBox = (next: Box) => { box.current = next; draw(); };

  // The view store holds the scroll position; the browser's scrollbars and the store follow each other.
  useEffect(() => {
    const el = scroller.current!;
    // Scrolling and pinching don't change where the last of thousands of clips ends.
    let measured = song();
    let end = contentEnd(measured);
    const apply = () => {
      const v = useView.getState();
      const p = song();
      if (measured !== p) { measured = p; end = contentEnd(p); }
      sizer.current!.style.width = `${widthOf(p, end, v.pps, el.clientWidth, v.scrollX)}px`;
      sizer.current!.style.height = `${Math.max(rowsHeight(viewRows(p, v)) + 120, el.clientHeight)}px`;
      if (Math.abs(el.scrollLeft - v.scrollX) >= 1) el.scrollLeft = v.scrollX;
      if (Math.abs(el.scrollTop - v.scrollY) >= 1) el.scrollTop = v.scrollY;
    };
    const resize = new ResizeObserver(() => { 
      canvas.current!.style.width = `${el.clientWidth}px`;
      canvas.current!.style.height = `${el.clientHeight}px`;
      useView.setState({ width: el.clientWidth, height: el.clientHeight });
      apply();
    });
    resize.observe(el);
    const off = [useView.subscribe(apply), useStudio.subscribe(apply), useView.subscribe(stayWithTrack)];
    apply();
    return () => { resize.disconnect(); for (const stop of off) stop(); };
  }, []);
  usePinch(scroller, (at) => {
    const { point, row } = locate(at);
    const over = laneRow(row, point.y);
    if (over) {
      const info = lane(over);
      return !!info && !!pointAt(over, info, point, true);
    }
    const hit = find(point, true);
    return !!hit && isChosen(hit);
  });

  useEffect(() => {
    let shown = NaN;
    let wasVisible = true;
    let wasPlaying = false;
    return onFrame(() => {
      const v = useView.getState();
      const { playing, recording } = useTransportState.getState();
      const x = transport.position() * v.pps - v.scrollX;
      if (x !== shown) {
        shown = x;
        playhead.current!.style.transform = `translateX(${Math.round(x)}px)`;
        playhead.current!.style.visibility = x < -1 || x > v.width ? 'hidden' : 'visible';
      }
      const visible = x >= 0 && x <= v.width - 20;
      // Only when it walks out of sight, so scrolling away by hand while listening is left alone.
      // Starting from a place out of sight goes there too.
      if (playing && v.follow && !visible && (wasVisible || !wasPlaying) && !gesture.current) {
        useView.setState({ scrollX: Math.max(0, x + v.scrollX - v.width * 0.1) });
      }
      wasVisible = visible;
      wasPlaying = playing;
      if (recording) draw();

      const g = gesture.current;
      if (g && !g.still && !g.away) {
        const past = (at: number, size: number) => (at < 16 ? at - 16 : at > size - 16 ? at - size + 16 : 0) * 0.35;
        const [dx, dy] = [past(g.at.x, v.width), past(g.at.y, v.height)];
        const next = { scrollX: Math.max(0, v.scrollX + dx), scrollY: Math.max(0, Math.min(v.scrollY + dy, scroller.current!.scrollHeight - v.height)) };
        if (next.scrollX !== v.scrollX || next.scrollY !== v.scrollY) {
          useView.setState(next);
          g.run.move({ x: g.at.x + next.scrollX, y: g.at.y + next.scrollY }, g.keys);
        }
      }
    });
  }, [draw]);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (gesture.current) {
        e.preventDefault();
        e.stopPropagation();
        abandon.current();
      } else if (useView.getState().choosing) {
        e.preventDefault();
        e.stopPropagation();
        useView.setState({ choosing: false });
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const locate = (e: { clientX: number; clientY: number }) => {
    const b = canvas.current!.getBoundingClientRect();
    const v = useView.getState();
    const at = { x: e.clientX - b.left, y: e.clientY - b.top };
    const point: Point = { x: at.x + v.scrollX, y: at.y + v.scrollY };
    return { at, point, time: Math.max(0, point.x / v.pps), row: rowAt(rows, point.y) };
  };
  const isChosen = (hit: ClipHit) => useStudio.getState().selection.regionIds.has(hit.region.id);
  const find = (point: Point, touch: boolean): ClipHit | null => (
    hitClip(rows, point.x, point.y, useView.getState().pps, { selected: useStudio.getState().selection.regionIds, takes: new Set(takeLabels(song()).keys()), touch })
  );
  /** The row whose automation lane is at `y`, if one is. */
  const laneRow = (row: Row | undefined, y: number): TrackRow | null => (
    row?.type === 'track' && y - row.y >= row.clipHeight && y - row.y < row.takesTop ? row : null
  );

  const onPointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    const { at, point, row } = locate(e);
    const touch = e.pointerType === 'touch';
    if (touch && !e.isPrimary) {
      // A second finger: they zoom, and what the first one began didn't happen.
      drop();
      return;
    }
    const hit = find(point, touch);
    if (hit?.part === 'takes') {
      useStudio.getState().selectRegions([hit.region.id], hit.row.track.id);
      if (!toggleTakes(hit.row.track.id, hit.region.id)) openMenu({ x: e.clientX, y: e.clientY }, takeMenu(hit.region), 'Takes');
      return;
    }
    // A finger scrolls; it moves only a clip that was tapped before, or an automation point directly under it.
    const over = laneRow(row, point.y);
    const overInfo = over ? lane(over) : null;
    const touchPoint = touch && over && overInfo ? pointAt(over, overInfo, point, true) : undefined;
    if (touch) finger.current = at;
    if (touch && !touchPoint && !(hit && isChosen(hit))) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const pads = !over && hit?.part === 'body' && hit.region.type === 'audio' ? padDrop(hit.region) : null;
    const run = over ? laneGesture(over, overInfo!, point, e, showBox, touch)
      : hit ? clipGesture(hit, point, e, rows) : marqueeGesture(point, e, rows, showBox);
    gesture.current = { run, at, keys: e, still: touch ? at : null, pads, away: false };
  };
  const onPointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    const { at, point, row } = locate(e);
    const g = gesture.current;
    if (g) {
      if (g.still && apart(g.still, at) < TAP) return;
      g.still = null;
      g.at = at;
      g.keys = { ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey, altKey: e.altKey };
      const away = g.pads?.over(e.clientX, e.clientY) ?? false;
      // In the song the clip goes back to where it was.
      if (away && !g.away) g.run.cancel();
      g.away = away;
      if (!away) g.run.move(point, e);
      return;
    }
    const hit = find(point, false);
    const over = laneRow(row, point.y);
    e.currentTarget.style.cursor = over ? (pointAt(over, lane(over)!, point) ? 'grab' : 'crosshair') : hit ? CURSORS[hit.part] : 'default';
    e.currentTarget.title = !over && hit?.part === 'loop' ? 'Drag to repeat' : '';
  };
  const finish = (letGo: boolean) => {
    const g = gesture.current;
    gesture.current = null;
    finger.current = null;
    if (!g?.away) g?.run.end();
    g?.pads?.end(letGo);
  };
  const drop = () => {
    const g = gesture.current;
    gesture.current = null;
    finger.current = null;
    if (!g?.away) g?.run.cancel();
    g?.pads?.end(false);
  };
  abandon.current = drop;
  const onPointerUp = (e: PointerEvent) => {
    const { at, point, row } = locate(e);
    const tapped = finger.current && apart(finger.current, at) < TAP && gesture.current?.still !== null;
    finish(true);
    if (!tapped) return;
    const over = laneRow(row, point.y);
    const info = over ? lane(over) : null;
    if (over && info) {
      const pt = pointAt(over, info, point, true);
      if (pt) {
        openMenu({ x: e.clientX, y: e.clientY }, [
          { heading: info.format(pt.value) },
          { label: 'Delete point', icon: 'trash', run: () => { choosePoints({ trackId: over.track.id, key: info.key, times: new Set([pt.time]) }); deletePoints(); } },
        ], info.label);
      } else if (nearLine(over, info, point, true)) {
        addLanePoint(over, info, point);
      }
      return;
    }
    tap(point, find(point, true), row);
  };

  const onDoubleClick = (e: MouseEvent) => {
    const { point, time, row } = locate(e);
    if (laneRow(row, point.y)) return;
    if (find(point, false)) showDock('clip');
    else if (row?.type === 'track' && row.track.kind !== 'audio') createClip(row.track.id, time);
  };
  const onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    // A long press, which must not also count as a tap or go on as a drag.
    drop();
    const { point, time, row } = locate(e);
    const at = { x: e.clientX, y: e.clientY };
    const over = laneRow(row, point.y);
    if (over) {
      const info = lane(over)!;
      openMenu(at, laneMenu(over.track.id, info, pointAt(over, info, point)?.time ?? null), info.label);
      return;
    }
    const hit = find(point, false);
    const studio = useStudio.getState();
    if (hit) {
      if (!studio.selection.regionIds.has(hit.region.id)) studio.selectRegions([hit.region.id], hit.row.track.id);
      openMenu(at, clipMenu(hit.region, time), hit.region.name);
    } else {
      if (row?.type === 'track') studio.selectTrack(row.track.id);
      openMenu(at, emptyMenu(row?.type === 'track' ? row : null, time), 'Timeline');
    }
  };

  return (
    <div className="tl">
      <Ruler />
      <ViewTools />
      <div
        ref={scroller} className="tl-scroll" tabIndex={0} role="group"
        aria-label="Timeline. Left and Right move the playhead. Alt with Left and Right chooses a clip, Alt and Shift with Left and Right moves it."
        onContextMenu={(e) => {
          // The menu key: the pointer isn't over any clip, so it is about the chosen one, or the chosen track at the playhead.
          if (e.target !== e.currentTarget) return;
          e.preventDefault();
          const b = e.currentTarget.getBoundingClientRect();
          const at = { x: b.left + 40, y: b.top + 40 }, time = transport.position();
          const { selection, selectRegions } = useStudio.getState();
          const row = rows.find((r): r is TrackRow => r.type === 'track' && r.track.id === selection.trackId) ?? null;
          let [region] = selectedRegions();
          if (!region && row) {
            // Not an empty spot: as with the right button, the clip there is chosen.
            region = row.track.regions.find((r) => time >= r.start && time < regionEnd(r));
            if (region) selectRegions([region.id], row.track.id);
          }
          if (region) openMenu(at, clipMenu(region, time), region.name);
          else openMenu(at, emptyMenu(row, time), 'Timeline');
        }}
        onScroll={(e) => {
          const { scrollLeft: scrollX, scrollTop: scrollY } = e.currentTarget;
          const v = useView.getState();
          if (Math.abs(v.scrollX - scrollX) >= 1 || Math.abs(v.scrollY - scrollY) >= 1) useView.setState({ scrollX, scrollY });
        }}
      >
        <div ref={sizer} className="tl-sizer">
          <div className="tl-view">
            <canvas
              ref={canvas} className="tl-canvas" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
              onPointerCancel={() => finish(false)} onDoubleClick={onDoubleClick} onContextMenu={onContextMenu}
            />
            <TakeLanes rows={rows} redraw={draw} />
            {children}
          </div>
        </div>
      </div>
      <div ref={playhead} className="tl-playhead" />
      <Announcer />
    </div>
  );
}

/** At the right end of the ruler: how the timeline is seen. Phones have these behind More controls. */
export function ViewTools() {
  const phone = useView((s) => s.size === 'phone');
  const snapOn = useView((s) => s.snapOn);
  const snap = useView((s) => s.snap);
  const follow = useView((s) => s.follow);
  if (phone) return null;
  const snapMenu = (): MenuItem[] => [
    { label: 'Snap to grid', checked: snapOn, shortcut: 'G', run: () => useView.setState({ snapOn: !snapOn }) }, 'line',
    ...SNAP_DIVISIONS.map((d) => ({ label: d.label, checked: d.value === snap, run: () => useView.setState({ snap: d.value, snapOn: true }) })),
  ];
  const zoom = (k: number) => () => zoomTo(useView.getState().pps * k);
  return (
    <div className="tl-tools" role="group" aria-label="View">
      <IconButton icon="magnet" on={snapOn} label={`Snap: ${snapOn ? SNAP_DIVISIONS.find((d) => d.value === snap)!.label : 'off'}`} shortcut="G" aria-haspopup="menu" onClick={(e) => openMenu(e.currentTarget, snapMenu(), 'Snap')} />
      <IconButton icon="follow" on={follow} label="Follow the playhead" onClick={() => useView.setState({ follow: !follow })} />
      <IconButton icon="zoomOut" label="Zoom out" shortcut={showKeys('Ctrl+-')} onClick={zoom(1 / 1.5)} />
      <IconButton icon="zoomIn" label="Zoom in" shortcut={showKeys('Ctrl++')} onClick={zoom(1.5)} />
    </div>
  );
}

/** Tells screen readers which clip is chosen, since the canvas can't. */
function Announcer() {
  const text = useStudio((s) => {
    const ids = s.selection.regionIds;
    if (ids.size > 1) return `${ids.size} clips selected`;
    for (const t of s.project.tracks) {
      const r = t.regions.find((x) => ids.has(x.id));
      if (r) return `${r.name} on ${t.name}, at bar ${formatBars(r.start, s.project).split('.').slice(0, 2).join(' beat ')}${r.muted ? ', muted' : ''}, selected`;
    }
    const track = s.project.tracks.find((t) => t.id === s.selection.trackId);
    return track ? `Track ${track.name} selected` : '';
  });
  return <div className="sr-only" role="status">{text}</div>;
}
