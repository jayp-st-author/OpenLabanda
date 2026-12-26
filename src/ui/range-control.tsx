/** Knob and Fader: one behaviour (drag, wheel, arrows, typing, reset), two drawings. */
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent, ReactNode, RefObject } from 'react';
import { clamp } from '../model/ops.ts';
import { useStudio } from '../model/store.ts';
import { useEscape } from './escape.ts';
import { type Curve, fromPosition, keyStep, toPosition, valueFromText } from './range.ts';

export interface RangeProps {
  label: string;
  value: number;
  min: number;
  max: number;
  defaultValue: number;
  curve?: Curve;
  /** What the value reads as, with its unit. */
  format(v: number): string;
  onChange(v: number): void;
  /** The gesture ended. Defaults to nothing; pass `endGesture` so the next drag is its own undo step. */
  onCommit?(): void;
  disabled?: boolean;
  /** What it is to a MIDI controller; see midi-map.ts. */
  midi?: string;
}

/** When the wheel last moved something else; a scroll passing over a knob must not turn it. */
let scrolledAt = 0;
if (typeof window !== 'undefined') {
  window.addEventListener('wheel', (e) => { if (!e.defaultPrevented) scrolledAt = e.timeStamp; }, { passive: true });
}

function useRange(props: RangeProps, travel: () => number, axis: 'x' | 'y') {
  const latest = useRef(props);
  latest.current = props;
  const ref = useRef<HTMLDivElement>(null);
  /** `from` is the value before it, null until it moves. `key` is that of its edits, for controls that change the song. */
  const drag = useRef<{ at: number; position: number; from: number | null; key: string | null } | null>(null);
  const wheel = useRef(0);
  const [typing, setTyping] = useState<string | null>(null);

  const setPosition = (position: number) => {
    const p = latest.current;
    p.onChange(fromPosition(position, p));
  };
  const reset = () => { latest.current.onChange(latest.current.defaultValue); latest.current.onCommit?.(); };

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const p = latest.current;
      if (p.disabled || e.ctrlKey || e.metaKey || e.timeStamp - scrolledAt < 300) return;
      e.preventDefault();
      const delta = -(e.deltaY || -e.deltaX) * (e.deltaMode === 1 ? 33 : 1);
      setPosition(clamp(toPosition(p.value, p) + delta * (e.shiftKey ? 0.00002 : 0.0002), 0, 1));
      clearTimeout(wheel.current);
      wheel.current = window.setTimeout(() => latest.current.onCommit?.(), 400);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => { el.removeEventListener('wheel', onWheel); clearTimeout(wheel.current); };
  }, []);

  const at = (e: PointerEvent) => (axis === 'x' ? e.clientX : -e.clientY);
  const end = () => { if (drag.current) { drag.current = null; latest.current.onCommit?.(); } };
  useEscape(() => {
    const d = drag.current;
    drag.current = null;
    if (!d) return false;
    if (d.from !== null) {
      // First for what isn't in the song, such as the volume of the metronome.
      latest.current.onChange(d.from);
      if (d.key) useStudio.getState().cancelGesture(d.key);
      latest.current.onCommit?.();
    }
    return true;
  });
  /** Delete never means the chosen clip while a control has the focus, also when the control is locked. */
  const swallow = (e: KeyboardEvent) => { e.preventDefault(); e.stopPropagation(); };
  const isDelete = (e: KeyboardEvent) => e.key === 'Delete' || e.key === 'Backspace';
  const handlers = props.disabled ? { onKeyDown: (e: KeyboardEvent) => { if (isDelete(e)) swallow(e); } } : {
    onPointerDown(e: PointerEvent<HTMLDivElement>) {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      // What the wheel just did is a step of its own.
      clearTimeout(wheel.current);
      props.onCommit?.();
      drag.current = { at: at(e), position: toPosition(props.value, props), from: null, key: null };
    },
    onPointerMove(e: PointerEvent) {
      const d = drag.current;
      if (!d || at(e) === d.at) return;
      d.position += (at(e) - d.at) / travel() * (e.shiftKey ? 0.1 : 1);
      d.at = at(e);
      d.from ??= latest.current.value;
      const { project } = useStudio.getState();
      setPosition(d.position);
      const now = useStudio.getState();
      if (now.project !== project) d.key = now.mergeKey;
    },
    onPointerUp: end,
    onPointerCancel: end,
    onDoubleClick: reset,
    onKeyDown(e: KeyboardEvent) {
      if (e.ctrlKey || e.metaKey || e.altKey) { if (isDelete(e)) swallow(e); return; }
      const next = keyStep(e.key, toPosition(props.value, props), e.shiftKey);
      if (next !== null) setPosition(next);
      else if (e.key === 'Backspace') reset();
      else if (/^[-\d.]$/.test(e.key)) setTyping(e.key);
      else if (e.key === 'Enter') setTyping('');
      else if (!isDelete(e)) return;
      swallow(e);
    },
    onKeyUp(e: KeyboardEvent) {
      if (keyStep(e.key, 0, false) !== null) latest.current.onCommit?.();
    },
  };

  const field = typing === null ? null : (
    <input
      className="ctl-type num" aria-label={`${props.label}, type a value`} defaultValue={typing || props.format(props.value)} autoFocus
      onFocus={(e) => { if (typing) e.target.setSelectionRange(typing.length, typing.length); else e.target.select(); }}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          const v = valueFromText(e.currentTarget.value, props, props.format, props.value);
          if (v !== null) { props.onChange(v); props.onCommit?.(); }
        }
        if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); setTyping(null); ref.current?.focus(); }
      }}
      onBlur={() => setTyping(null)}
    />
  );
  const aria = {
    'data-midi': props.midi, role: 'slider', tabIndex: props.disabled ? -1 : 0, 'aria-label': props.label, 'aria-disabled': props.disabled || undefined,
    'aria-valuemin': props.min, 'aria-valuemax': props.max, 'aria-valuenow': props.value, 'aria-valuetext': props.format(props.value),
  };
  return { ref, field, attributes: { ...aria, ...handlers }, openField: () => { if (!props.disabled) setTyping(''); } };
}

/** The value under a control; clicking it lets you type. */
const ValueText = ({ children, open }: { children: ReactNode; open(): void }) => (
  <span className="ctl-value" onClick={open} aria-hidden="true">{children}</span>
);

const arc = (from: number, to: number, r: number): string => {
  const point = (p: number) => {
    const a = (p * 270 - 225) * Math.PI / 180;
    return `${(18 + r * Math.cos(a)).toFixed(2)} ${(18 + r * Math.sin(a)).toFixed(2)}`;
  };
  return `M${point(from)}A${r} ${r} 0 ${to - from > 2 / 3 ? 1 : 0} 1 ${point(to)}`;
};

/** `bare` leaves out the written label and value, for tight places where a tooltip says it. */
export function Knob({ size = 36, bare, ...props }: RangeProps & { size?: number; bare?: boolean }) {
  const { ref, field, attributes, openField } = useRange(props, () => 160, 'y');
  const position = toPosition(props.value, props);
  const middle = props.min < 0 && props.max > 0 ? toPosition(0, props) : 0;
  const angle = position * 270 - 135;
  return (
    <div className={`ctl-knob${bare ? ' bare' : ''}`} style={{ opacity: props.disabled ? 0.45 : 1 }}>
      <div ref={ref} className="ctl-knob-dial" title={bare ? `${props.label}: ${props.format(props.value)}` : undefined} {...attributes}>
        <svg width={size} height={size} viewBox="0 0 36 36" aria-hidden="true">
          <path d={arc(0, 1, 15)} fill="none" stroke="#574e46" strokeWidth={3} strokeLinecap="round" />
          {Math.abs(position - middle) > 0.001 && (
            <path d={arc(Math.min(position, middle), Math.max(position, middle), 15)} fill="none" stroke="var(--text)" strokeWidth={3} strokeLinecap="round" />
          )}
          <circle cx={18} cy={18} r={10} fill="#3d3630" />
          <path d="M18 9.500v5" stroke="var(--text)" strokeWidth={2.500} strokeLinecap="round" transform={`rotate(${angle} 18 18)`} />
        </svg>
      </div>
      {!bare && <ValueText open={openField}>{props.format(props.value)}</ValueText>}
      {!bare && <span className="ctl-knob-label" aria-hidden="true">{props.label}</span>}
      {field}
    </div>
  );
}

export function Fader({ vertical, showValue, ...props }: RangeProps & { vertical?: boolean; showValue?: boolean }) {
  const track = (el: RefObject<HTMLDivElement | null>) => (vertical ? el.current?.clientHeight : el.current?.clientWidth) || 120;
  const range = useRange(props, () => track(range.ref), vertical ? 'y' : 'x');
  const at = `${toPosition(props.value, props) * 100}%`;
  const zero = `${toPosition(props.defaultValue, props) * 100}%`;
  return (
    <>
      <div ref={range.ref} className={`ctl-fader${vertical ? ' vertical' : ''}`} {...range.attributes}>
        <div className="ctl-fader-zero" style={vertical ? { bottom: zero, left: 2, right: 2, height: 1 } : { left: zero, top: 3, bottom: 3, width: 1 }} />
        <div className="ctl-fader-track"><div className="ctl-fader-fill" style={vertical ? { height: at } : { width: at }} /></div>
        <div className="ctl-fader-thumb" style={vertical ? { bottom: at } : { left: at }} />
        {range.field}
      </div>
      {showValue && <ValueText open={range.openField}>{props.format(props.value)}</ValueText>}
    </>
  );
}
