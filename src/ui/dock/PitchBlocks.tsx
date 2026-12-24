/** Single sung notes of an audio clip on a piano grid: drag them to another pitch, slice, join, steady and reset them. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent, PointerEvent, ReactNode } from 'react';
import { create } from 'zustand';
import { sungIn, type Sung } from '../../analysis/index.ts';
import { isHeard } from '../../engine/regions.ts';
import { editedNote } from '../../engine/stretch-notes.ts';
import { barLength, clamp, mapRegions, regionEnd, snap } from '../../model/ops.ts';
import { useStudio } from '../../model/store.ts';
import type { AudioRegion, PitchEdit, Track } from '../../model/types.ts';
import { Button, IconButton, Switch } from '../controls.tsx';
import { usedContent } from '../edits.ts';
import { formatPercent, plural } from '../format.ts';
import { audio, player, toastError, transport, useTransportState, view } from '../session.ts';
import { levelFor, peakBetween } from '../timeline/peaks.ts';
import { messageOf } from '../toast.ts';
import {
  type Block, blocksOf, clipPitch, joinBlocks, nearestPitch, putBlocks, resetBlocks, sliceBlock, songAt, soundAt, withoutEdits,
} from './audioEdits.ts';
import { inScale, keyName, noteName, parseKey, scaleById } from './music.ts';
import { KEYS, RULER, type Scene, drawRoll, rollRows, timeToX, xToTime } from './rollDraw.ts';
import { zoomRoll } from './rollActions.ts';
import { rollGrid, rollSnap, useRoll } from './rollState.ts';
import { edit, isClipKey, useFrame } from './shared.tsx';
import { usePeaks } from './Waveform.tsx';
import './pitch.css';

/** How the editor is set up and which blocks are chosen, by where they start. Never saved. */
export const usePitch = create<{ open: boolean; chosen: ReadonlySet<number>; slice: boolean; several: boolean; toKey: boolean }>(() => (
  { open: false, chosen: new Set(), slice: false, several: false, toKey: false }));
const choose = (starts: Iterable<number>): void => usePitch.setState({ chosen: new Set(starts) });

type Drag = { x: number; y: number } & (
  /** `toggle`: without a drag, this click takes the block out of the choice. */
  | { kind: 'move'; grabbed: Block; picked: Block[]; toggle: boolean }
  | { kind: 'box'; keep: ReadonlySet<number> }
  | { kind: 'pan'; left: number; top: number; moved: boolean }
  /** Cuts when let go, so that a second finger can still turn it into a zoom. */
  | { kind: 'cut'; block: Block; time: number }
  /** Two fingers: how far apart they began, and the time between them, which stays there. */
  | { kind: 'pinch'; apart: number; pps: number; time: number }
  | { kind: 'seek' }
);

const ROWS = rollRows([], false);

// --- Hearing a note -------------------------------------------------------------------------

let wanted: { sound: AudioBuffer; note: PitchEdit } | null = null;
let making = false;
/** Play one note as it would sound. While one is being made only the last one asked for stays in line. */
async function hearBlock(sound: AudioBuffer, note: PitchEdit): Promise<void> {
  // The song itself lets it be heard then.
  if (useTransportState.getState().playing) return;
  wanted = { sound, note };
  if (making) return;
  making = true;
  try {
    while (wanted) {
      const { sound: from, note: next }: NonNullable<typeof wanted> = wanted;
      wanted = null;
      const made = await editedNote(from, next);
      if (!wanted && !useTransportState.getState().playing) player.preview(made);
    }
  } catch (e) {
    toastError(e);
  } finally {
    making = false;
  }
}

interface Found { of: string; request: string; sound: AudioBuffer | null; sung: Sung | null; problem: string }

/** The recording and what is sung in the part a clip plays. Another clip or take shows nothing until its own notes are found. */
function useSung(clip: AudioRegion) {
  const [state, setState] = useState<Found | null>(null);
  const [stopped, setStopped] = useState('');
  const [from, to] = usedContent(clip);
  const of = `${clip.id} ${clip.assetId}`;
  const request = `${of} ${clip.reversed} ${from} ${to}`;
  const idle = stopped === of;
  // One for every trim of the same clip, so that work which is still needed goes on.
  const work = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = work.current = new AbortController();
    return () => controller.abort();
  }, [of, idle]);
  useEffect(() => {
    if (idle) return;
    const { signal } = work.current!;
    let here = true;
    void (async () => {
      try {
        const sound = await audio.load(clip.assetId);
        if (!here) return;
        const [a, b] = clip.reversed ? [sound.duration - to, sound.duration - from] : [from, to];
        const sung = await sungIn(sound, a, b, signal);
        if (here) setState({ of, request, sound, sung, problem: '' });
      } catch (e) {
        if (here) setState({ of, request, sound: null, sung: null, problem: messageOf(e) });
      }
    })();
    return () => { here = false; };
  }, [request, idle]);
  const found = state?.of === of ? state : null;
  const done = found?.request === request;
  return {
    sound: found?.sound ?? null, sung: found?.sung ?? null, problem: done ? found.problem : '',
    busy: !done && !idle, stopped: !done && idle, stop: () => setStopped(of), start: () => setStopped(''),
  };
}

export function PitchBlocks({ track, clip, switcher }: { track: Track; clip: AudioRegion; switcher: ReactNode }) {
  const project = useStudio((s) => s.project);
  const roll = useRoll();
  const { chosen, slice, several, toKey } = usePitch();
  const { sound, sung, problem, busy, stopped, stop, start } = useSung(clip);
  const peaks = usePeaks(clip.assetId);
  const length = sound?.duration ?? 0;
  const lift = clipPitch(clip);
  const key = parseKey(project.key);
  const scale = key && { tonic: key.tonic, steps: scaleById(key.scale) };
  const lock = toKey ? scale : null;

  const blocks = useMemo(() => {
    if (!sung) return [];
    const [a, b] = [soundAt(clip, clip.start, length), soundAt(clip, clip.start, length) + (clip.reversed ? -1 : 1) * (clip.loopLength || clip.duration) * clip.playbackRate];
    const [from, to] = [Math.min(a, b), Math.max(a, b)];
    return blocksOf(sung, clip.pitchEdits).filter((x) => x.end > from + 1e-6 && x.start < to - 1e-6);
  }, [sung, clip, length]);
  /** Blocks as they would be if the pointer let go now. */
  const [draft, setDraft] = useState<readonly Block[]>([]);
  const shown = blocks.map((b) => draft.find((d) => d.start === b.start) ?? b);
  const picked = shown.filter((b) => chosen.has(b.start));
  /** Commands change the chosen blocks, or all of them when none are chosen. */
  const meant = picked.length ? picked : shown;

  const scroller = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  /** Where the fingers are. */
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const [size, setSize] = useState({ width: 800, height: 200 });
  const [box, setBox] = useState<Scene['marquee']>(null);
  const [cursor, setCursor] = useState('default');

  const change = (label: string, run: (r: AudioRegion) => AudioRegion) => edit(label, (p) => {
    const next = mapRegions(p, new Set([clip.id]), (r) => (r.type === 'audio' ? run(r) : r));
    return next.tracks.some((t, i) => t.regions.some((r, k) => r !== p.tracks[i]!.regions[k])) ? next : p;
  });
  const put = (label: string, next: readonly Block[]) => { if (next.length) change(label, (r) => putBlocks(r, next)); };
  const hear = (b: Block) => { if (sound) void hearBlock(sound, { ...b, shift: b.shift + lift }); };

  /** Where a block is heard. */
  const at = (b: Block): number => b.pitch + b.shift + lift;
  const landing = (b: Block, pitch: number): Block => ({ ...b, shift: clamp(pitch - lift - b.pitch, -12, 12) });

  const step = (semitones: number) => {
    const next = meant.map((b) => {
      if (!lock || Math.abs(semitones) !== 1) return landing(b, at(b) + semitones);
      let pitch = Math.round(at(b)) + semitones;
      while (!inScale(pitch, lock.tonic, lock.steps)) pitch += semitones;
      return landing(b, pitch);
    });
    put('Move notes', next);
    if (next[0] && picked.length) hear(next[0]);
  };
  const cut = (b: Block | undefined, time: number) => {
    const halves = b && sliceBlock(b, soundAt(clip, time, length));
    if (!halves) return;
    put('Slice note', halves);
    choose([halves[clip.reversed ? 0 : 1].start]);
  };
  const joins = joinBlocks(shown, chosen);
  const join = () => { put('Join notes', joins); choose(joins.map((b) => b.start)); };
  const reset = () => change('Reset notes', (r) => resetBlocks(r, picked));
  const toNearest = () => put('Snap to nearest note', meant.map((b) => landing(b, nearestPitch(at(b), lock))));

  // --- The picture --------------------------------------------------------------------------

  const bar = barLength(project);
  const from = Math.floor(clip.start / bar + 1e-6) * bar;
  const scene = (): Scene => ({
    project, clip: { ...clip, type: 'midi', notes: [] }, color: track.color, chosen: new Set(), rows: ROWS, rowHeight: roll.rowHeight, pps: roll.pps, from,
    scrollX: scroller.current?.scrollLeft ?? 0, scrollY: scroller.current?.scrollTop ?? 0, ...size,
    velocityLane: false, grid: rollGrid(project), scale, marquee: null, pressed: null, names: null,
  });
  const pitchY = (s: Scene, pitch: number) => RULER + (127.5 - pitch) * s.rowHeight - s.scrollY;
  const yToPitch = (s: Scene, y: number) => 127.5 - (y - RULER + s.scrollY) / s.rowHeight;
  const edges = (s: Scene, b: PitchEdit): [number, number] => {
    const [x0, x1] = [timeToX(s, songAt(clip, b.start, length)), timeToX(s, songAt(clip, b.end, length))];
    return x0 < x1 ? [x0, x1] : [x1, x0];
  };

  const draw = () => {
    const el = canvas.current;
    const ctx = el?.getContext('2d');
    if (!el || !ctx) return;
    const ratio = window.devicePixelRatio || 1;
    const [w, h] = [Math.round(size.width * ratio), Math.round(size.height * ratio)];
    if (el.width !== w || el.height !== h) { el.width = w; el.height = h; }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const s = scene();
    drawRoll(ctx, s);
    ctx.save();
    ctx.beginPath();
    ctx.rect(KEYS, RULER, size.width - KEYS, size.height - RULER);
    ctx.clip();
    if (peaks && length) {
      const level = levelFor(peaks, peaks.sampleRate * clip.playbackRate / s.pps);
      const middle = (RULER + size.height) / 2;
      ctx.fillStyle = track.color;
      ctx.globalAlpha = 0.16;
      const last = Math.min(size.width, timeToX(s, regionEnd(clip)));
      for (let x = Math.max(KEYS, Math.floor(timeToX(s, clip.start))); x < last; x++) {
        const [a, b] = [soundAt(clip, xToTime(s, x), length), soundAt(clip, xToTime(s, x + 1), length)];
        const [lo, hi] = peakBetween(peaks, level, Math.min(a, b), Math.max(a, b));
        const reach = Math.min(1, Math.max(hi, -lo) * clip.gain) * (size.height - RULER) / 2;
        ctx.fillRect(x, middle - reach, 1, reach * 2);
      }
      ctx.globalAlpha = 1;
    }
    const rounds = clip.loopLength > 0 ? Math.ceil(clip.duration / clip.loopLength - 1e-6) : 1;
    for (let k = 0; k < rounds; k++) {
      const by = k * clip.loopLength * s.pps;
      if (timeToX(s, clip.start) + by > size.width) break;
      ctx.save();
      ctx.beginPath();
      if (rounds > 1) ctx.rect(timeToX(s, clip.start) + by, RULER, Math.min(clip.loopLength, clip.duration - k * clip.loopLength) * s.pps, size.height);
      else ctx.rect(0, RULER, size.width, size.height);
      ctx.clip();
      for (const b of shown) drawBlock(ctx, s, b, by, k > 0);
      ctx.restore();
    }
    if (box) {
      ctx.fillStyle = '#b9a5f022';
      ctx.strokeStyle = '#b9a5f0';
      ctx.fillRect(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0);
      ctx.strokeRect(box.x0 + 0.5, box.y0 + 0.5, box.x1 - box.x0, box.y1 - box.y0);
    }
    ctx.restore();
  };

  const drawBlock = (ctx: CanvasRenderingContext2D, s: Scene, b: Block, by: number, repeat: boolean) => {
    const [x0, x1] = edges(s, b).map((x) => x + by) as [number, number];
    if (x1 < KEYS || x0 > size.width || !sung) return;
    const height = Math.max(6, s.rowHeight - 2);
    const width = Math.max(3, x1 - x0 - 1);
    const y = pitchY(s, at(b)) - height / 2;
    const on = !repeat && chosen.has(b.start);
    ctx.globalAlpha = repeat ? 0.3 : 1;
    ctx.lineWidth = 1;
    if (isHeard(b)) {
      // Where it was sung.
      ctx.strokeStyle = '#b0a493';
      ctx.setLineDash([3, 3]);
      ctx.strokeRect(x0 + 0.5, pitchY(s, b.pitch + lift) - height / 2 + 0.5, width - 1, height - 1);
      ctx.setLineDash([]);
    }
    ctx.globalAlpha = repeat ? 0.25 : on ? 0.95 : isHeard(b) ? 0.85 : 0.5;
    ctx.fillStyle = on ? '#f3eadb' : track.color;
    ctx.beginPath();
    ctx.roundRect(x0, y, width, height, 3);
    ctx.fill();
    ctx.globalAlpha = repeat ? 0.3 : 1;
    if (on) { ctx.strokeStyle = '#b9a5f0'; ctx.lineWidth = 2; ctx.stroke(); }
    if (width > 40 && height >= 11) {
      ctx.fillStyle = '#171412';
      ctx.font = "500 11px 'Barlow Semi Condensed', sans-serif";
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillText(noteName(Math.round(at(b))), Math.max(x0, KEYS) + 4, y + height / 2 + 0.5);
    }
    // The pitch as it will sound, dark under light so it shows on every colour.
    ctx.beginPath();
    let down = false;
    for (let i = Math.max(0, Math.ceil(b.start / sung.hop)); i < Math.min(sung.pitch.length, b.end / sung.hop); i++) {
      const p = sung.pitch[i]!;
      if (Number.isNaN(p) || Math.abs(p - b.pitch) > 7) { down = false; continue; }
      const x = timeToX(s, songAt(clip, (i + 0.5) * sung.hop, length)) + by;
      const py = pitchY(s, at(b) + (p - b.pitch) * (1 - b.drift));
      if (down) ctx.lineTo(x, py); else ctx.moveTo(x, py);
      down = true;
    }
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#171412';
    ctx.lineWidth = 3.5;
    ctx.stroke();
    ctx.strokeStyle = '#f3eadb';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.globalAlpha = 1;
  };

  useLayoutEffect(() => {
    const el = scroller.current!;
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  // Another clip: bring its notes into view once they are found.
  const placed = useRef('');
  useLayoutEffect(() => {
    const el = scroller.current!;
    const now = `${clip.id} ${sung ? 'found' : ''}`;
    if (placed.current === now || el.clientWidth < 50) return;
    const fresh = !placed.current.startsWith(clip.id);
    placed.current = now;
    const pps = fresh ? clamp((el.clientWidth - KEYS - 24) / Math.min(clip.duration, bar * 8), 30, 600) : useRoll.getState().pps;
    if (fresh) useRoll.setState({ pps });
    const pitches = blocks.map(at).sort((a, b) => a - b);
    const middle = pitches.length ? (pitches[0]! + pitches.at(-1)!) / 2 : 60;
    requestAnimationFrame(() => {
      if (fresh) el.scrollLeft = (clip.start - from) * pps - 8;
      el.scrollTop = (127.5 - middle) * roll.rowHeight - (el.clientHeight - RULER) / 2;
    });
  }, [clip.id, size.width, sung]);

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
  }, [roll.pps]);

  useEffect(draw);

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
        zoomRoll(Math.exp(-e.deltaY * 0.0015));
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => { el.removeEventListener('wheel', onWheel); player.preview(null); };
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

  // --- The pointer --------------------------------------------------------------------------

  const point = (e: { clientX: number; clientY: number }) => {
    const frame = canvas.current!.getBoundingClientRect();
    return { x: e.clientX - frame.left, y: e.clientY - frame.top };
  };
  /** The block under a point, or near it for a finger. */
  const blockAt = (s: Scene, x: number, y: number, touch = false): Block | undefined => {
    const slack = touch ? 22 : Math.max(5, s.rowHeight / 2);
    // Repeats answer for the first round.
    const time = xToTime(s, x);
    const from = clip.loopLength > 0 && time >= clip.start + clip.loopLength && time < regionEnd(clip) ? timeToX(s, songAt(clip, soundAt(clip, time, length), length)) : x;
    const off = (b: Block) => Math.abs(pitchY(s, at(b)) - y);
    return shown.filter((b) => { const [x0, x1] = edges(s, b); return from >= x0 && from <= x1 && off(b) <= slack; }).sort((a, b) => off(a) - off(b))[0];
  };

  const letGo = () => { drag.current = null; setBox(null); setDraft([]); };
  // Another clip or take: a drag that is still going on was meant for the notes that were here.
  useLayoutEffect(() => { letGo(); steady.current = null; choose([]); }, [clip.id, clip.assetId]);

  /** How far apart the first two fingers are, and what is between them. */
  const spread = () => {
    const [a, b] = [...fingers.current.values()] as [{ x: number; y: number }, { x: number; y: number }];
    return { apart: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), x: (a.x + b.x) / 2 };
  };

  const onPointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    const { x, y } = point(e);
    const s = scene();
    const touch = e.pointerType === 'touch';
    if (touch) fingers.current.set(e.pointerId, { x, y });
    if (fingers.current.size === 2) {
      // They zoom, and what the first one began didn't happen.
      letGo();
      const two = spread();
      drag.current = { kind: 'pinch', x, y, apart: two.apart, pps: s.pps, time: xToTime(s, two.x) };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }
    if (drag.current) return;
    if (y < RULER && x >= KEYS) {
      drag.current = { kind: 'seek', x, y };
      transport.seek(snap(xToTime(s, x), rollSnap(project, e)));
    } else {
      const hit = x < KEYS ? undefined : blockAt(s, x, y, touch);
      const add = several || e.shiftKey || e.ctrlKey || e.metaKey;
      if (hit && slice) drag.current = { kind: 'cut', x, y, block: hit, time: xToTime(s, x) };
      else if (hit) {
        const had = chosen.has(hit.start);
        const next = add ? new Set([...chosen, hit.start]) : had ? chosen : new Set([hit.start]);
        choose(next);
        hear(hit);
        drag.current = { kind: 'move', x, y, grabbed: hit, picked: shown.filter((b) => next.has(b.start)), toggle: add && had };
      } else if (touch || x < KEYS) {
        // One finger moves the view, as on the timeline.
        drag.current = { kind: 'pan', x, y, left: s.scrollX, top: s.scrollY, moved: false };
      } else {
        const keep = add ? chosen : new Set<number>();
        choose(keep);
        drag.current = { kind: 'box', x, y, keep };
      }
    }
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: PointerEvent) => {
    const { x, y } = point(e);
    const s = scene();
    const d = drag.current;
    const el = scroller.current!;
    if (fingers.current.has(e.pointerId)) fingers.current.set(e.pointerId, { x, y });
    if (d?.kind === 'pinch') {
      const two = spread();
      anchor.current = { x: two.x, time: d.time };
      zoomRoll(d.pps * two.apart / d.apart / useRoll.getState().pps);
    } else if (!d) setCursor(x < KEYS ? 'default' : y < RULER ? 'pointer' : !blockAt(s, x, y) ? 'default' : slice ? 'col-resize' : 'ns-resize');
    else if (d.kind === 'seek') transport.seek(snap(xToTime(s, x), rollSnap(project, e)));
    else if (d.kind === 'pan') {
      if (Math.hypot(x - d.x, y - d.y) > 4) d.moved = true;
      if (d.moved) { el.scrollLeft = d.left - x + d.x; el.scrollTop = d.top - y + d.y; }
    } else if (d.kind === 'box') {
      const next = { x0: d.x, y0: d.y, x1: x, y1: y };
      setBox(next);
      const [left, right, top, bottom] = [Math.min(d.x, x), Math.max(d.x, x), Math.min(d.y, y), Math.max(d.y, y)];
      const inside = shown.filter((b) => { const [x0, x1] = edges(s, b); const by = pitchY(s, at(b)); return x0 < right && x1 > left && by > top - s.rowHeight / 2 && by < bottom + s.rowHeight / 2; });
      choose([...d.keep, ...inside.map((b) => b.start)]);
    } else if (d.kind === 'move') {
      if (!draft.length && Math.abs(y - d.y) < 4) return;
      if (y > size.height - 4) el.scrollTop += 8;
      else if (y < RULER + 4) el.scrollTop -= 8;
      const free = e.shiftKey || e.altKey;
      const aim = at(d.grabbed) + (yToPitch(s, y) - yToPitch(s, d.y));
      const by = (free ? Math.round(aim * 100) / 100 : nearestPitch(aim, lock)) - at(d.grabbed);
      const next = d.picked.map((b) => landing(b, lock && !free ? nearestPitch(at(b) + by, lock) : at(b) + by));
      const mine = next.find((b) => b.start === d.grabbed.start)!;
      if (mine.shift === draft.find((b) => b.start === mine.start)?.shift) return;
      setDraft(next);
      hear(mine);
    }
  };

  const onPointerUp = (e: PointerEvent) => {
    const d = drag.current;
    fingers.current.delete(e.pointerId);
    // Zoomed as far as it goes, the last one was never used.
    if (d?.kind === 'pinch') anchor.current = null;
    drag.current = null;
    setBox(null);
    if (d?.kind === 'cut') cut(d.block, d.time);
    if (d?.kind === 'pan' && !d.moved) choose([]);
    if (d?.kind === 'move' && d.toggle && !draft.length) choose([...chosen].filter((c) => c !== d.grabbed.start));
    if (d?.kind === 'move' && draft.some((b) => b.shift !== d.picked.find((p) => p.start === b.start)?.shift)) put('Move notes', draft);
    setDraft([]);
  };

  const onDoubleClick = (e: MouseEvent) => {
    const { x, y } = point(e);
    const s = scene();
    if (x >= KEYS && y >= RULER && !slice) cut(blockAt(s, x, y), xToTime(s, x));
  };

  const onKey = (e: KeyboardEvent): boolean => {
    const by = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0;
    if (e.altKey) {
      if (by) step(by / 10);
      else if (e.key === '=' || e.key === '+' || e.key === '-') useRoll.setState((s) => ({ rowHeight: clamp(s.rowHeight + (e.key === '-' ? -2 : 2), 6, 28) }));
      else return false;
      return true;
    }
    if (e.ctrlKey || e.metaKey) {
      if (e.shiftKey) return false;
      switch (e.key.toLowerCase()) {
        case 'a': choose(blocks.map((b) => b.start)); return true;
        case 'j': join(); return true;
        case '=': case '+': zoomRoll(1.25); return true;
        case '-': zoomRoll(0.8); return true;
        default: return false;
      }
    }
    if (by) { step(e.shiftKey ? by * 12 : by); return true; }
    switch (e.key) {
      // Also without a choice, or the whole clip would go.
      case 'Delete': case 'Backspace': if (picked.length) reset(); return true;
      case 'Escape': if (busy) stop(); else if (slice) usePitch.setState({ slice: false }); else if (picked.length) choose([]); else return false; return true;
      case 'ArrowLeft': case 'ArrowRight': case ',': case '.': {
        if (!shown.length) return true;
        // On a reversed clip the last block comes first.
        const order = clip.reversed ? shown.toReversed() : shown;
        const ahead = e.key === 'ArrowRight' || e.key === '.';
        const extend = several || e.shiftKey;
        const held = order.flatMap((b, i) => (chosen.has(b.start) ? [i] : []));
        // More notes join at the side the arrow points to.
        const now = extend && ahead ? held.at(-1) : held[0];
        const next = order[now === undefined ? 0 : clamp(now + (ahead ? 1 : -1), 0, order.length - 1)]!;
        choose(extend ? [...chosen, next.start] : [next.start]);
        hear(next);
        return true;
      }
      case 'q': case 'Q': toNearest(); return true;
      case 's': case 'S': {
        if (e.shiftKey) return false;
        const now = soundAt(clip, transport.position(), length);
        cut(shown.find((b) => now > b.start && now < b.end), transport.position());
        return true;
      }
      default: return false;
    }
  };

  // --- Steady -------------------------------------------------------------------------------

  /** The slider while it moves; it only becomes an edit when let go. */
  const steady = useRef<number | null>(null);
  const setSteady = (drift: number) => { steady.current = drift; setDraft(meant.map((b) => ({ ...b, drift }))); };
  const endSteady = () => {
    if (steady.current === null) return;
    const drift = steady.current;
    steady.current = null;
    setDraft([]);
    const next = meant.map((b) => ({ ...b, drift }));
    if (meant.some((b) => (blocks.find((x) => x.start === b.start)?.drift ?? 0) !== drift)) put('Steady notes', next);
    if (picked[0]) hear({ ...picked[0], drift });
  };
  const drift = steady.current ?? meant[0]?.drift ?? 0;

  const focusBlocks = () => canvas.current?.focus({ preventScroll: true });
  const one = picked.length === 1 ? picked[0]! : null;
  const cents = one ? Math.round(100 * (at(one) - Math.round(at(one)))) : 0;
  const said = one
    ? `${noteName(Math.round(at(one)))}${cents ? ` ${cents > 0 ? '+' : ''}${cents} cents` : ''}${one.shift ? `, moved ${one.shift > 0 ? 'up' : 'down'} ${+Math.abs(one.shift).toFixed(2)} st` : ''}${one.drift ? `, ${formatPercent(one.drift)} steady` : ''}`
    : picked.length ? `${plural(picked.length, 'note')} chosen` : plural(shown.length, 'note');
  const none = !shown.length;
  const message = problem || (busy ? 'Finding the notes…' : stopped ? 'Stopped before all notes were found.'
    : none ? 'No notes were found here. This works with one voice or instrument, playing one note at a time.'
    : sung!.single ? '' : 'This sounds like more than one note at a time, so these notes are a guess. One voice by itself works best.');

  return (
    <div
      className="dock-pitch"
      // The keyboard stays with the notes: otherwise Delete after pressing a tool would delete the whole clip.
      onMouseDown={(e) => {
        if (!(e.target as HTMLElement).closest('button')) return;
        e.preventDefault();
        e.stopPropagation();
        focusBlocks();
      }}
      onKeyDown={(e) => {
        if ((e.target as HTMLElement).closest('input')) { if (isClipKey(e.key)) e.stopPropagation(); return; }
        if (onKey(e)) { e.preventDefault(); e.stopPropagation(); }
      }}
    >
      <div className="dock-tools" role="toolbar" aria-label="Pitch editor">
        {switcher}
        <span className="dock-gap" />
        <IconButton icon="pointer" label="Choose and move notes" on={!slice} onClick={() => usePitch.setState({ slice: false })} />
        <IconButton icon="split" label="Slice notes where you click" on={slice} onClick={() => usePitch.setState({ slice: true })} />
        <IconButton icon="group" label="Choose several notes" on={several} onClick={() => usePitch.setState({ several: !several })} />
        <span className="dock-gap" />
        <span title={key ? `Notes you move land in ${keyName(project.key!)}` : 'Set the key of the song first'}>
          <Switch label="Snap to key" checked={!!lock} disabled={!key} onChange={(on) => usePitch.setState({ toKey: on })} />
        </span>
        <Button disabled={none} title={`Move ${picked.length ? 'the chosen notes' : 'all notes'} to the nearest note`} onClick={toNearest}>Snap to nearest note</Button>
        <label className="dock-steady" title="Flatten vibrato and slides inside the notes">
          Steady
          <input
            type="range" min={0} max={1} step={0.05} value={drift} disabled={none} aria-valuetext={formatPercent(drift)}
            onChange={(e) => setSteady(Number(e.target.value))} onPointerUp={endSteady} onKeyUp={endSteady} onBlur={endSteady}
          />
          <span className="dock-steady-value">{formatPercent(drift)}</span>
        </label>
        <Button disabled={!joins.length} title="Make one note of the chosen neighbours" onClick={join}>Join</Button>
        <Button disabled={!picked.length} title="Give the chosen notes their original sound" onClick={reset}>Reset</Button>
        <Button disabled={!clip.pitchEdits?.length} title="Give every note its original sound" onClick={() => change('Reset all notes', withoutEdits)}>Reset all</Button>
        <span className="dock-push" />
        <span className="dim dock-said" aria-hidden="true">{said}</span>
        <IconButton icon="zoomOut" label="Zoom out" shortcut="Ctrl+−" onClick={() => zoomRoll(0.8)} />
        <IconButton icon="zoomIn" label="Zoom in" shortcut="Ctrl++" onClick={() => zoomRoll(1.25)} />
      </div>
      <div className="dock-roll-view">
        <div ref={scroller} className="dock-roll-scroll" onScroll={draw}>
          <div style={{ width: KEYS + (regionEnd(clip) + bar - from) * roll.pps, minWidth: '100%', height: RULER + ROWS.length * roll.rowHeight }}>
            <canvas
              ref={canvas} className="dock-roll-canvas" style={{ width: size.width, height: size.height, cursor }} tabIndex={0} role="application"
              aria-label={`Sung notes of ${clip.name}. ${said}. Left and Right choose a note, with Shift several, Up and Down move it, with Shift an octave, with Alt 10 cents. S slices at the playhead, Delete resets.`}
              onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={(e) => { fingers.current.delete(e.pointerId); letGo(); }} onDoubleClick={onDoubleClick}
            />
          </div>
        </div>
        <div ref={playhead} className="dock-playhead" />
        {message && (
          <div className="dock-pitch-note">
            {busy && <progress aria-label={message} />}
            <span role={problem ? 'alert' : 'status'}>{message}</span>
            {busy && <Button onClick={() => { stop(); focusBlocks(); }}>Stop</Button>}
            {stopped && <Button onClick={() => { start(); focusBlocks(); }}>Find the notes</Button>}
          </div>
        )}
      </div>
      <div className="sr-only" aria-live="polite">{said}</div>
    </div>
  );
}
