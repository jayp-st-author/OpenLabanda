/** Pictures for effects that have one: equaliser curves with points to drag, and compressor curves. */
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { Id, ParamValue } from '../../model/types.ts';
import { clamp } from '../../model/ops.ts';
import { useStudio } from '../../model/store.ts';
import { useEscape } from '../escape.ts';
import type { EffectDef, NumberParam } from '../../effects/types.ts';
import { onFrame, player, useTransportState } from '../session.ts';
import { type Handle, eqPicture, freqToX, levelCurve, response, xToFreq } from './curves.ts';
import { isClipKey } from './shared.tsx';

export type SetParams = (label: string, values: Record<string, ParamValue>) => void;

const W = 320;
const H = 132;
const FREQS = [50, 100, 200, 500, 1000, 2000, 5000, 10000];
const hz = (f: number) => (f >= 1000 ? `${Number((f / 1000).toFixed(f < 10000 ? 2 : 1))} kHz` : `${Math.round(f)} Hz`);

/** Closed SVG path under the live frequency spectrum, or empty when silent. */
export function spectrumPath(bins: Float32Array, sampleRate: number): string {
  if (!bins.length || !(sampleRate > 0)) return '';
  const nyquist = sampleRate / 2;
  const floor = -84, ceil = -6;
  let any = false;
  let d = `M0 ${H}`;
  for (let px = 0; px <= W; px += 4) {
    const at = (xToFreq(px / W) / nyquist) * bins.length;
    const i = Math.min(bins.length - 1, Math.max(0, Math.floor(at)));
    const next = Math.min(bins.length - 1, i + 1);
    const a = bins[i]!, b = bins[next]!;
    const db = Number.isFinite(a) && Number.isFinite(b) ? a + (b - a) * (at - i) : floor;
    if (db > floor + 1) any = true;
    const py = H - clamp((db - floor) / (ceil - floor), 0, 1) * (H - 6);
    d += `L${px} ${py.toFixed(1)}`;
  }
  return any ? `${d}L${W} ${H}Z` : '';
}

export function EqDisplay({ def, params, selected, onSelect, onChange, onCommit, trackId, effectId }: {
  def: EffectDef; params: Record<string, ParamValue>; selected: number; onSelect(i: number): void; onChange: SetParams; onCommit(): void;
  trackId?: Id; effectId?: Id;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const spec = useRef<SVGPathElement>(null);
  const [dragging, setDragging] = useState(false);
  const grab = useRef<{ point: number; key: string | null } | null>(null);
  const drop = () => {
    const drag = grab.current;
    if (drag) {
      grab.current = null;
      setDragging(false);
    }
    return drag;
  };
  const finish = () => { if (drop()) onCommit(); };
  useEscape(() => {
    const drag = drop();
    if (drag?.key) useStudio.getState().cancelGesture(drag.key);
    return !!drag;
  });
  const playing = useTransportState((s) => s.playing);
  const picture = eqPicture(def.id, params);
  const live = !!picture && playing && !!trackId && !!effectId;

  useEffect(() => {
    const path = spec.current;
    if (!live || !path) return;
    let tap: ReturnType<typeof player.watchSpectrum> | null = null;
    let cancel: (() => void) | null = null;
    const start = () => {
      if (tap || (typeof document !== 'undefined' && document.hidden)) return;
      tap = player.watchSpectrum(trackId!, effectId!);
      cancel = onFrame(() => {
        const data = tap?.read();
        path.setAttribute('d', data ? spectrumPath(data.bins, data.sampleRate) : '');
      });
    };
    const stop = () => {
      cancel?.(); cancel = null;
      tap?.stop(); tap = null;
      path.setAttribute('d', '');
    };
    const onVis = () => { if (document.hidden) stop(); else start(); };
    start();
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis);
    return () => {
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis);
      stop();
    };
  }, [live, trackId, effectId]);

  if (!picture) return null;
  const { sections, handles, range, level } = picture;
  const x = (f: number) => clamp(freqToX(f), 0, 1) * W;
  const y = (db: number) => H / 2 - (clamp(db, -range, range) / range) * (H / 2 - 7);
  const line = Array.from({ length: W / 2 + 1 }, (_, i) => {
    const f = xToFreq((i * 2) / W);
    return `${i ? 'L' : 'M'}${i * 2} ${y(response(sections, f) + level).toFixed(1)}`;
  }).join('');
  const limits = (key?: string) => def.params.find((p): p is NumberParam => p.key === key && p.type === 'number');

  const move = (h: Handle, freq: number, gain: number) => {
    const [f, g] = [limits(h.freqKey), limits(h.gainKey)];
    onChange(`Change ${h.label.toLowerCase()}`, {
      ...(f ? { [f.key]: clamp(freq, f.min, f.max) } : {}), ...(g ? { [g.key]: clamp(gain, g.min, g.max) } : {}),
      ...(h.onKey && !h.on ? { [h.onKey]: true } : {}),
    });
  };
  const at = (e: { clientX: number; clientY: number }) => {
    const box = svg.current!.getBoundingClientRect();
    return {
      freq: xToFreq(clamp((e.clientX - box.left) / box.width, 0, 1)),
      gain: ((0.5 - (e.clientY - box.top) / box.height) * H * range) / (H / 2 - 7),
    };
  };
  const focus = (h: Handle, factor: number) => {
    const q = limits(h.qKey);
    if (q) { onChange('Change focus', { [q.key]: clamp(Number(params[q.key]) * factor, Math.max(q.min, 0.05), q.max) }); onCommit(); }
  };
  const onKeyDown = (e: KeyboardEvent, h: Handle) => {
    const fine = e.shiftKey ? 0.2 : 1;
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      if (h.gainKey) move(h, h.freq, h.gain + (e.key === 'ArrowUp' ? 0.5 : -0.5) * fine);
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && h.freqKey) move(h, h.freq * 2 ** ((e.key === 'ArrowRight' ? 1 : -1) * fine / 12), h.gain);
    else if (e.key === 'PageUp') focus(h, 1.15);
    else if (e.key === 'PageDown') focus(h, 1 / 1.15);
    else if ((e.key === 'Enter' || e.key === ' ') && h.onKey) { onChange(h.on ? 'Turn point off' : 'Turn point on', { [h.onKey]: !h.on }); onCommit(); }
    else if (e.key === 'Backspace' && h.gainKey) { move(h, h.freq, 0); onCommit(); }
    else if (!isClipKey(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <svg ref={svg} className="dock-eq" viewBox={`0 0 ${W} ${H}`} role="group" aria-label={`${def.name} curve`} data-dragging={dragging || undefined}>
      {FREQS.map((f) => <line key={f} x1={x(f)} x2={x(f)} y1={0} y2={H} className="grid" />)}
      {[-range / 2, 0, range / 2].map((db) => <line key={db} x1={0} x2={W} y1={y(db)} y2={y(db)} className={db ? 'grid' : 'zero'} />)}
      {[100, 1000, 10000].map((f) => <text key={f} x={x(f) + 3} y={H - 4}>{hz(f)}</text>)}
      <text x={3} y={y(range / 2) - 3}>{range / 2} dB</text>
      <path ref={spec} className="spectrum" />
      <path d={line} className="curve" />
      {handles.map((h, i) => (
        <g
          key={h.label} role="slider" tabIndex={0} className={`handle${i === selected ? ' selected' : ''}${h.on ? '' : ' off'}`}
          aria-label={h.label} aria-valuenow={h.gainKey ? h.gain : h.freq}
          aria-valuetext={`${hz(h.freq)}${h.gainKey ? `, ${h.gain.toFixed(1)} dB` : ''}${h.on ? '' : ', off'}`}
          transform={`translate(${x(h.freq)} ${y(h.gain)})`}
          onFocus={() => onSelect(i)} onKeyDown={(e) => onKeyDown(e, h)}
          onKeyUp={(e) => { if (e.key.startsWith('Arrow')) onCommit(); }}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            onCommit();
            onSelect(i);
            grab.current = { point: i, key: null };
            setDragging(true);
          }}
          onPointerMove={(e) => {
            const drag = grab.current;
            if (drag?.point !== i || !e.buttons) return;
            const { project } = useStudio.getState();
            const p = at(e);
            move(h, p.freq, p.gain);
            const now = useStudio.getState();
            if (now.project !== project) drag.key = now.mergeKey;
          }}
          onPointerUp={finish}
          onPointerCancel={finish}
          onDoubleClick={() => {
            if (h.onKey) onChange(h.on ? 'Turn point off' : 'Turn point on', { [h.onKey]: !h.on });
            else move(h, h.freq, 0);
            onCommit();
          }}
        >
          <circle r={11} className="hit" />
          <circle r={7} />
          <text y={3.5}>{i + 1}</text>
        </g>
      ))}
    </svg>
  );
}

/** Output level against input level. */
export function LevelDisplay({ id, params }: { id: string; params: Record<string, ParamValue> }) {
  const curve = levelCurve(id, params);
  if (!curve) return null;
  const size = H;
  const low = -60;
  const x = (db: number) => ((db - low) / -low) * size;
  const y = (db: number) => size - x(clamp(db, low - 5, 5));
  const line = Array.from({ length: 61 }, (_, i) => `${i ? 'L' : 'M'}${x(low + i).toFixed(1)} ${y(curve(low + i)).toFixed(1)}`).join('');
  return (
    <svg
      className="dock-level" viewBox={`0 0 ${size} ${size}`} role="img"
      aria-label={`Quiet sounds at -40 dB leave at ${curve(-40).toFixed(0)} dB, loud ones at 0 dB leave at ${curve(0).toFixed(0)} dB`}
    >
      {[-40, -20].map((db) => <path key={db} d={`M${x(db)} 0V${size}M0 ${y(db)}H${size}`} className="grid" />)}
      <path d={`M0 ${size}L${size} 0`} className="zero" />
      <path d={line} className="curve" />
      <text x={4} y={11}>Out</text>
      <text x={size - 4} y={size - 4} textAnchor="end">In, dB</text>
    </svg>
  );
}

/** The settings shown under a curve: for the 8-point EQ only the chosen point's, for others all of them. */
export function shownParams(def: EffectDef, selected: number): EffectDef['params'] {
  return def.id === 'parametric-eq'
    ? def.params.filter((p) => p.key.startsWith(`filter${selected}`)).map((p) => ({ ...p, label: p.label.replace(/^Point \d+ /, '') }))
    : def.params;
}
