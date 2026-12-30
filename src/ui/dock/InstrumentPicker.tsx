/** Every sound a track can have: families on the left, a search, favourites, and a short phrase to hear each. */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent } from 'react';
import type { Id } from '../../model/types.ts';
import { instruments } from '../../instruments/registry.ts';
import type { InstrumentCategory, InstrumentDef } from '../../instruments/types.ts';
import { Button, IconButton, Tooltip } from '../controls.tsx';
import { askSure, askText } from '../dialogs/ask.tsx';
import { db, toastError } from '../session.ts';
import { hearInstrument, stopPreview } from './preview.ts';
import { deleteKit, loadMyKit, loadStarterKit, readKits, renameKit, useMyKits } from './samplerKits.ts';
import { toggleFavourite, useShelf } from './soundShelf.ts';
import { starterKits } from './starterKits.ts';

const FAMILIES: Record<InstrumentCategory, string> = {
  keys: 'Pianos and keys', organ: 'Organs', mallet: 'Bells and mallets', guitar: 'Guitars', bass: 'Basses', strings: 'Strings', brass: 'Brass',
  wind: 'Woodwinds', voice: 'Choirs and voices', synth: 'Leads', pluck: 'Plucks', pad: 'Pads', arp: 'Arpeggios', texture: 'Textures',
  world: 'World', chip: 'Retro games', effects: 'Sound effects', drums: 'Drum kits', sampler: 'Sampler',
};
const SHELVES = { favourites: 'Favourites', recent: 'Recently used' };
/** Kits for the sampler, which are no instruments of their own. */
const KITS = { mine: 'My kits', starter: 'Starter kits' };
const TITLES: Record<string, string> = { all: 'All', ...SHELVES, ...FAMILIES, ...KITS };

const fitsWords = (words: readonly string[], ...text: string[]): boolean => {
  const all = text.join(' ').toLowerCase();
  return words.every((w) => all.includes(w));
};
/** Long enough that holding an arrow key only plays the sound it stops at. */
const SETTLE = 150;

export const InstrumentPicker = memo(function InstrumentPicker({ trackId, drums, current, onChoose }: {
  trackId: Id; drums: boolean; current: string; onChoose(def: InstrumentDef): void;
}) {
  // Drum tracks play pads and the others play keys, so each is offered what its notes fit.
  const fitting = useMemo(() => instruments.filter((i) => i.category === 'sampler' || (i.category === 'drums') === drums), [drums]);
  const shelf = useShelf();
  const [search, setSearch] = useState('');
  const [family, setFamily] = useState('all');
  const [previewing, setPreviewing] = useState<string | null>(null);
  /** The sound the arrow keys are at, and the only one Tab stops at. */
  const [at, setAt] = useState(current);
  const list = useRef<HTMLDivElement>(null);
  const soon = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => { clearTimeout(soon.current); stopPreview(); }, []);
  // On phones the surrounding panel scrolls with the list.
  useEffect(() => {
    const box = list.current!.closest<HTMLElement>("html[data-size='phone'] .dock-sound") ?? list.current!;
    const row = list.current!.querySelector('.dock-picker-row.on')?.getBoundingClientRect();
    if (row) box.scrollTop += row.top + row.height / 2 - box.getBoundingClientRect().top - box.clientHeight / 2;
  }, []);

  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const found = fitting.filter((i) => fitsWords(words, i.name, FAMILIES[i.category], i.words ?? ''));
  const groups = family in SHELVES
    ? [{ id: family, sounds: shelf[family as keyof typeof SHELVES].flatMap((id) => found.find((i) => i.id === id) ?? []) }]
    : Object.keys(FAMILIES).filter((id) => family === 'all' || family === id).map((id) => ({ id, sounds: found.filter((i) => i.category === id) }));
  const shown = groups.flatMap((g) => g.sounds);
  const stop = shown.some((i) => i.id === at) ? at : shown[0]?.id;
  const kits = family === 'all' || family in KITS;
  const nothing = !shown.length && !(kits && (!words.length || starterKits.some((k) => fitsWords(words, k.name, KITS.starter, k.style))));

  const hear = useCallback(async (def: InstrumentDef) => {
    clearTimeout(soon.current);
    setPreviewing(def.id);
    try { await hearInstrument(def); } catch (e) { toastError(e); } finally { setPreviewing((now) => (now === def.id ? null : now)); }
  }, []);
  const step = (e: KeyboardEvent, from: 'search' | 'list') => {
    const by = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!by || e.ctrlKey || e.metaKey || e.altKey || (from === 'search' && by < 0)) return;
    // Elsewhere these keys move notes.
    e.preventDefault();
    e.stopPropagation();
    const i = from === 'search' ? 0 : shown.findIndex((d) => d.id === stop) + by;
    const def = shown[i];
    if (!def) return;
    list.current?.querySelectorAll<HTMLElement>('[data-sound]')[i]?.focus();
    clearTimeout(soon.current);
    if (def.id === 'sampler') { stopPreview(); setPreviewing(null); return; }
    soon.current = setTimeout(() => void hear(def), SETTLE);
  };
  // The mouse leaves no button focused, so that Space plays the song. The list takes the arrow keys then.
  const pressed = (e: MouseEvent) => { if (e.detail > 0 && (e.target as Element).closest('[data-row]')) list.current?.focus({ preventScroll: true }); };

  const has = (id: string) => id in SHELVES || id in KITS || id === 'all' || fitting.some((i) => i.category === id);
  return (
    <div className="dock-picker">
      <div className="dock-row">
        <input
          className="ctl-input" type="search" aria-label="Search instruments" placeholder="Search, for example warm or 808" value={search}
          onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => step(e, 'search')}
        />
      </div>
      <div className="dock-picker-body">
        <div className="dock-families" role="group" aria-label="Families">
          {Object.keys(TITLES).filter(has).map((id) => (
            <button key={id} type="button" aria-pressed={family === id} onClick={() => setFamily(id)}>{TITLES[id]}</button>
          ))}
        </div>
        <div className="dock-picker-list" ref={list} tabIndex={-1} role="group" aria-label="Instruments" onKeyDown={(e) => step(e, 'list')} onClick={pressed}>
          {groups.map(({ id, sounds }) => sounds.length > 0 && (
            <section key={id} aria-label={TITLES[id]}>
              <h3>{TITLES[id]}</h3>
              {sounds.map((i) => (
                <Row
                  key={i.id} def={i} current={i.id === current} liked={shelf.favourites.includes(i.id)} playing={previewing === i.id} stop={i.id === stop}
                  onChoose={onChoose} onHear={hear} onReach={setAt}
                />
              ))}
            </section>
          ))}
          {kits && <KitList trackId={trackId} category={family} words={words} />}
          {nothing && <Nothing search={search.trim()} family={family} onAll={() => setFamily('all')} />}
        </div>
      </div>
    </div>
  );
});

/** Drawn again only when something about this one sound changes: there are hundreds. */
const Row = memo(function Row({ def, current, liked, playing, stop, onChoose, onHear, onReach }: {
  def: InstrumentDef; current: boolean; liked: boolean; playing: boolean; stop: boolean;
  onChoose(def: InstrumentDef): void; onHear(def: InstrumentDef): Promise<void>; onReach(id: string): void;
}) {
  const tabIndex = stop ? 0 : -1;
  const like = `Favourite ${def.name}`;
  return (
    <div data-row="" className={`dock-picker-row${current ? ' on' : ''}`} onFocus={() => onReach(def.id)} onClick={() => onReach(def.id)}>
      <button type="button" data-sound={def.id} tabIndex={tabIndex} aria-pressed={current} onClick={() => onChoose(def)}>{def.name}</button>
      <Tooltip text={liked ? 'Remove from favourites' : 'Add to favourites'}>
        <button type="button" className="ctl-icon small dock-heart" tabIndex={tabIndex} aria-label={like} aria-pressed={liked} onClick={() => toggleFavourite(def.id)}>
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M8 13.5 3 8.6a3 3 0 0 1 4.3-4.2l.7.7.7-.7A3 3 0 0 1 13 8.6l-5 4.9Z" /></svg>
        </button>
      </Tooltip>
      {def.id !== 'sampler' && <IconButton small icon="play" label={`Hear ${def.name}`} tabIndex={tabIndex} on={playing} onClick={() => void onHear(def)} />}
    </div>
  );
});

function Nothing({ search, family, onAll }: { search: string; family: string; onAll(): void }) {
  if (search) {
    return (
      <div className="dock-pad dock-stack">
        <p className="dim">Nothing matches “{search}”{family !== 'all' && ` in ${TITLES[family]}`}.</p>
        {family !== 'all' && <Button onClick={onAll}>Search all sounds</Button>}
      </div>
    );
  }
  return <p className="dim dock-pad">{family === 'favourites' ? 'No favourites yet. Press the heart beside a sound to keep it here.' : 'Sounds you choose appear here.'}</p>;
}

/** Whole kits for the sampler. Choosing one gives the track the sampler, if it had another instrument. */
function KitList({ trackId, category, words }: { trackId: Id; category: string; words: readonly string[] }) {
  const all = useMyKits((s) => s.kits);
  useEffect(() => {
    const read = () => { readKits().catch(toastError); };
    read();
    return db.watch(read);
  }, []);
  const shown = (id: string) => category === 'all' || category === id;
  const mine = all.filter((k) => fitsWords(words, k.name, KITS.mine));
  const starters = starterKits.filter((k) => fitsWords(words, k.name, KITS.starter, k.style));
  return (
    <>
      {shown('mine') && (mine.length > 0 || !words.length) && (
        <section aria-label={KITS.mine}>
          <h3>{KITS.mine}</h3>
          {!all.length && <p className="dim dock-picker-hint">Nothing saved yet. Fill pads of the sampler, then press Save as my kit.</p>}
          {mine.map((k) => (
            <div key={k.id} className="dock-picker-row">
              <button type="button" onClick={() => { stopPreview(); loadMyKit(trackId, k); }}>{k.name}</button>
              <IconButton
                small icon="pencil" label={`Rename ${k.name}`}
                onClick={() => askText({ title: 'Rename kit', label: 'Name', value: k.name, action: 'Rename', done: (name) => { renameKit(k, name).catch(toastError); } })}
              />
              <IconButton
                small icon="trash" label={`Delete ${k.name}`}
                onClick={() => askSure({
                  title: 'Delete kit', text: `“${k.name}” is removed from this computer. Songs that use it keep their pads and sounds.`, action: 'Delete kit',
                  done: () => { deleteKit(k).catch(toastError); },
                })}
              />
            </div>
          ))}
        </section>
      )}
      {shown('starter') && starters.length > 0 && (
        <section aria-label={KITS.starter}>
          <h3>{KITS.starter}</h3>
          {starters.map((k) => (
            <div key={k.id} className="dock-picker-row">
              <button type="button" onClick={() => { stopPreview(); loadStarterKit(trackId, k).catch(toastError); }}>{k.name} <span className="dim">{k.style}</span></button>
            </div>
          ))}
        </section>
      )}
    </>
  );
}
