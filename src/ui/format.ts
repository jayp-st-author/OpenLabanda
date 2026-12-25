/** How numbers read on screen. */
import type { Project } from '../model/types.ts';
import { barLength } from '../model/ops.ts';

export const toDb = (gain: number): number => 20 * Math.log10(gain);
export const fromDb = (db: number): number => 10 ** (db / 20);

export function formatDb(gain: number): string {
  if (gain < 0.00005) return '-∞ dB';
  const db = toDb(gain);
  const text = Math.abs(db) < 0.05 ? '0.0' : db.toFixed(1);
  return `${text} dB`;
}

/** "+1.5", "-0.3" or "0.0", for differences. */
export function signed(n: number): string {
  const r = Number(n.toFixed(1)) || 0;
  return `${r > 0 ? '+' : ''}${r.toFixed(1)}`;
}

export function formatPan(pan: number): string {
  const n = Math.round(Math.abs(pan) * 100);
  return n === 0 ? 'Centre' : `${n} ${pan < 0 ? 'L' : 'R'}`;
}

export const formatPercent = (v: number): string => `${Math.round(v * 100)} %`;

/** Length of one beat as the time signature counts it: an eighth in 6/8. */
export const countLength = (p: Project): number => barLength(p) / p.timeSignature[0];

/** "12.3.50": bar, beat, hundredths of a beat, all as musicians count them. */
export function formatBars(seconds: number, p: Project): string {
  const beats = seconds / countLength(p) + 1e-6;
  const per = p.timeSignature[0];
  const whole = Math.floor(beats);
  return `${Math.floor(whole / per) + 1}.${(whole % per) + 1}.${String(Math.floor((beats - whole) * 100)).padStart(2, '0')}`;
}

export function formatTime(seconds: number, decimals = 1): string {
  const f = 10 ** decimals;
  const t = Math.floor(Math.max(0, seconds) * f + 1e-6);
  const whole = Math.floor(t / f);
  const tail = decimals ? `.${String(t % f).padStart(decimals, '0')}` : '';
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}${tail}`;
}

export const formatSize = (bytes: number): string => (
  bytes < 1e6 ? 'less than 1 MB' : bytes < 1e9 ? `${Math.round(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(1)} GB`
);

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** The time of day for today, and otherwise the day. */
export function formatClock(when: number, now = Date.now()): string {
  const date = new Date(when);
  return date.toDateString() === new Date(now).toDateString()
    ? date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function formatWhen(when: number | string | Date, now = Date.now()): string {
  const date = new Date(when);
  const minutes = Math.round((now - date.getTime()) / 60_000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${plural(minutes, 'minute')} ago`;
  if (minutes < 60 * 24) return `${plural(Math.round(minutes / 60), 'hour')} ago`;
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}
