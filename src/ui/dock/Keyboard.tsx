/** A playable piano keyboard. Slide over the keys with the mouse, or hold Enter on a focused one. */
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import type { Id } from '../../model/types.ts';
import { clamp } from '../../model/ops.ts';
import { IconButton } from '../controls.tsx';
import { lift, press } from '../play.ts';
import { onLiveNote } from '../session.ts';
import { isBlackKey, noteName } from './music.ts';

const WHITE = 26;

export function Keyboard({ trackId }: { trackId: Id }) {
  const box = useRef<HTMLDivElement>(null);
  const [low, setLow] = useState(48);
  const [octaves, setOctaves] = useState(3);
  const [focused, setFocused] = useState(60);
  const playing = useRef<number | null>(null);

  useEffect(() => {
    const el = box.current!;
    const watch = new ResizeObserver(() => setOctaves(clamp(Math.floor(el.clientWidth / (WHITE * 7)), 1, 7)));
    watch.observe(el);
    const light = (pitch: number, on: boolean) => el.querySelector(`[data-key="${pitch}"]`)?.classList.toggle('dock-lit', on);
    const stop = onLiveNote((n) => { if (n.trackId === trackId) light(n.pitch, n.on); });
    return () => { watch.disconnect(); stop(); };
  }, [trackId]);

  const play = (pitch: number | null, velocity = 0.8) => {
    if (playing.current === pitch) return;
    if (playing.current !== null) lift('screen', playing.current);
    playing.current = pitch;
    if (pitch !== null) press('screen', trackId, pitch, velocity);
  };
  useEffect(() => () => play(null), [trackId]);

  const under = (e: PointerEvent) => {
    const key = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-key]');
    if (!key || !box.current!.contains(key)) return null;
    const area = key.getBoundingClientRect();
    // Lower on the key plays louder.
    return { pitch: Number(key.dataset.key), velocity: 0.45 + 0.55 * clamp((e.clientY - area.top) / area.height, 0, 1) };
  };
  const from = clamp(low, 0, 120);
  const count = Math.min(octaves * 12 + 1, 128 - from);
  const pitches = Array.from({ length: count }, (_, i) => from + i);
  const whites = pitches.filter((p) => !isBlackKey(p));
  const stop = pitches.includes(focused) ? focused : from;

  const onKeyDown = (e: KeyboardEvent) => {
    const by = { ArrowRight: 1, ArrowLeft: -1, ArrowUp: 12, ArrowDown: -12 }[e.key];
    if (by !== undefined && !e.ctrlKey && !e.altKey) {
      const next = clamp(stop + by, 0, 127);
      if (next < from) setLow(from - 12);
      if (next >= from + count) setLow(from + 12);
      setFocused(next);
      requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(`[data-key="${next}"]`)?.focus());
    } else if (e.key === 'Enter' || e.key === ' ') { if (!e.repeat) play(stop); } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div className="dock-keyboard">
      <IconButton icon="minus" label="Octave down" disabled={from === 0} onClick={() => setLow(from - 12)} />
      <div
        ref={box} className="dock-keys" role="group" aria-label="Keyboard. Arrow keys choose a key, hold Enter to play it."
        onMouseDown={(e) => e.preventDefault()}
        onPointerDown={(e) => { const hit = e.button === 0 && under(e); if (hit) { e.currentTarget.setPointerCapture(e.pointerId); play(hit.pitch, hit.velocity); } }}
        onPointerMove={(e) => { if (playing.current !== null && e.buttons) { const hit = under(e); play(hit?.pitch ?? null, hit?.velocity); } }}
        onPointerUp={() => play(null)} onPointerCancel={() => play(null)}
        onKeyDown={onKeyDown} onKeyUp={(e) => { if (e.key === 'Enter' || e.key === ' ') play(null); }} onBlur={() => play(null)}
      >
        {pitches.map((p) => {
          const black = isBlackKey(p);
          const before = whites.filter((w) => w < p).length;
          const width = 100 / whites.length;
          return (
            <button
              key={p} type="button" data-key={p} tabIndex={p === stop ? 0 : -1} aria-label={noteName(p)} className={black ? 'black' : 'white'}
              style={{ left: `${(before - (black ? 0.3 : 0)) * width}%`, width: `${width * (black ? 0.6 : 1)}%` }}
            >
              {p % 12 === 0 && noteName(p)}
            </button>
          );
        })}
      </div>
      <IconButton icon="plus" label="Octave up" disabled={from + count >= 127} onClick={() => setLow(Math.min(from + 12, 120))} />
    </div>
  );
}
