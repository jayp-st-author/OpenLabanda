/** Controls made from parameter descriptions, for effects and instruments alike, with automation where it applies. */
import { useRef, useState } from 'react';
import type { AutomationPoint, ParamValue } from '../../model/types.ts';
import { automationAt } from '../../model/ops.ts';
import type { NumberParam, ParamDef } from '../../effects/types.ts';
import { Knob, Select, Switch, openMenu } from '../controls.tsx';
import { Icon } from '../icons.tsx';
import { transport, useView } from '../session.ts';
import { formatValue } from './chain.ts';
import { tonics } from './music.ts';
import { useFrame } from './shared.tsx';

export interface Automation {
  points(key: string): readonly AutomationPoint[] | undefined;
  /** Put a point at the playhead. */
  add(key: string, value: number): void;
  clear(key: string): void;
}

type Lanes = Record<string, readonly AutomationPoint[] | undefined>;
const valuesNow = (lanes: Lanes): Record<string, number> => Object.fromEntries(
  Object.entries(lanes).flatMap(([key, points]) => (points?.length ? [[key, automationAt(points, transport.position())!]] : [])),
);

/** The values lanes have at the playhead, without empty lanes. Re-renders a few times a second at most, and only while they change. */
export function useLaneValues(lanes: Lanes): Record<string, number> {
  const [, redraw] = useState(0);
  const last = useRef(0);
  const shown = valuesNow(lanes);
  useFrame(() => {
    const time = performance.now();
    if (time - last.current < 125) return;
    const now = valuesNow(lanes);
    if (Object.keys(now).every((key) => now[key] === shown[key])) return;
    last.current = time;
    redraw((n) => n + 1);
  });
  return shown;
}

/** `value` is what is heard now, so for an automated setting the lane's value. */
export function NumberControl({ def, value, onChange, onCommit, automation, midi }: {
  def: NumberParam; value: number; onChange(v: number): void; onCommit(): void; automation?: Automation; midi?: string;
}) {
  const points = automation?.points(def.key);
  const has = !!points?.length;
  const menu = (at: { x: number; y: number } | Element) => automation && openMenu(at, [
    { label: has ? 'Add a point at the playhead' : 'Automate this', icon: 'automation', run: () => automation.add(def.key, value) },
    { label: 'Remove its automation', icon: 'trash', disabled: !has, run: () => automation.clear(def.key) },
    'line',
    { label: 'Reset', run: () => { onChange(def.default); onCommit(); } },
  ], def.label);
  return (
    <div className={`dock-param${has ? ' automated' : ''}`} title={def.label} onContextMenu={(e) => { if (automation) { e.preventDefault(); menu({ x: e.clientX, y: e.clientY }); } }}>
      <Knob
        label={def.label} value={value} min={def.min} max={def.max} defaultValue={def.default} curve={def.curve} format={formatValue(def)}
        onChange={onChange} onCommit={onCommit} midi={midi}
      />
      {automation && (
        <button
          type="button" className="dock-automate" title={has ? useView.getState().size === 'phone' ? 'Automated. Tap for options' : 'Automated. Click for options' : 'Automate this'}
          aria-label={has ? `${def.label} is automated. Options` : `Automate ${def.label}`}
          onClick={(e) => (has ? menu(e.currentTarget) : automation.add(def.key, value))}
        >
          <Icon name="automation" size={12} />
        </button>
      )}
    </div>
  );
}

export function Params({ defs, values, onChange, onCommit, automation, midi }: {
  defs: readonly ParamDef[]; values: Record<string, ParamValue>; onChange(def: ParamDef, value: ParamValue): void; onCommit(): void;
  automation?: Automation;
  /** What owns the settings, to a MIDI controller. */
  midi?: string;
}) {
  return (
    <div className="dock-params">
      {defs.map((def) => {
        const value = values[def.key] ?? def.default;
        if (def.type === 'number') {
          return <NumberControl key={def.key} def={def} value={Number(value)} onChange={(v) => onChange(def, v)} onCommit={onCommit} automation={automation} midi={midi && `${midi}/${def.key}`} />;
        }
        return (
          <div key={def.key} className="dock-param wide">
            {def.type === 'choice'
              ? <Select
                label={def.label} value={String(value)}
                options={def.key === 'tonic' ? def.options.map((o) => ({ ...o, label: tonics(String(values.scale))[Number(o.value)] ?? o.label })) : def.options}
                onChange={(v) => { onChange(def, v); onCommit(); }}
              />
              : <Switch label={def.label} checked={value === true} onChange={(v) => { onChange(def, v); onCommit(); }} />}
          </div>
        );
      })}
    </div>
  );
}
