/** One effect in the chain: its header, its picture if it has one, and its settings. */
import { useMemo, useState } from 'react';
import type { PointerEvent } from 'react';
import type { Effect, ParamValue, Project, Track } from '../../model/types.ts';
import { lane } from '../../model/types.ts';
import { changesPitch, isFrozen, isOn, isRecorded, layers, moveEffect, removeEffect, setAutomation, updateEffect } from '../../model/ops.ts';
import { effectById, resolveParams } from '../../effects/registry.ts';
import { writeAutomation } from '../actions.ts';
import { IconButton, openMenu, Tooltip } from '../controls.tsx';
import { Icon } from '../icons.tsx';
import { toast, transport, useView } from '../session.ts';
import { duplicateEffect, effectName, idleParams, putPoint } from './chain.ts';
import { EqDisplay, LevelDisplay, shownParams } from './EffectDisplay.tsx';
import { type Automation, Params, useLaneValues } from './Params.tsx';
import { changeChain, edit, endGesture, isClipKey } from './shared.tsx';

/** `track` may be a bus dressed as one (see chain.ts); a bus has no automation. */
export function EffectCard({ track, bus, effect, index, onGrab }: {
  track: Track; bus?: boolean; effect: Effect; index: number; onGrab(e: PointerEvent<HTMLButtonElement>): void;
}) {
  const def = effectById(effect.type);
  const name = effectName(effect.type);
  const [selected, setSelected] = useState(0);
  const stored = useMemo(() => (def ? resolveParams(def, effect.params) : effect.params), [def, effect.params]);
  const lanes = lane.effect(effect.id, '');
  const live = useLaneValues(Object.fromEntries(Object.entries(track.automation).flatMap(([key, points]) => (key.startsWith(lanes) ? [[key.slice(lanes.length), points]] : []))));
  const params = { ...stored, ...live };
  const change = (label: string, run: (p: Project) => Project, mergeKey?: string) => changeChain(label, track.id, run, mergeKey);

  const set = (label: string, values: Record<string, ParamValue>) => {
    // Settings that follow automation get a point at the playhead; the rest simply change.
    // One key for the whole gesture: a point on a curve moves two settings at once.
    const gesture = `${effect.id} ${label}`;
    const plain: Record<string, ParamValue> = {};
    for (const [key, value] of Object.entries(values)) {
      const at = lane.effect(effect.id, key);
      if (typeof value === 'number' && writeAutomation(track.id, at, value, gesture)) continue;
      if (typeof value === 'number' && track.automation[at]?.length) edit(label, (p) => putPoint(p, track.id, at, transport.position(), value), gesture);
      else plain[key] = value;
    }
    if (!Object.keys(plain).length) return;
    change(label, (p) => {
      const now = p.tracks.find((t) => t.id === track.id)?.effects.find((e) => e.id === effect.id);
      return now ? updateEffect(p, track.id, effect.id, { params: { ...now.params, ...plain } }) : p;
    }, gesture);
  };
  const automation: Automation = {
    points: (key) => track.automation[lane.effect(effect.id, key)],
    add: (key, value) => {
      const at = lane.effect(effect.id, key);
      const label = def?.params.find((p) => p.key === key)?.label ?? key;
      edit('Add automation point', (p) => putPoint(p, track.id, at, transport.position(), value));
      toast({
        text: `${name}: ${label} has a point at the playhead`,
        actions: [{ label: 'Show lane', run: () => useView.setState((v) => ({ automation: true, automationLane: { ...v.automationLane, [track.id]: at } })) }],
      });
    },
    clear: (key) => edit('Remove automation', (p) => setAutomation(p, track.id, lane.effect(effect.id, key), [])),
  };
  const move = (by: number) => change('Move effect', (p) => moveEffect(p, track.id, effect.id, Math.max(0, index + by)));
  const last = index === track.effects.length - 1;
  // On tracks that play BandLab's sound, some effects are in it, and after choosing another chain in Editable none are heard.
  const layered = layers(track);
  const silent = track.playback === 'exact' && !isFrozen(track) && !layered;
  const note = !isOn(effect) ? null : silent ? 'Not heard while this track plays BandLab\'s sound. Switch it to Editable to hear your effects.'
    : !layered || !track.exact!.fx!.includes(effect.id) ? null
    : layered.known && !changesPitch(effect) ? 'Already in BandLab\'s sound. If you change it, BandLab\'s sound stays and only takes on the change.'
      + (isRecorded(track) ? ' With no effects on, the track plays its own clips.' : '')
    : 'Already in BandLab\'s sound. If you change it, this track plays with OpenLabanda.Studio\'s effects.';

  const idle = def ? idleParams(def, params) : null;
  const shown = def ? shownParams(def, selected).filter((p) => !idle!.has(p.key)) : [];
  return (
    <section className={`dock-fx${effect.bypass ? ' bypassed' : ''}${def ? '' : ' unknown'}`} aria-label={`${index + 1}. ${name}${effect.bypass ? ', off' : ''}`} data-effect={effect.id}>
      <header>
        <button
          type="button" className="dock-grip" title="Drag to reorder" aria-label={`Move ${name}. Left and right arrow keys change its place.`} onPointerDown={onGrab}
          onKeyDown={(e) => {
            if (!isClipKey(e.key)) return;
            e.preventDefault();
            e.stopPropagation();
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') move(e.key === 'ArrowRight' ? 1 : -1);
          }}
        >
          <Icon name="grip" size={14} />
        </button>
        <IconButton
          small icon="power" label={effect.bypass ? `Turn ${name} on` : `Turn ${name} off`} on={!effect.bypass}
          onClick={() => change(effect.bypass ? 'Turn effect on' : 'Turn effect off', (p) => updateEffect(p, track.id, effect.id, { bypass: !effect.bypass }))}
        />
        <h3 title={def?.about}>{name}</h3>
        {note && (
          <Tooltip text={note}>
            <span className="dock-fx-lock" role="img" tabIndex={0} aria-label={note}><Icon name="lock" size={12} /></span>
          </Tooltip>
        )}
        <IconButton
          small icon="more" label={`More for ${name}`}
          onClick={(e) => openMenu(e.currentTarget, [
            { label: 'Duplicate', icon: 'copy', run: () => change('Duplicate effect', (p) => duplicateEffect(p, track.id, effect.id)) },
            { label: 'Move left', disabled: index === 0, run: () => move(-1) },
            { label: 'Move right', disabled: last, run: () => move(1) },
            {
              label: 'Reset settings', disabled: !def,
              run: () => change('Reset effect', (p) => updateEffect(p, track.id, effect.id, { params: def ? resolveParams(def, {}) : effect.params })),
            },
            'line',
            { label: 'Remove', icon: 'trash', run: () => change('Remove effect', (p) => removeEffect(p, track.id, effect.id)) },
          ], name)}
        />
        <IconButton small icon="close" label={`Remove ${name}`} onClick={() => change('Remove effect', (p) => removeEffect(p, track.id, effect.id))} />
      </header>
      {def ? (
        <div className="dock-fx-body">
          <EqDisplay def={def} params={params} selected={selected} onSelect={setSelected} onChange={set} onCommit={endGesture} trackId={track.id} effectId={effect.id} />
          <LevelDisplay id={def.id} params={params} />
          <Params defs={shown} values={params} onChange={(p, v) => set(`Change ${p.label.toLowerCase()}`, { [p.key]: v })} onCommit={endGesture} automation={bus ? undefined : automation} midi={`fx/${effect.id}`} />
        </div>
      ) : (
        <div className="dock-fx-body">
          <p className="dock-unknown">Not available yet: sound passes through.<br /><span className="dim">Its settings are kept in the song.</span></p>
        </div>
      )}
    </section>
  );
}
