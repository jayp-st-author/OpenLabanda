/** A zoomable picture of a sound with draggable start, end and fades. Used for audio clips and sampler pads. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent, RefObject } from 'react';
import type { Id } from '../../model/types.ts';
import type { Slope } from '../../engine/regions.ts';
import { clamp } from '../../model/ops.ts';
import { useStudio } from '../../model/store.ts';
import { useEscape } from '../escape.ts';
import { IconButton } from '../controls.tsx';
import { audio, toastError } from '../session.ts';
import { levelFor, peakBetween } from '../timeline/peaks.ts';
import { onPeaks, peaksOf } from '../timeline/peak-store.ts';
import { isClipKey, useFrame } from './shared.tsx';

export interface WaveformProps {
  assetId: Id;
  /** Seconds of sound. */
  length: number;
  color: string;
  /** Drawn height; 1 = as recorded. */
  gain?: number;
  reversed?: boolean;
  /** The part that plays, in seconds of the sound. */
  start: number;
  end: number;
  onEdge(edge: 'start' | 'end', to: number): void;
  /** In seconds of the sound, measured inward from each edge, and how open they are at a second of it. */
  fades?: { in: Slope; out: Slope; level(second: number): number; onFade(side: 'in' | 'out', seconds: number): void };
  marks?: readonly number[];
  onCommit(): void;
  /** Second of the sound being heard now, or null. */
  playhead?(): number | null;
  label: string;
}

/** Load a sound and re-render when its outline is ready. */
export function usePeaks(assetId: Id) {
  const [, redraw] = useState(0);
  useEffect(() => {
    const stop = onPeaks(() => redraw((n) => n + 1));
    // Clips of a track that plays the original render aren't loaded yet.
    if (!audio.has(assetId)) audio.load(assetId).then(() => redraw((n) => n + 1), toastError);
    return stop;
  }, [assetId]);
  return peaksOf(assetId);
}

const seconds = (v: number) => `${v.toFixed(3)} s`;

export function Waveform(props: WaveformProps) {
  const { assetId, length, color, gain = 1, reversed, start, end, fades, marks } = props;
  const peaks = usePeaks(assetId);
  const scroller = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 600, height: 120 });
  /** 1 shows the whole sound. */
  const [zoom, setZoom] = useState(1);
  const pps = (size.width * zoom) / Math.max(0.01, length);

  useLayoutEffect(() => {
    const el = scroller.current!;
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  useEffect(() => setZoom(1), [assetId]);

  const most = Math.max(1, (length * 4000) / size.width);
  const anchor = useRef<{ time: number; x: number } | null>(null);
  const zoomBy = (factor: number, x = size.width / 2) => {
    anchor.current = { x, time: (scroller.current!.scrollLeft + x) / pps };
    setZoom((z) => clamp(z * factor, 1, most));
  };
  useLayoutEffect(() => {
    if (anchor.current) scroller.current!.scrollLeft = anchor.current.time * pps - anchor.current.x;
    anchor.current = null;
  }, [pps]);
  const wheel = useRef(zoomBy);
  wheel.current = zoomBy;
  useEffect(() => {
    const el = scroller.current!;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      wheel.current(Math.exp(-e.deltaY * 0.002), e.clientX - el.getBoundingClientRect().left);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const draw = () => {
    const el = canvas.current;
    const ctx = el?.getContext('2d');
    if (!el || !ctx) return;
    const { width, height } = size;
    const ratio = window.devicePixelRatio || 1;
    if (el.width !== Math.round(width * ratio)) el.width = Math.round(width * ratio);
    if (el.height !== Math.round(height * ratio)) el.height = Math.round(height * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.fillStyle = '#171412';
    ctx.fillRect(0, 0, width, height);
    const left = scroller.current!.scrollLeft;
    const middle = height / 2;
    ctx.fillStyle = '#3a342f';
    ctx.fillRect(0, middle, width, 1);
    if (peaks) {
      const level = levelFor(peaks, peaks.sampleRate / pps);
      const scale = (middle - 6) * gain;
      for (let x = 0; x < width; x++) {
        const a = (left + x) / pps;
        const b = (left + x + 1) / pps;
        if (a > length) break;
        const [lo, hi] = reversed ? peakBetween(peaks, level, length - b, length - a) : peakBetween(peaks, level, a, b);
        const inside = b >= start && a <= end;
        const fade = fades && inside ? fades.level(a) : 1;
        const top = clamp(hi * scale * fade, 0, middle);
        const bottom = clamp(-lo * scale * fade, 0, middle);
        ctx.fillStyle = inside ? color : '#574e46';
        ctx.fillRect(x, middle - top, 1, Math.max(1, top + bottom));
      }
    }
    if (fades) {
      ctx.strokeStyle = '#f3eadb';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      const y = (level: number) => height + (1 - height) * level;
      for (const [x, { reach, low, high }, dir] of [[start, fades.in, 1], [end, fades.out, -1]] as const) {
        if (reach > 0) { ctx.moveTo(x * pps - left, y(low)); ctx.lineTo((x + reach * dir) * pps - left, y(high)); }
      }
      ctx.stroke();
    }
    ctx.fillStyle = '#f3eadb';
    for (const t of marks ?? []) ctx.fillRect(Math.round(t * pps - left), 0, 1, height);
  };
  useEffect(draw);

  useFrame(() => {
    const el = playhead.current!;
    const at = props.playhead?.() ?? null;
    el.style.visibility = at === null ? 'hidden' : 'visible';
    if (at !== null) el.style.transform = `translateX(${(at * pps).toFixed(1)}px)`;
  });

  const edge = { pps, length, scroller, onCommit: props.onCommit };
  return (
    <div className="dock-wave">
      <div ref={scroller} className="dock-wave-scroll" onScroll={draw}>
        <div className="dock-wave-size" style={{ width: length * pps }}>
          <canvas ref={canvas} style={{ width: size.width, height: size.height }} role="img" aria-label={`${props.label}, ${seconds(length)} long`} />
          <Handle {...edge} name="Start" kind="start" at={start} min={0} max={end} onMove={(v) => props.onEdge('start', v)} />
          <Handle {...edge} name="End" kind="end" at={end} min={start} max={length} onMove={(v) => props.onEdge('end', v)} />
          {fades && (
            <>
              <Handle
                {...edge} name="Fade in" kind="fade-in" at={start + fades.in.reach} min={start} max={end - fades.out.reach}
                says={seconds(fades.in.reach)} onMove={(v) => fades.onFade('in', v - start)}
              />
              <Handle
                {...edge} name="Fade out" kind="fade-out" at={end - fades.out.reach} min={start + fades.in.reach} max={end}
                says={seconds(fades.out.reach)} onMove={(v) => fades.onFade('out', end - v)}
              />
            </>
          )}
          <div ref={playhead} className="dock-playhead" />
        </div>
      </div>
      <div className="dock-wave-zoom">
        <IconButton small icon="zoomOut" label="Zoom out" disabled={zoom <= 1} onClick={() => zoomBy(0.6)} />
        <IconButton small icon="zoomIn" label="Zoom in" onClick={() => zoomBy(1.6)} />
      </div>
      {!peaks && <p className="dock-wave-wait dim">Loading sound…</p>}
    </div>
  );
}

function Handle({ name, kind, at, min, max, says, pps, scroller, length, onMove, onCommit }: {
  name: string; kind: 'start' | 'end' | 'fade-in' | 'fade-out'; at: number; min: number; max: number; says?: string; pps: number;
  length: number; scroller: RefObject<HTMLDivElement | null>; onMove(to: number): void; onCommit(): void;
}) {
  const grab = useRef<{ offset: number; key: string | null } | null>(null);
  const drop = () => { const drag = grab.current; grab.current = null; return drag; };
  const finish = () => { if (drop()) onCommit(); };
  useEscape(() => {
    const drag = drop();
    if (drag?.key) useStudio.getState().cancelGesture(drag.key);
    return !!drag;
  });
  const timeAt = (e: PointerEvent) => (e.clientX - scroller.current!.getBoundingClientRect().left + scroller.current!.scrollLeft) / pps;
  const move = (to: number) => onMove(clamp(to, min, max));
  return (
    <div
      className={`dock-handle dock-handle-${kind}`} style={{ left: clamp(at, 0, length) * pps }} role="slider" tabIndex={0} title={name}
      aria-label={name} aria-valuemin={min} aria-valuemax={max} aria-valuenow={at} aria-valuetext={says ?? seconds(at)}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        onCommit();
        grab.current = { offset: at - timeAt(e), key: null };
      }}
      onPointerMove={(e) => {
        const drag = grab.current;
        if (!drag) return;
        const { project } = useStudio.getState();
        move(timeAt(e) + drag.offset);
        const now = useStudio.getState();
        if (now.project !== project) drag.key = now.mergeKey;
      }}
      onPointerUp={finish}
      onPointerCancel={finish}
      onKeyDown={(e: KeyboardEvent) => {
        if (!isClipKey(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') move(at + (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 1 : 10) / Math.max(pps, 1));
      }}
      onKeyUp={(e) => { if (e.key.startsWith('Arrow')) onCommit(); }}
    />
  );
}
