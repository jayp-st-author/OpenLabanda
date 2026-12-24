/** The arithmetic behind knobs and faders: feel curves, keyboard steps, and reading typed values. */
import { clamp } from '../model/ops.ts';

/** `gain` spreads linear gain like a mixing desk: most of the travel around 0 dB. Needs min = 0. */
export type Curve = 'linear' | 'log' | 'gain';

export interface Range { min: number; max: number; curve?: Curve }

export function toPosition(v: number, { min, max, curve = 'linear' }: Range): number {
  if (max === min) return 0;
  const x = clamp(v, min, max);
  // A time knob that reaches zero still needs fine control of the first few milliseconds.
  if (curve === 'log' && min === 0) return Math.log1p(x * 1000) / Math.log1p(max * 1000);
  if (curve === 'log' && min > 0) return Math.log(x / min) / Math.log(max / min);
  if (curve === 'gain') return Math.cbrt(x / max);
  return (x - min) / (max - min);
}

export function fromPosition(position: number, { min, max, curve = 'linear' }: Range): number {
  const x = clamp(position, 0, 1);
  if (curve === 'log' && min === 0) return Math.min(max, Math.expm1(x * Math.log1p(max * 1000)) / 1000);
  if (curve === 'log' && min > 0) return clamp(min * (max / min) ** x, min, max);
  if (curve === 'gain') return max * x ** 3;
  return min + (max - min) * x;
}

/** Reads what we write and what people type: "1.2 kHz", "250 ms", "30 L", "-∞ dB", "Centre", "1,5". */
export function readNumber(text: string): number | null {
  const s = text.trim().replace('−', '-').replace(/(\d),(\d)/, '$1.$2');
  if (/^cent(er|re)$|^c$/i.test(s)) return 0;
  if (/^[-+]?(∞|inf)/i.test(s)) return s.startsWith('-') ? -Infinity : Infinity;
  const m = /^([LR])?\s*([-+]?(?:\d+\.?\d*|\.\d+))\s*(.*)$/i.exec(s);
  if (!m) return null;
  let n = Number(m[2]);
  const unit = m[3]!.toLowerCase();
  if (/^k/.test(unit)) n *= 1000;
  if (/^ms\b/.test(unit)) n /= 1000;
  if (/^l(eft)?$/.test(unit) || m[1]?.toUpperCase() === 'L') n = -Math.abs(n);
  return n;
}

/**
 * The value whose `format` reads as the typed text. Formats only go one way, but they never decrease,
 * so the answer is found by halving; the middle of all values that read the same is the best guess.
 */
export function valueFromText(text: string, range: Range, format: (v: number) => string, current: number): number | null {
  const bare = /^[-+−]?[\d.,]+$/.test(text.trim());
  const want = readNumber(bare && /\bms$/.test(format(current)) ? `${text} ms` : text);
  if (want === null) return null;
  const read = (p: number) => readNumber(format(fromPosition(p, range)));
  if (read(0.5) === null) return clamp(want, range.min, range.max);
  const edge = (below: (n: number) => boolean) => {
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (below(read(mid) ?? 0)) lo = mid; else hi = mid;
    }
    return hi;
  };
  const from = edge((n) => n < want);
  const to = edge((n) => n <= want);
  const guess = from < 1e-9 ? range.min : to > 1 - 1e-9 && from > 1 - 1e-9 ? range.max : fromPosition((from + to) / 2, range);
  // Typed in the value's own unit: use it exactly.
  return want >= range.min && want <= range.max && format(want) === format(guess) ? want : guess;
}

/** Position after a key press, or null when the key means nothing here. */
export function keyStep(key: string, position: number, fine: boolean): number | null {
  const step = fine ? 0.002 : 0.02;
  switch (key) {
    case 'ArrowUp': case 'ArrowRight': return clamp(position + step, 0, 1);
    case 'ArrowDown': case 'ArrowLeft': return clamp(position - step, 0, 1);
    case 'PageUp': return clamp(position + 0.1, 0, 1);
    case 'PageDown': return clamp(position - 0.1, 0, 1);
    case 'Home': return 0;
    case 'End': return 1;
    default: return null;
  }
}
