/** Bars, the loop range and markers. Click to move the playhead, drag to set the loop. */
import { useRef } from 'react';
import type { KeyboardEvent, MouseEvent, PointerEvent } from 'react';
import type { Marker, Project } from '../../model/types.ts';
import { barLength, clamp, snap } from '../../model/ops.ts';
import { useStudio } from '../../model/store.ts';
import { createMarker, edit, endGesture, selectedIds, song } from '../actions.ts';
import { askText } from '../dialogs/ask.tsx';
import { type MenuItem, openMenu } from '../controls.tsx';
import { useEscape } from '../escape.ts';
import { loopAround, removeMarker, setLoopRange, updateMarker } from '../edits.ts';
import { formatBars } from '../format.ts';
import { barStride, divisionSeconds, gridLines, numbersBeats } from '../grid.ts';
import { gridSeconds, player, transport, useView } from '../session.ts';
import { FONT, INK } from './paint.ts';
import { useRedraw } from './redraw.ts';

const LOOP_BAND = 12;
const HEIGHT = 40;

export const renameMarker = (m: Marker): void => askText({
  title: 'Rename marker', label: 'Name', value: m.name, action: 'Rename', done: (name) => edit('Rename marker', (p) => updateMarker(p, m.id, { name })),
});

export function paintRuler(ctx: CanvasRenderingContext2D, width: number, p: Project): void {
  const { pps, scrollX } = useView.getState();
  ctx.fillStyle = '#211d1a';
  ctx.fillRect(0, 0, width, HEIGHT);
  const { loop } = p;
  ctx.fillStyle = loop.enabled ? INK.lamp : '#4a423b';
  ctx.fillRect(loop.start * pps - scrollX, 0, (loop.end - loop.start) * pps, loop.enabled ? 5 : 3);
  if (loop.enabled) for (const t of [loop.start, loop.end]) ctx.fillRect(Math.round(t * pps - scrollX) - (t === loop.end ? 2 : 0), 0, 2, LOOP_BAND);
  const stride = barStride(p, pps);
  ctx.font = `500 11px ${FONT}`;
  ctx.textBaseline = 'alphabetic';
  // The bar at the left edge always says its number there. Others wait until it has gone past, so they never overlap.
  const first = String(Math.floor(scrollX / pps / barLength(p) + 1e-6) + 1);
  const taken = ctx.measureText(first).width + 6;
  const beats = numbersBeats(p, pps);
  for (const line of gridLines(p, scrollX / pps, (scrollX + width) / pps, pps, 0)) {
    const x = Math.round(line.time * pps - scrollX);
    const bar = line.level === 'bar';
    const numbered = (bar ? (line.bar - 1) % stride === 0 : beats) && (x === 0 || x >= taken);
    ctx.fillStyle = numbered ? '#6b6057' : INK.line;
    ctx.fillRect(x, !bar ? (numbered ? 24 : 35) : numbered ? 14 : 30, 1, HEIGHT);
    if (numbered && x) { ctx.fillStyle = INK.dim; ctx.fillText(bar ? String(line.bar) : `${line.bar}.${line.beat}`, x + 4, 24); }
  }
  ctx.fillStyle = INK.dim;
  ctx.fillText(first, 4, 24);
  for (const m of p.markers) {
    const x = Math.round(m.time * pps - scrollX);
    const w = ctx.measureText(m.name).width + 10;
    if (x > width || x + w < 0) continue;
    ctx.fillStyle = INK.text;
    ctx.fillRect(x, 26, w, 14);
    ctx.fillStyle = INK.bg;
    ctx.fillText(m.name, x + 5, 37);
  }
  if (p.fadeOut) {
    // The song's fade-out, falling to where the song ends.
    const end = player.songEnd;
    ctx.strokeStyle = INK.text;
    ctx.beginPath();
    ctx.moveTo(Math.max(0, end - p.fadeOut) * pps - scrollX, 6);
    ctx.lineTo(end * pps - scrollX, HEIGHT - 1);
    ctx.stroke();
  }
  ctx.fillStyle = INK.line;
  ctx.fillRect(0, HEIGHT - 1, width, 1);
}

let measure: CanvasRenderingContext2D | null = null;
function markerAt(x: number, y: number): Marker | undefined {
  if (y < 25 || !song().markers.length) return undefined;
  const ctx = measure ??= document.createElement('canvas').getContext('2d')!;
  ctx.font = `500 11px ${FONT}`;
  const { pps, scrollX } = useView.getState();
  return song().markers.findLast((m) => {
    const left = m.time * pps - scrollX;
    return x >= left - 2 && x <= left + ctx.measureText(m.name).width + 12;
  });
}

const markerItems = (m: Marker): MenuItem[] => [
  { label: 'Rename', icon: 'pencil', run: () => renameMarker(m) },
  { label: 'Delete', icon: 'trash', run: () => edit('Delete marker', (p) => removeMarker(p, m.id)) },
];
/** For a marker under the pointer, or for a place on the ruler and the marker at the playhead, which the keyboard can reach. */
export function rulerMenu(marker: Marker | undefined, time: number): MenuItem[] {
  if (marker) return [{ heading: marker.name }, { label: 'Move playhead here', run: () => transport.seek(marker.time) }, ...markerItems(marker)];
  const { markers } = song();
  const here = markers.find((m) => Math.abs(m.time - transport.position()) < 0.005);
  return [
    { label: 'Add marker here', icon: 'marker', run: () => { createMarker(time); } },
    { label: 'Loop chosen clips', icon: 'loop', disabled: !selectedIds().size, run: () => edit('Loop clips', (p) => loopAround(p, selectedIds())) },
    ...(here ? ['line' as const, { heading: `At the playhead: ${here.name}` }, ...markerItems(here)] : []),
    ...(markers.length ? ['line' as const, { heading: 'Go to' }, ...markers.map((m) => ({ label: m.name, run: () => transport.seek(m.time) }))] : []),
  ];
}

/** The menu for keyboards: about the playhead, and not about where the pointer happens to be. */
function playheadMenu(canvas: HTMLCanvasElement): void {
  const { pps, scrollX } = useView.getState();
  const box = canvas.getBoundingClientRect();
  const at = transport.position();
  openMenu({ x: box.left + clamp(at * pps - scrollX, 0, box.width), y: box.bottom }, rulerMenu(undefined, at), 'Ruler');
}

export function rulerKey(e: KeyboardEvent<HTMLCanvasElement>): void {
  // After a click on the ruler, Enter still goes to the start. Reached with Tab, it opens the menu: Macs have no menu key.
  const menu = e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.currentTarget.matches(':focus-visible');
  const step = e.shiftKey ? divisionSeconds(song(), 'bar', 1) : gridSeconds(song()) || 0.1;
  const by = e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0;
  if (!menu && !by) return;
  e.preventDefault();
  e.stopPropagation();
  if (menu) { playheadMenu(e.currentTarget); return; }
  transport.seek(clamp(transport.position() + by, 0, Infinity));
  e.currentTarget.setAttribute('aria-valuetext', formatBars(transport.position(), song()));
}

type Drag = { x: number; moved: boolean; key: string } & (
  | { kind: 'marker'; marker: Marker } | { kind: 'loop'; anchor: number; label: string } | { kind: 'band'; start: number; end: number } | { kind: 'range'; anchor: number }
);
let count = 0;

export function Ruler() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<Drag | null>(null);
  /** The menu key was pressed, and not the right mouse button. */
  const byKey = useRef(false);
  useEscape(() => {
    const d = drag.current;
    drag.current = null;
    if (d) useStudio.getState().cancelGesture(d.key);
    return !!d;
  });
  useRedraw(canvas, (ctx, width, height) => {
    // Phones make it taller, for the finger; what it shows stays at the bottom.
    ctx.fillStyle = '#211d1a';
    ctx.fillRect(0, 0, width, height);
    ctx.translate(0, height - HEIGHT);
    paintRuler(ctx, width, song());
  });
  const locate = (e: MouseEvent) => {
    const box = canvas.current!.getBoundingClientRect();
    const x = e.clientX - box.left;
    const { pps, scrollX } = useView.getState();
    const time = Math.max(0, (x + scrollX) / pps);
    return { x, y: e.clientY - box.top - Math.max(0, box.height - HEIGHT), time, at: snap(time, e.ctrlKey || e.metaKey ? 0 : gridSeconds(song())), pps, scrollX };
  };

  const onPointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    byKey.current = false;
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const { x, y, time, at, pps, scrollX } = locate(e);
    const base = { x, moved: false, key: `ruler ${++count}` };
    const marker = markerAt(x, y);
    const { loop } = song();
    const touch = e.pointerType === 'touch';
    const near = (t: number) => Math.abs(t * pps - scrollX - x) < (touch ? 20 : 6);
    // A loop that is off is out of the way: a drag makes a new one.
    const inBand = loop.enabled && y < LOOP_BAND;
    const onLoop = inBand || (touch && loop.enabled);
    if (marker) drag.current = { ...base, kind: 'marker', marker };
    else if (onLoop && near(loop.end)) drag.current = { ...base, kind: 'loop', anchor: loop.start, label: 'Move loop end' };
    else if (onLoop && near(loop.start)) drag.current = { ...base, kind: 'loop', anchor: loop.end, label: 'Move loop start' };
    else if (inBand && time > loop.start && time < loop.end) drag.current = { ...base, kind: 'band', start: loop.start, end: loop.end };
    else drag.current = { ...base, kind: 'range', anchor: at };
  };
  const onPointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    const { x, y, at, pps } = locate(e);
    const d = drag.current;
    if (!d) {
      const { loop } = song();
      const edge = loop.enabled && y < LOOP_BAND && [loop.start, loop.end].some((t) => Math.abs(t * pps - useView.getState().scrollX - x) < 6);
      e.currentTarget.style.cursor = markerAt(x, y) ? 'grab' : edge ? 'ew-resize' : 'default';
      return;
    }
    if (!d.moved && Math.abs(x - d.x) < 4) return;
    d.moved = true;
    const shift = (x - d.x) / pps;
    const step = e.ctrlKey || e.metaKey ? 0 : gridSeconds(song());
    if (d.kind === 'marker') {
      const time = Math.max(0, snap(d.marker.time + shift, step));
      edit('Move marker', (p) => updateMarker(p, d.marker.id, { time }), d.key);
    } else if (d.kind === 'band') {
      const start = Math.max(0, snap(d.start + shift, step));
      edit('Move loop', (p) => setLoopRange(p, start, start + d.end - d.start), d.key);
    } else edit(d.kind === 'loop' ? d.label : 'Set loop', (p) => setLoopRange(p, d.anchor, at), d.key);
  };
  const onPointerUp = (e: PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.moved) endGesture();
    else transport.seek(d.kind === 'marker' ? d.marker.time : locate(e).at);
  };
  const onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    const { x, y, time } = locate(e);
    if (byKey.current) playheadMenu(canvas.current!);
    else openMenu({ x: e.clientX, y: e.clientY }, rulerMenu(markerAt(x, y), time), 'Ruler');
  };
  const onKeyDown = (e: KeyboardEvent<HTMLCanvasElement>) => {
    byKey.current = e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10');
    rulerKey(e);
  };
  return (
    <canvas
      ref={canvas} className="tl-ruler" tabIndex={0} role="slider" aria-label="Playhead" aria-haspopup="menu" aria-valuemin={0} aria-valuenow={0}
      aria-valuetext={formatBars(0, useStudio.getState().project)}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={() => { drag.current = null; endGesture(); }}
      onDoubleClick={(e) => { const { x, y } = locate(e); const m = markerAt(x, y); if (m) renameMarker(m); }}
      onContextMenu={onContextMenu} onKeyDown={onKeyDown}
    />
  );
}
