/** The effect chain of a track or bus, left to right in the order sound passes through it. */
import { useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent } from 'react';
import type { Id, Project, Track } from '../../model/types.ts';
import { lane } from '../../model/types.ts';
import { addEffect, editTrack, moveEffect } from '../../model/ops.ts';
import { effects } from '../../effects/registry.ts';
import type { EffectCategory } from '../../effects/types.ts';
import { writeAutomation } from '../actions.ts';
import { formatPercent, plural } from '../format.ts';
import { Button, IconButton, Knob, openMenu } from '../controls.tsx';
import { useEscape } from '../escape.ts';
import { toast, transport, useView } from '../session.ts';
import { type Chain, appendChain, effectName, putPoint, replaceChain, toChain, toEffect } from './chain.ts';
import { EffectCard } from './EffectCard.tsx';
import { showBus } from './fxBus.ts';
import { useLaneValues } from './Params.tsx';
import { presets } from './presets.ts';
import { PresetPop } from './PresetPop.tsx';
import { Pop, changeChain, changeTrack, edit, endGesture, useDockTrack } from './shared.tsx';

let copied: Chain | null = null;

/** For a bus, `track` is the bus dressed as one (see chain.ts). It has no automation and no mix setting. */
export function EffectsTab({ track, bus }: { track: Track; bus?: boolean }) {
  const selected = useDockTrack();
  const phone = useView((v) => v.size === 'phone');
  const group = bus ? 'Mix' : track.kind === 'drums' ? 'Drums' : track.kind === 'instrument' ? 'Keys' : 'Vocals';
  const change = (label: string, run: (p: Project) => Project) => changeChain(label, track.id, run);
  const box = useRef<HTMLDivElement>(null);
  const [rows, setRows] = useState(2);
  const [drop, setDrop] = useState<number | null>(null);

  // Settings fill columns from top to bottom, so taller docks show them in fewer columns.
  useLayoutEffect(() => {
    const el = box.current!;
    const measure = () => setRows(Math.max(1, Math.floor((el.offsetHeight - 55) / 74)));
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  const count = useRef(track.effects.length);
  useLayoutEffect(() => {
    // A new effect goes last; bring it into view.
    if (track.effects.length > count.current) box.current!.scrollTo({ left: box.current!.scrollWidth });
    count.current = track.effects.length;
  }, [track.effects.length]);

  /** Ends the drag of an effect without moving it. */
  const letGo = useRef<(() => void) | null>(null);
  useEscape(() => {
    const drop = letGo.current;
    drop?.();
    return !!drop;
  });
  const grab = (id: Id, from: number) => (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    let to = from;
    const onMove = (m: globalThis.PointerEvent) => {
      const others = [...box.current!.querySelectorAll<HTMLElement>('[data-effect]')].filter((c) => c.dataset.effect !== id);
      to = others.filter((c) => { const b = c.getBoundingClientRect(); return b.left + b.width / 2 < m.clientX; }).length;
      setDrop(to === from ? null : to < from ? to : to + 1);
      const view = box.current!.getBoundingClientRect();
      if (m.clientX > view.right - 30) box.current!.scrollLeft += 16;
      if (m.clientX < view.left + 30) box.current!.scrollLeft -= 16;
    };
    const stop = (u?: Event) => {
      letGo.current = null;
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', stop);
      el.removeEventListener('pointercancel', stop);
      setDrop(null);
      if (u?.type === 'pointerup' && to !== from) change('Move effect', (p) => moveEffect(p, track.id, id, to));
    };
    letGo.current = stop;
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', stop);
    el.addEventListener('pointercancel', stop);
  };

  const mixLane = track.automation[lane.fxMix];
  const mix = useLaneValues({ mix: mixLane }).mix ?? track.fxMix;
  const setMix = (v: number) => {
    if (writeAutomation(track.id, lane.fxMix, v, `fxMix ${track.id}`)) return;
    if (mixLane?.length) edit('Change effects mix', (p) => putPoint(p, track.id, lane.fxMix, transport.position(), v), `fxMix ${track.id}`);
    else changeTrack('Change effects mix', track.id, (t) => ({ ...t, fxMix: v }), `fxMix ${track.id}`);
  };
  const allOff = track.effects.length > 0 && track.effects.every((e) => e.bypass);
  const none = !track.effects.length;

  return (
    <div className="dock-effects">
      <div className="dock-tools" role="toolbar" aria-label="Effect chain">
        {bus && (
          <>
            <h3 className="dock-bus-name">Effects on {track.name}</h3>
            <Button onClick={() => showBus(null)}>{selected ? `Back to ${selected.name}` : 'Back to tracks'}</Button>
            <span className="dock-gap" />
          </>
        )}
        <Pop label="Add effect" icon="plus">{(close) => <EffectBrowser onPick={(type) => { change('Add effect', (p) => addEffect(p, track.id, toEffect({ type, params: {} }))); close(); }} />}</Pop>
        <PresetPop track={track} bus={bus} />
        <span className="dock-push" />
        {!bus && (
          <>
            <span className="dim">Mix</span>
            <span onContextMenu={(e) => {
              e.preventDefault();
              openMenu({ x: e.clientX, y: e.clientY }, [
                { label: 'Automate this', icon: 'automation', run: () => edit('Add automation point', (p) => putPoint(p, track.id, lane.fxMix, transport.position(), mix)) },
              ], 'Effects mix');
            }}
            >
              <Knob bare size={26} midi="fxMix" label="Effects mix, dry to wet" value={mix} min={0} max={1} defaultValue={1} format={formatPercent} onChange={setMix} onCommit={endGesture} />
            </span>
            <span className="num dock-mix-value">{formatPercent(mix)}</span>
          </>
        )}
        <IconButton
          icon="power" label={allOff ? 'Turn all effects on' : 'Turn all effects off'} on={!allOff && !none} disabled={none}
          onClick={() => change(allOff ? 'Turn effects on' : 'Turn effects off', (p) => editTrack(p, track.id, (t) => ({ ...t, effects: t.effects.map((e) => ({ ...e, bypass: !allOff })) })))}
        />
        <IconButton
          icon="more" label="Copy and paste the chain"
          onClick={(e) => openMenu(e.currentTarget, [
            { label: 'Copy chain', icon: 'copy', disabled: none, run: () => { copied = toChain(track); toast({ text: `${plural(track.effects.length, 'effect')} copied` }); } },
            { label: 'Paste after these', disabled: !copied, run: () => change('Paste effects', (p) => appendChain(p, track.id, copied!)) },
            { label: 'Paste instead of these', disabled: !copied, run: () => change('Paste effects', (p) => replaceChain(p, track.id, copied!)) },
            'line',
            { label: 'Remove all effects', icon: 'trash', disabled: none, run: () => change('Remove effects', (p) => replaceChain(p, track.id, { effects: [], fxMix: track.fxMix })) },
          ], 'Chain')}
        />
      </div>
      <div ref={box} className="dock-chain" style={{ '--rows': rows } as CSSProperties}>
        {none && <p className="dock-pad dim">{bus && 'A bus is for an effect that several tracks share. Turn up its knob on each track you want in it. '}No effects on {track.name} yet. Add one, or start from a preset.</p>}
        {phone && none && <div className="dock-wrap" role="group" aria-label={`${group} presets`}>
          {presets.filter((p) => p.group === group).slice(0, 5).map((preset) => (
            <Button key={preset.name} onClick={() => change(`Use preset ${preset.name}`, (p) => replaceChain(p, track.id, preset))}>{preset.name}</Button>
          ))}
        </div>}
        {track.effects.map((e, i) => (
          <div key={e.id} className={`dock-chain-item${drop === i ? ' drop' : ''}${drop === track.effects.length && i === drop - 1 ? ' drop-after' : ''}`}>
            <EffectCard track={track} bus={bus} effect={e} index={i} onGrab={grab(e.id, i)} />
          </div>
        ))}
      </div>
    </div>
  );
}

const CATEGORIES: Record<EffectCategory, string> = {
  dynamics: 'Dynamics', eq: 'EQ', reverb: 'Reverb', delay: 'Delay', modulation: 'Modulation', drive: 'Drive', amp: 'Amps', pitch: 'Pitch',
  creative: 'Creative', utility: 'Utility',
};

function EffectBrowser({ onPick }: { onPick(type: string): void }) {
  const [search, setSearch] = useState('');
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const found = effects.filter((e) => {
    const text = `${effectName(e.id)} ${CATEGORIES[e.category]} ${e.about}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
  return (
    <div className="dock-browser">
      <input className="ctl-input" type="search" aria-label="Search effects" placeholder="Search effects" autoFocus={useView.getState().size !== 'phone'} value={search} onChange={(e) => setSearch(e.target.value)} />
      <div className="dock-browser-list">
        {Object.entries(CATEGORIES).map(([id, title]) => {
          const list = found.filter((e) => e.category === id);
          return list.length > 0 && (
            <section key={id} aria-label={title}>
              <h3>{title}</h3>
              {list.map((e) => <button key={e.id} type="button" onClick={() => onPick(e.id)}><strong>{e.name}</strong><span>{e.about}</span></button>)}
            </section>
          );
        })}
        {!found.length && <p className="dim">Nothing matches “{search}”. Try a shorter word, such as “echo” or “warm”.</p>}
      </div>
    </div>
  );
}
