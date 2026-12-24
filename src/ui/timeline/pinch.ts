/** Zoom around the pointer: Ctrl/Cmd+wheel, a trackpad pinch (which browsers report the same way), or two fingers. */
import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { clamp } from '../../model/ops.ts';
import { useView, zoomTo } from '../view.ts';

/** `drags` says whether a finger there moves something, instead of scrolling. */
export function usePinch(target: RefObject<HTMLElement | null>, drags: (at: Touch) => boolean): void {
  const latest = useRef(drags);
  latest.current = drags;
  useEffect(() => {
    const el = target.current!;
    const left = () => el.getBoundingClientRect().left;
    const onWheel = (e: WheelEvent) => {
      const v = useView.getState();
      if (e.altKey) {
        e.preventDefault();
        useView.setState({ rowScale: clamp(v.rowScale * Math.exp(-e.deltaY * 0.002), 0.5, 3) });
      } else if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const px = clamp(e.deltaY * (e.deltaMode === 1 ? 33 : 1), -80, 80);
        zoomTo(v.pps * Math.exp(-px * 0.006), e.clientX - left());
      }
    };
    let apart = 0;
    const spread = (e: TouchEvent) => Math.hypot(e.touches[0]!.clientX - e.touches[1]!.clientX, e.touches[0]!.clientY - e.touches[1]!.clientY);
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) { apart = spread(e); e.preventDefault(); return; }
      // Only on the canvas itself: buttons over it still need their click.
      if (e.target instanceof HTMLCanvasElement && latest.current(e.touches[0]!)) e.preventDefault();
    };
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 2 || !apart) return;
      e.preventDefault();
      const now = spread(e);
      zoomTo(useView.getState().pps * now / apart, (e.touches[0]!.clientX + e.touches[1]!.clientX) / 2 - left());
      apart = now;
    };
    const onTouchEnd = () => { apart = 0; };
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('touchstart', onTouchStart, { passive: false });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd);
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
    };
  }, [target]);
}
