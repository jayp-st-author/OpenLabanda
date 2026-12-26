/** Buttons, switches, choices, typed numbers and the meter. */
import { useEffect, useRef, useState } from 'react';
import type { ComponentProps, KeyboardEvent, MouseEvent, ReactNode } from 'react';
import { clamp } from '../model/ops.ts';
import { toDb } from './format.ts';
import { onFrame } from './frame.ts';
import { Icon, type IconName } from './icons.tsx';
import { Tooltip } from './overlays.tsx';
import { readNumber } from './range.ts';

type NativeButton = Omit<ComponentProps<'button'>, 'children'>;

export function Button({ children, icon, primary, danger, large, className = '', ...rest }: NativeButton & {
  children: ReactNode; icon?: IconName; primary?: boolean; danger?: boolean; large?: boolean;
}) {
  const look = [className, primary && 'primary', danger && 'danger', large && 'large'].filter(Boolean).join(' ');
  return <button type="button" className={`ctl-button ${look}`} {...rest}>{icon && <Icon name={icon} />}{children}</button>;
}

/** `on` makes it a toggle and lights it. `label` is its name and its tooltip. */
export function IconButton({ icon, label, shortcut, on, rec, small, className = '', onClick, ...rest }: Omit<NativeButton, 'onClick'> & {
  icon: IconName; label: string; shortcut?: string; on?: boolean; rec?: boolean; small?: boolean; onClick?(e: MouseEvent<HTMLButtonElement>): void;
}) {
  const look = [className, on && 'on', rec && 'rec', small && 'small'].filter(Boolean).join(' ');
  return (
    <Tooltip text={label} shortcut={shortcut}>
      <button type="button" className={`ctl-icon ${look}`} aria-label={label} aria-pressed={on} onClick={onClick} {...rest}>
        <Icon name={icon} />
      </button>
    </Tooltip>
  );
}

/** Arrow keys in a group of choices: the choice and the focus move together, past what can't be chosen. */
export function radioArrow(e: KeyboardEvent, select: (index: number) => void): void {
  const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
  if (!by) return;
  const radios = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  const from = radios.indexOf(e.target as HTMLButtonElement);
  if (from < 0) return;
  for (let step = 1; step < radios.length; step++) {
    const next = (from + by * step + radios.length) % radios.length;
    const radio = radios[next]!;
    if (radio.disabled) continue;
    e.preventDefault();
    e.stopPropagation();
    select(next);
    radio.focus();
    return;
  }
}

export function Switch({ label, checked, onChange, disabled }: { label: ReactNode; checked: boolean; onChange(on: boolean): void; disabled?: boolean }) {
  return (
    <button type="button" role="switch" className="ctl-switch" aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)}>
      <span className="ctl-switch-box" />{label}
    </button>
  );
}

/** `onDone` runs after a choice with the mouse, and on Enter; not while the arrow keys step through the choices. */
export function Select<T extends string>({ label, value, options, onChange, onDone, hideLabel, disabled }: {
  label: string; value: T; options: readonly { value: T; label: string }[]; onChange(value: T): void; onDone?(): void; hideLabel?: boolean; disabled?: boolean;
}) {
  const byKey = useRef(false);
  const select = (
    <select
      className="ctl-select" aria-label={label} value={value} disabled={disabled}
      onPointerDown={() => { byKey.current = false; }}
      onKeyDown={(e) => {
        byKey.current = true;
        if (e.key === 'Enter' && onDone) { e.preventDefault(); e.stopPropagation(); onDone(); }
      }}
      onChange={(e) => {
        // Chosen with the mouse: hand the keyboard back to the studio, so Space plays.
        const byMouse = !byKey.current && !e.target.matches(':focus-visible');
        if (byMouse) e.target.blur();
        onChange(e.target.value as T);
        if (byMouse) onDone?.();
      }}
    >
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
  return hideLabel ? select : <label className="ctl-field"><span>{label}</span>{select}</label>;
}

/**
 * A number you type. Takes effect on Enter or when you leave it, also when it is the one already shown: that may be
 * rounded, or stand for several different ones. Up and Down step it. `onDone` runs after Enter.
 */
export function NumberField({ label, value, min, max, step = 1, digits = 2, unit, onChange, onDone, hideLabel, width = 72 }: {
  label: string; value: number; min: number; max: number; step?: number; digits?: number; unit?: string;
  onChange(v: number): void; onDone?(): void; hideLabel?: boolean; width?: number;
}) {
  const shown = `${Number(value.toFixed(digits))}${unit ? ` ${unit}` : ''}`;
  const [text, setText] = useState<string | null>(null);
  const typed = () => {
    if (text === null) return;
    setText(null);
    const v = readNumber(text);
    if (v !== null) onChange(clamp(v, min, max));
  };
  const input = (
    <input
      className="ctl-input num" aria-label={label} inputMode="decimal" style={{ width }} value={text ?? shown}
      role="spinbutton" aria-valuenow={value} aria-valuemin={min} aria-valuemax={max} aria-valuetext={shown}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setText(e.target.value)}
      onBlur={typed}
      onKeyDown={(e) => {
        // Leaving the field applies what was typed.
        if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); onDone?.(); }
        if (e.key === 'Escape') { setText(null); e.stopPropagation(); }
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          const from = text === null ? value : readNumber(text) ?? value;
          const next = clamp(from + (e.key === 'ArrowUp' ? step : -step) * (e.shiftKey ? 0.1 : 1), min, max);
          setText(null);
          if (next !== value) onChange(next);
        }
      }}
    />
  );
  return hideLabel ? input : <label className="ctl-field"><span>{label}</span>{input}</label>;
}

/** -60 dB..0 dB on the meter's length. */
const meterPosition = (gain: number) => (gain > 0.001 ? clamp((toDb(gain) + 60) / 60, 0, 1) : 0);

/** Live level. `read` is called on every frame and must be cheap. */
export function Meter({ read, vertical, label }: { read(): { peak: number; rms: number }; vertical?: boolean; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const latest = useRef(read);
  latest.current = read;
  useEffect(() => {
    const el = box.current!;
    const [peakBar, rmsBar] = el.children as unknown as [HTMLElement, HTMLElement];
    const scale = vertical ? 'scaleY' : 'scaleX';
    let held = 0;
    let clippedAt = -Infinity;
    let shown = '';
    return onFrame((now) => {
      const { peak, rms } = latest.current();
      held = Math.max(meterPosition(peak), held - 0.012);
      if (held < 0) held = 0;
      if (peak > 1) clippedAt = now;
      const next = `${held.toFixed(3)} ${meterPosition(rms).toFixed(3)}`;
      if (next !== shown) {
        shown = next;
        const [a, b] = next.split(' ');
        peakBar.style.transform = `${scale}(${a})`;
        rmsBar.style.transform = `${scale}(${b})`;
      }
      el.classList.toggle('clip', now - clippedAt < 1500);
    });
  }, [vertical]);
  return (
    <div ref={box} className={`ctl-meter${vertical ? ' vertical' : ''}`} role="img" aria-label={label}>
      <div className="ctl-meter-peak" /><div className="ctl-meter-rms" />
    </div>
  );
}

export function Progress({ value, label }: { value: number; label: string }) {
  const percent = Math.round(clamp(value, 0, 1) * 100);
  return (
    <div className="ctl-progress" role="progressbar" aria-label={label} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
      <div style={{ width: `${percent}%` }} />
    </div>
  );
}
