/** The effects of the Looper that are played live: two fields to touch and two buttons to hold. */
import { type FocusEvent, type KeyboardEvent, type PointerEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { filterAt, gateAt, type Point, RATES } from '../../engine/looper-effects.ts';
import { clamp } from '../../model/ops.ts';
import { formatPercent } from '../format.ts';
import { handsOff, hold, letGo, useHeld, useLocks, usePads } from './play.ts';

interface Field {
  key: 'filter' | 'gate';
  name: string;
  /** Where the arrow keys begin, how far they go to the side, and how near to the edge. */
  start: Point;
  step: number;
  edge: number;
  marks: string[];
  words(at: Point): string;
  /** The same for narrow panels, where the point shows the rest. */
  short(at: Point): string;
}
const RATE_NAMES = ['1/4', '1/8', '1/8 triplet', '1/16', '1/32'];
const FILTER: Field = {
  key: 'filter', name: 'Filter', start: { x: 0.5, y: 0.2 }, step: 0.05, edge: 0, marks: ['Low-pass', 'Off', 'High-pass'],
  words(at) {
    const f = filterAt(at);
    return f ? `${f.pass === 'low' ? 'Low-pass' : 'High-pass'} ${Math.round(f.frequency)} Hz, resonance ${formatPercent(at.y)}` : 'Off in the middle';
  },
  short(at) { const f = filterAt(at); return f ? `${Math.round(f.frequency)} Hz, ${formatPercent(at.y)}` : 'Off'; },
};
const GATE: Field = {
  key: 'gate', name: 'Gate', start: { x: 0.3, y: 1 }, step: 1 / RATES.length, edge: 0.5 / RATES.length, marks: ['1/4', '1/8', '1/8T', '1/16', '1/32'],
  words(at) { const { rate, depth } = gateAt(at); return `${RATE_NAMES[RATES.indexOf(rate)]}, depth ${formatPercent(depth)}`; },
  short(at) { const { rate, depth } = gateAt(at); return `${GATE.marks[RATES.indexOf(rate)]}, ${formatPercent(depth)}`; },
};
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowDown: [0, -1], ArrowUp: [0, 1] };

function TouchField({ field: { key, name, start, step, edge, marks, words, short } }: { field: Field }) {
  const at = useHeld((s) => s[key]);
  const stays = useLocks((s) => s[key]);
  const pad = useRef<HTMLDivElement>(null), lock = useRef<HTMLButtonElement>(null);
  /** The finger or mouse on it. */
  const touch = useRef<number | null>(null);
  const set = (to: Point | null) => hold({ [key]: to });
  const follow = (e: PointerEvent) => {
    const box = pad.current!.getBoundingClientRect();
    set({ x: clamp((e.clientX - box.left) / box.width, 0, 1), y: clamp((box.bottom - e.clientY) / box.height, 0, 1) });
  };
  const end = (e: PointerEvent) => {
    if (touch.current !== e.pointerId) return;
    touch.current = null;
    if (!stays) set(null);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const arrow = ARROWS[e.key];
    if (!arrow) return;
    // The studio would move the playhead or the notes.
    e.preventDefault();
    e.stopPropagation();
    const from = at ?? start, [x, y] = arrow;
    set({ x: clamp(from.x + x * step, edge, 1 - edge), y: clamp(from.y + y * (e.shiftKey ? 0.02 : 0.1), 0, 1) });
  };
  // With the keys it is held for as long as somebody is there. On the way to Hold they still are.
  const onBlur = (e: FocusEvent) => {
    const to = e.relatedTarget;
    if (at && !stays && touch.current === null && !(to && (to === lock.current || to === pad.current))) set(null);
  };
  const shown = at ?? start, says = at ? words(at) : 'Off';
  return (
    <div className="looper-touch" onBlur={onBlur}>
      <div className="looper-touch-top">
        <span><b>{name}</b><span className="looper-long">{says}</span><span className="looper-short" aria-hidden="true">{at ? short(at) : 'Off'}</span></span>
        <button
          ref={lock} type="button" className="looper-hold" aria-pressed={stays} aria-label={`Hold ${name}`}
          onClick={() => { useLocks.setState({ [key]: !stays }); if (stays && touch.current === null) set(null); }}
        >Hold</button>
      </div>
      <div
        ref={pad} className={`looper-field${at ? ' held' : ''}`} role="slider" tabIndex={0} aria-label={name}
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(shown.x * 100)} aria-valuetext={says}
        onKeyDown={onKeyDown} onContextMenu={(e) => e.preventDefault()}
        onPointerDown={(e) => { if (e.button || touch.current !== null) return; touch.current = e.pointerId; e.currentTarget.setPointerCapture(e.pointerId); follow(e); }}
        // Once Escape has let go of it, the finger has to come again.
        onPointerMove={(e) => { if (touch.current === e.pointerId && at) follow(e); }}
        onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
      >
        <span className="looper-dot" style={{ left: `${shown.x * 100}%`, bottom: `${shown.y * 100}%` }} />
        <span className={`looper-marks ${key}`} aria-hidden="true">{marks.map((m) => <span key={m}>{m}</span>)}</span>
      </div>
    </div>
  );
}

/** Does something for as long as it is held, with a finger, the mouse, Space or Enter. */
function HoldButton({ held, onHold, children }: { held: boolean; onHold(on: boolean): void; children: ReactNode }) {
  const by = useRef<number | 'key' | null>(null);
  const begin = (who: number | 'key') => { if (by.current !== null) return; by.current = who; onHold(true); };
  const end = (who: number | 'key') => { if (by.current !== who) return; by.current = null; onHold(false); };
  const onKey = (e: KeyboardEvent) => {
    if ((e.key !== ' ' && e.key !== 'Enter') || e.ctrlKey || e.metaKey || e.altKey) return;
    // Space would play the song.
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'keyup') end('key'); else if (!e.repeat) begin('key');
  };
  return (
    <button
      type="button" className="looper-hold" aria-pressed={held} onKeyDown={onKey} onKeyUp={onKey} onBlur={() => end('key')} onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => { if (e.button) return; e.currentTarget.setPointerCapture(e.pointerId); begin(e.pointerId); }}
      onPointerUp={(e) => end(e.pointerId)} onPointerCancel={(e) => end(e.pointerId)} onLostPointerCapture={(e) => end(e.pointerId)}
      // A screen reader can only click: once to hold, once to let go.
      onClick={(e) => { if (e.detail === 0 && by.current === null) onHold(!held); }}
    >{children}</button>
  );
}

export function Effects() {
  const stutter = useHeld((s) => s.stutter), tape = useHeld((s) => s.tape);
  const records = usePads((s) => s.recording !== 'off'), leftOut = usePads((s) => s.stutterLeftOut);
  const [short, setShort] = useState(false);
  // Folded away, nobody could see what is still held, or let go of it.
  useEffect(() => {
    window.addEventListener('blur', handsOff);
    return () => { window.removeEventListener('blur', handsOff); letGo(); };
  }, []);
  return (
    <div className="looper-effects" role="group" aria-label="Effects to play live">
      <TouchField field={FILTER} />
      <TouchField field={GATE} />
      <div className="looper-holds">
        <HoldButton held={!!stutter} onHold={(on) => hold({ stutter: on ? (short ? 'sixteenthNote' : 'eighthNote') : null })}>Stutter{leftOut && <small>Not recorded</small>}</HoldButton>
        <button type="button" className="looper-hold" aria-pressed={short} aria-label="Stutter in 1/16 instead of 1/8" onClick={() => setShort(!short)}>1/16</button>
        <HoldButton held={tape} onHold={(on) => hold({ tape: on })}>Tape stop{records && <small>Not recorded</small>}</HoldButton>
      </div>
    </div>
  );
}
