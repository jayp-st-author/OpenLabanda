/** The piano roll's canvas: scrolling, zooming, the mouse, and the playhead. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent, PointerEvent } from 'react';
import type { MidiRegion, Note, Track } from '../../model/types.ts';
import { barLength, clamp, regionEnd, snap } from '../../model/ops.ts';
import { useStudio } from '../../model/store.ts';
import { formatBars, formatPercent, plural } from '../format.ts';
import { openMenu } from '../controls.tsx';
import { useEscape } from '../escape.ts';
import { transport, useTransportState, view } from '../session.ts';
import { type Chosen, contentOrigin, drawVelocity, moveNotes, resizeNotes, toContent } from './noteEdits.ts';
import { noteName, toScale } from './music.ts';
import {
  KEYS, RULER, type Scene, VELOCITY, drawRoll, noteAt, notesBottom, notesIn, rollRows, timeToX, velocityAt, xToTime, yToPitch,
} from './rollDraw.ts';
import {
  addNotes, choose, chosenIn, commit, copyChosen, deleteNotes, duplicateNotes, freshClip, lockScale, pasteNotes, quantizeNotes, rollKey, stampFor,
} from './rollActions.ts';
import { type RollState, activeScale, rollGrid, rollSnap, useRoll } from './rollState.ts';
import { endGesture, hear, holdNote, padsOf, useFrame } from './shared.tsx';
import { RollTools } from './RollTools.tsx';

type Drag = { x: number; y: number; key: string } & (
  | { kind: 'move'; base: MidiRegion; chosen: Chosen; grabbed: Note; copy: boolean; pitch: number; moved: boolean }
  | { kind: 'resize'; base: MidiRegion; chosen: Chosen; grabbed: Note; edge: 'start' | 'end' }
  | { kind: 'new'; base: MidiRegion; made: Note[]; at: number }
  | { kind: 'marquee'; keep: Chosen }
  | { kind: 'velocity'; time: number; velocity: number }
  | { kind: 'seek' }
);
let gestures = 0;

export function PianoRoll({ track, clip, onSteps }: { track: Track; clip: MidiRegion; onSteps?: () => void }) {
  const project = useStudio((s) => s.project);
  const roll = useRoll();
  const phone = view((v) => v.size === 'phone');
  const velocityLane = view((v) => v.velocityLane);
  const target = { trackId: track.id, clip };
  const chosen = useMemo(() => chosenIn(clip), [clip.notes, roll.chosen]);

  const scroller = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  /** What a drag changes besides the song, as it was before. */
  const before = useRef<Pick<RollState, 'chosen' | 'length'> | null>(null);
  const [size, setSize] = useState({ width: 800, height: 200 });
  const [marquee, setMarquee] = useState<Scene['marquee']>(null);
  const [pressed, setPressed] = useState<number | null>(null);
  const [cursor, setCursor] = useState('default');

  const bar = barLength(project);
  const from = Math.floor(Math.min(clip.start, contentOrigin(clip)) / bar + 1e-6) * bar;
  const pads = useMemo(() => padsOf(track), [track.instrument]);
  const names = useMemo(() => (track.kind === 'drums' ? new Map(pads.map((p) => [p.pitch, p.name])) : null), [pads, track.kind]);
  const scale = activeScale(roll, project);
  const base = drag.current && 'base' in drag.current ? drag.current.base : clip;
  const rows = useMemo(() => {
    // While notes are dragged, the row they came from stays, or the others would jump under the pointer.
    const keep = names ? names.keys() : base.notes.map((n) => n.pitch);
    return rollRows(clip.notes, roll.fold || !!names, roll.fold ? [] : keep, roll.scaleRows ? scale : null);
  }, [clip.notes, base, roll.fold, roll.scaleRows, scale?.tonic, scale?.steps, names]);
  const contentWidth = KEYS + (regionEnd(clip) + bar * 4 - from) * roll.pps;
  const contentHeight = RULER + rows.length * roll.rowHeight + (velocityLane ? VELOCITY : 0);

  const scene = (): Scene => ({
    project, clip, color: track.color, chosen, rows, rowHeight: roll.rowHeight, pps: roll.pps, from,
    scrollX: scroller.current?.scrollLeft ?? 0, scrollY: scroller.current?.scrollTop ?? 0, ...size,
    velocityLane, grid: rollGrid(project), scale, marquee, pressed, names,
  });

  const drawnTop = useRef(0);
  const draw = () => {
    const el = canvas.current;
    const ctx = el?.getContext('2d');
    if (!el || !ctx) return;
    const ratio = window.devicePixelRatio || 1;
    const [w, h] = [Math.round(size.width * ratio), Math.round(size.height * ratio)];
    if (el.width !== w || el.height !== h) { el.width = w; el.height = h; }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    drawRoll(ctx, scene());
    drawnTop.current = scroller.current?.scrollTop ?? 0;
  };

  useLayoutEffect(() => {
    const el = scroller.current!;
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  // When rows come or go, the ones in view stay there. With fewer rows the browser has scrolled up by now, so what was drawn last counts.
  const lastRows = useRef(rows);
  useLayoutEffect(() => {
    const el = scroller.current!;
    const was = lastRows.current;
    lastRows.current = rows;
    if (was.length === rows.length) return;
    const top = drawnTop.current / roll.rowHeight;
    const pitch = was[Math.floor(top)] ?? 0;
    el.scrollTop = (Math.max(0, rows.findIndex((p) => p <= pitch)) + (top % 1)) * roll.rowHeight;
  }, [rows]);

  // Another clip: bring its notes into view.
  const shown = useRef<string | null>(null);
  useLayoutEffect(() => {
    const el = scroller.current!;
    if (shown.current === clip.id || el.clientWidth < 50) return;
    shown.current = clip.id;
    const pps = clamp((el.clientWidth - KEYS - 24) / Math.min(clip.duration, bar * 8), 30, 600);
    useRoll.setState({ pps, chosen: new Set() });
    const pitches = clip.notes.map((n) => n.pitch);
    const middle = pitches.length ? (Math.max(...pitches) + Math.min(...pitches)) / 2 : pads.length ? 45 : 62;
    const row = Math.max(0, rows.findIndex((p) => p <= middle));
    requestAnimationFrame(() => {
      el.scrollLeft = (clip.start - from) * pps - 8;
      el.scrollTop = row * roll.rowHeight - (el.clientHeight - RULER - (velocityLane ? VELOCITY : 0)) / 2;
    });
  }, [clip.id, size.width]);

  // Zooming keeps one time in place: the pointer's, or the middle of the view.
  const anchor = useRef<{ time: number; x: number } | null>(null);
  const lastPps = useRef(roll.pps);
  useLayoutEffect(() => {
    const el = scroller.current!;
    const middle = size.width / 2;
    const a = anchor.current ?? { x: middle, time: (middle - KEYS + el.scrollLeft) / lastPps.current + from };
    if (anchor.current || lastPps.current !== roll.pps) el.scrollLeft = (a.time - from) * roll.pps + KEYS - a.x;
    anchor.current = null;
    lastPps.current = roll.pps;
  }, [roll.pps, clip.id, size.width]);

  useEffect(draw);
  useEffect(() => { void document.fonts?.ready.then(() => draw()); }, []);

  const latest = useRef(scene);
  latest.current = scene;
  useEffect(() => {
    const el = scroller.current!;
    const onWheel = (e: WheelEvent) => {
      if (e.altKey) {
        e.preventDefault();
        useRoll.setState((s) => ({ rowHeight: clamp(s.rowHeight - Math.sign(e.deltaY), 6, 28) }));
      } else if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const x = e.clientX - el.getBoundingClientRect().left;
        anchor.current = { x, time: xToTime(latest.current(), x) };
        useRoll.setState((s) => ({ pps: clamp(s.pps * Math.exp(-e.deltaY * 0.0015), 12, 1600) }));
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  useFrame(() => {
    const el = playhead.current!;
    const now = transport.position();
    let x = timeToX(latest.current(), now);
    const inClip = now >= clip.start && now < regionEnd(clip);
    if (inClip && !drag.current && (x > size.width || x < KEYS) && useTransportState.getState().playing && view.getState().follow) {
      scroller.current!.scrollLeft += x - KEYS - 16;
      x = timeToX(latest.current(), now);
    }
    el.style.transform = `translateX(${x.toFixed(1)}px)`;
    el.style.visibility = x < KEYS || x > size.width ? 'hidden' : 'visible';
  });

  const point = (e: { clientX: number; clientY: number }) => {
    const box = canvas.current!.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  };

  const addAt = (e: PointerEvent | MouseEvent, x: number, y: number) => {
    const s = scene();
    const grid = rollSnap(project, e);
    const time = xToTime(s, x);
    // New notes start at the line before the pointer, like writing in a box.
    const start = toContent(clip, grid ? Math.floor(time / grid + 1e-6) * grid : time);
    const lock = lockScale();
    const pitch = yToPitch(s, y);
    const key = `roll-${++gestures}`;
    const made = addNotes(target, start, stampFor(lock ? toScale(pitch, lock.tonic, lock.steps) : pitch), undefined, key);
    drag.current = { kind: 'new', x, y, key, base: clip, made: [...made.chosen], at: toContent(clip, time) };
  };

  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ distance: number; time: number; pps: number } | null>(null);
  const spread = () => {
    const [a, b] = [...fingers.current.values()];
    return { distance: Math.max(1, Math.hypot(a!.x - b!.x, a!.y - b!.y)), x: (a!.x + b!.x) / 2 };
  };
  const cancel = () => {
    const d = drag.current;
    if (!d || d.kind === 'seek') return false;
    drag.current = null;
    setMarquee(null);
    useStudio.getState().cancelGesture(d.key);
    useRoll.setState(before.current!);
    return true;
  };

  const onPointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    const { x, y } = point(e);
    const s = scene();
    if (phone && e.pointerType === 'touch') {
      fingers.current.set(e.pointerId, { x, y });
      e.currentTarget.setPointerCapture(e.pointerId);
      if (fingers.current.size > 1) {
        cancel();
        drag.current = null;
        const two = spread();
        pinch.current = { distance: two.distance, time: xToTime(s, two.x), pps: s.pps };
        return;
      }
    }
    const key = `roll-${++gestures}`;
    before.current = { chosen: roll.chosen, length: roll.length };
    if (y < RULER && x >= KEYS) {
      drag.current = { kind: 'seek', x, y, key };
      transport.seek(snap(xToTime(s, x), rollSnap(project, e)));
    } else if (x < KEYS) {
      if (y < RULER || y > notesBottom(s)) return;
      const pitch = yToPitch(s, y);
      setPressed(pitch);
      holdNote(track.id, pitch, 0.4 + 0.6 * clamp(x / KEYS, 0, 1), () => setPressed(null));
      return;
    } else if (y >= notesBottom(s)) {
      const time = xToTime(s, x) - contentOrigin(clip);
      const near = clip.notes.filter((n) => Math.abs(n.start - time) * s.pps < 6);
      if (near.length && !near.some((n) => chosen.has(n))) choose([]);
      const velocity = velocityAt(s, y);
      drag.current = { kind: 'velocity', x, y, key, time, velocity };
      paintVelocity(time, velocity, s.pps);
    } else {
      const hit = noteAt(s, x, y);
      const add = e.shiftKey || e.ctrlKey || e.metaKey;
      if (hit) {
        let picked: Chosen = chosen;
        if (add) {
          const next = new Set(chosen);
          if (!next.delete(hit.note)) next.add(hit.note);
          choose(next);
          if (!next.has(hit.note)) return;
          picked = next;
        } else if (!chosen.has(hit.note)) {
          picked = new Set([hit.note]);
          choose(picked);
        }
        hear(track.id, hit.note.pitch, hit.note.velocity);
        useRoll.setState({ length: hit.note.duration });
        drag.current = hit.part === 'body' || e.altKey
          ? { kind: 'move', x, y, key, base: clip, chosen: picked, grabbed: hit.note, copy: e.altKey, pitch: hit.note.pitch, moved: false }
          : { kind: 'resize', x, y, key, base: clip, chosen: picked, grabbed: hit.note, edge: hit.part };
      } else if (roll.pencil) {
        addAt(e, x, y);
      } else {
        const keep = add ? chosen : new Set<Note>();
        choose(keep);
        drag.current = { kind: 'marquee', x, y, key, keep };
      }
    }
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const paintVelocity = (time: number, velocity: number, pps: number) => {
    const d = drag.current;
    const now = freshClip(clip.id);
    if (d?.kind !== 'velocity' || !now) return;
    commit('Change velocity', now, drawVelocity(now.notes, chosenIn(now), d, { time, velocity }, 4 / pps), d.key);
    d.time = time;
    d.velocity = velocity;
  };

  const onPointerMove = (e: PointerEvent) => {
    const { x, y } = point(e);
    const s = scene();
    if (fingers.current.has(e.pointerId)) fingers.current.set(e.pointerId, { x, y });
    if (pinch.current) {
      const two = spread();
      const start = pinch.current;
      anchor.current = { x: two.x, time: start.time };
      useRoll.setState({ pps: clamp(start.pps * two.distance / start.distance, 12, 1600) });
      return;
    }
    const d = drag.current;
    if (!d) { setCursor(cursorAt(s, x, y, roll.pencil)); return; }
    const el = scroller.current!;
    if (d.kind !== 'velocity' && x > size.width - 8) el.scrollLeft += 12;
    else if (d.kind !== 'velocity' && x < KEYS + 4) el.scrollLeft -= 12;
    if (d.kind === 'move' || d.kind === 'marquee') {
      if (y > notesBottom(s) - 4) el.scrollTop += 8;
      else if (y < RULER + 4) el.scrollTop -= 8;
    }
    const grid = rollSnap(project, e);
    const dx = (x - d.x) / s.pps;
    // The edge being dragged lands on the song's grid.
    const snapped = (edge: number) => (grid ? snap(contentOrigin(clip) + edge + dx, grid) - contentOrigin(clip) - edge : dx);
    if (d.kind === 'seek') transport.seek(snap(xToTime(s, x), grid));
    else if (d.kind === 'velocity') paintVelocity(xToTime(s, x) - contentOrigin(clip), velocityAt(s, y), s.pps);
    else if (d.kind === 'marquee') {
      const box = { x0: d.x, y0: d.y, x1: x, y1: y };
      setMarquee(box);
      choose([...d.keep, ...notesIn(s, box)]);
    } else if (d.kind === 'move') {
      if (!d.moved && Math.hypot(x - d.x, y - d.y) < 4) return;
      d.moved = true;
      const pitch = yToPitch(s, y);
      const next = moveNotes(d.copy ? [...d.chosen] : d.base.notes, d.chosen, snapped(d.grabbed.start), pitch - d.grabbed.pitch, lockScale());
      // Alt+drag leaves the originals and moves copies.
      const notes = d.copy ? [...d.base.notes, ...next.chosen] : next.notes;
      commit(d.copy ? 'Duplicate notes' : 'Move notes', d.base, { notes, chosen: next.chosen }, d.key);
      if (pitch !== d.pitch) { d.pitch = pitch; hear(track.id, pitch, d.grabbed.velocity); }
    } else if (d.kind === 'resize') {
      const edge = d.edge === 'end' ? d.grabbed.start + d.grabbed.duration : d.grabbed.start;
      commit('Change note length', d.base, resizeNotes(d.base.notes, d.chosen, d.edge, snapped(edge)), d.key);
    } else {
      if (Math.abs(x - d.x) < 4) return;
      const { start } = d.made[0]!;
      const reach = d.at + dx - start;
      const duration = Math.max(grid || 0.02, grid ? Math.ceil(reach / grid) * grid : reach);
      const made = d.made.map((n) => ({ ...n, duration }));
      useRoll.setState({ length: duration });
      commit('Add note', d.base, { notes: [...d.base.notes, ...made], chosen: new Set(made) }, d.key);
    }
  };

  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    setMarquee(null);
    if (d?.kind === 'resize') useRoll.setState({ length: [...useRoll.getState().chosen][0]?.duration ?? 0 });
    if (d && d.kind !== 'seek' && d.kind !== 'marquee') endGesture();
  };

  useEscape(cancel);
  const release = (e: PointerEvent) => {
    fingers.current.delete(e.pointerId);
    if (fingers.current.size < 2) pinch.current = null;
    onPointerUp();
  };

  const onDoubleClick = (e: MouseEvent) => {
    const { x, y } = point(e);
    if (roll.pencil || x < KEYS || y < RULER || y > notesBottom(scene())) return;
    const hit = noteAt(scene(), x, y);
    if (hit) commit('Delete note', clip, { notes: clip.notes.filter((n) => n !== hit.note), chosen: new Set() });
    else { addAt(e, x, y); onPointerUp(); }
  };

  const onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    const { x, y } = point(e);
    const hit = noteAt(scene(), x, y);
    if (hit && !chosen.has(hit.note)) choose([hit.note]);
    const none = !hit && !chosen.size;
    openMenu({ x: e.clientX, y: e.clientY }, [
      { label: 'Cut', icon: 'cut', shortcut: 'Ctrl+X', disabled: none, run: () => { copyChosen(target); deleteNotes(target, 'Cut notes'); } },
      { label: 'Copy', icon: 'copy', shortcut: 'Ctrl+C', disabled: none, run: () => copyChosen(target) },
      { label: 'Paste at the playhead', shortcut: 'Ctrl+V', run: () => pasteNotes(target) },
      { label: 'Duplicate', shortcut: 'Ctrl+D', disabled: none, run: () => duplicateNotes(target) },
      { label: 'Quantize', shortcut: 'Q', run: () => quantizeNotes(target) },
      'line',
      { label: 'Delete', icon: 'trash', shortcut: 'Delete', disabled: none, run: () => deleteNotes(target) },
    ], 'Notes');
  };

  const touch = phone || (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches);
  const focusNotes = () => canvas.current?.focus({ preventScroll: true });
  const describe = (note: Note) => `${names?.get(note.pitch) ?? noteName(note.pitch)}, bar ${formatBars(contentOrigin(clip) + note.start, project)}, velocity ${formatPercent(note.velocity)}`;
  const only = chosen.size === 1 ? [...chosen][0]! : null;
  const said = only
    ? describe(only)
    : chosen.size ? `${plural(chosen.size, 'note')} chosen` : `${plural(clip.notes.length, 'note')} in this clip`;

  return (
    <div
      className="dock-roll"
      // The keyboard stays with the notes: otherwise Delete after pressing a tool would delete the whole clip.
      onMouseDown={(e) => {
        const el = e.target as HTMLElement;
        if (!el.closest('button') || el.closest('[popover]')) return;
        e.preventDefault();
        e.stopPropagation();
        focusNotes();
      }}
      onKeyDown={(e) => {
        const el = e.target as HTMLElement;
        if (el.closest('input, select, textarea, [role=slider], .dock-pop')) return;
        if (rollKey(e, target)) { e.preventDefault(); e.stopPropagation(); }
      }}
    >
      <RollTools target={target} describe={describe} chosen={chosen} onSteps={onSteps} said={said} onDone={focusNotes} />
      <div className="dock-roll-view">
        <div ref={scroller} className="dock-roll-scroll" onScroll={draw}>
          <div style={{ width: contentWidth, minWidth: '100%', height: contentHeight, minHeight: '100%' }}>
            <canvas
              ref={canvas} className="dock-roll-canvas" style={{ width: size.width, height: size.height, cursor }} tabIndex={0}
              role="application" aria-label={`Piano roll, ${clip.name}. ${said}. Arrow keys move notes, comma and full stop choose the previous and next note, N adds one.`}
              onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={release} onPointerCancel={release}
              onDoubleClick={onDoubleClick} onContextMenu={onContextMenu}
            />
          </div>
        </div>
        {!clip.notes.length && (
          <p className="dock-roll-hint" aria-hidden="true" style={{ inset: `${RULER}px 0 ${velocityLane ? VELOCITY : 0}px ${KEYS}px` }}>
            {roll.pencil ? (touch ? 'Tap' : 'Click') : touch ? 'Double-tap' : 'Double-click'} to add a note
          </p>
        )}
        <div ref={playhead} className="dock-playhead" />
      </div>
      <div className="sr-only" aria-live="polite">{said}</div>
    </div>
  );
}

function cursorAt(s: Scene, x: number, y: number, pencil: boolean): string {
  if (x < KEYS || y < RULER) return 'pointer';
  if (y > notesBottom(s)) return 'ns-resize';
  const hit = noteAt(s, x, y);
  return hit ? (hit.part === 'body' ? 'move' : 'ew-resize') : pencil ? 'crosshair' : 'default';
}
