/** Redraw canvases at most once per frame, whenever something they show has changed. */
import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { shallow } from 'zustand/shallow';
import { type StudioState, useStudio } from '../../model/store.ts';
import { useTransportState, useView } from '../session.ts';
import { onPeaks } from './peak-store.ts';
import { usePoints } from './points.ts';

/** A fader changes no pixels on the phone timeline unless its automation is visible. */
function changed(now: StudioState, old: StudioState): boolean {
  const v = useView.getState();
  if (v.size !== 'phone' || v.automation) return true;
  if (now.selection.trackId !== old.selection.trackId || !shallow(now.selection.regionIds, old.selection.regionIds)) return true;
  if (now.project === old.project) return false;
  const { tracks, ...song } = now.project;
  const { tracks: before, ...previous } = old.project;
  return !shallow(song, previous) || tracks.length !== before.length || tracks.some((t, i) => {
    const was = before[i]!;
    return t !== was && !shallow(t, { ...was, volume: t.volume, pan: t.pan });
  });
}

export function useRedraw(canvas: RefObject<HTMLCanvasElement | null>, paint: (ctx: CanvasRenderingContext2D, width: number, height: number) => void): () => void {
  const latest = useRef(paint);
  latest.current = paint;
  const handle = useRef(0);
  const draw = useRef(() => {
    handle.current ||= requestAnimationFrame(() => {
      handle.current = 0;
      const el = canvas.current;
      const ctx = el?.getContext('2d', { alpha: false });
      if (!el || !ctx) return;
      const [w, h] = [el.clientWidth, el.clientHeight];
      const ratio = window.devicePixelRatio || 1;
      if (el.width !== Math.round(w * ratio) || el.height !== Math.round(h * ratio)) {
        el.width = Math.round(w * ratio);
        el.height = Math.round(h * ratio);
      }
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      latest.current(ctx, w, h);
    });
  }).current;
  useEffect(() => {
    const size = new ResizeObserver(draw);
    size.observe(canvas.current!);
    const off = [useStudio.subscribe((now, old) => { if (changed(now, old)) draw(); }), useView.subscribe(draw), usePoints.subscribe(draw), useTransportState.subscribe(draw), onPeaks(draw)];
    void document.fonts.ready.then(draw);
    draw();
    return () => { size.disconnect(); for (const stop of off) stop(); cancelAnimationFrame(handle.current); handle.current = 0; };
  }, [canvas, draw]);
  return draw;
}
