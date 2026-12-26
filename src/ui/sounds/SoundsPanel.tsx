/** Loops, single sounds and the user's own files beside the song: find one, hear it in the song's key and tempo, put it in. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStudio } from '../../model/store.ts';
import { genres, instrumentName, ours, packs, singles } from '../../sounds/catalogue.ts';
import { spliceAvailable, useSplice as useAccount } from '../../splice/account.ts';
import { ANY, closest, type Filter, filtersOn, search, TEMPO } from '../../sounds/search.ts';
import { hasPitch, isBare } from '../../sounds/fit.ts';
import { type Kind, KINDS, type Sound } from '../../sounds/types.ts';
import { Button, Fader, IconButton, NumberField, openMenu, Select, Switch } from '../controls.tsx';
import { askText } from '../dialogs/ask.tsx';
import { keyName } from '../dock/music.ts';
import { formatPercent, formatSize, plural } from '../format.ts';
import { openPack } from '../looper/play.ts';
import { SideEdge } from '../NotesPanel.tsx';
import { droppedFiles } from '../files.ts';
import { db, toast, toastError, useView } from '../session.ts';
import { type PlaceOf, watchDrops } from './drag.ts';
import { stopListening } from './listen.ts';
import { addFiles, chooseSounds, readMine, useMine } from './mine.ts';
import { MyOnline } from './MyOnline.tsx';
import { start, useSplice } from './folder.ts';
import { SoundList } from './SoundList.tsx';
import { Splice } from './Splice.tsx';
import {
  addCollection, closeSounds, type Collection, deleteCollection, renameCollection, setListening, setSoundsWidth, setVolume, showSplice, useSounds, WIDTH,
} from './state.ts';
import '../notes.css';
import './sounds.css';

const VIEWS = ['Beats', 'Packs', 'Loops', 'Single sounds', 'Favourites', 'Collections', 'Your sounds', 'Splice', 'Recently used'] as const;
type View = (typeof VIEWS)[number];
const loops = packs.flatMap((p) => p.sounds);
const instruments = [...new Set(ours.map(instrumentName))].sort();
const any = (label: string, values: readonly string[]) => [{ value: '', label }, ...values.map((value) => ({ value, label: value }))];

const EMPTY: Record<View, string> = {
  Beats: '', Packs: '', Loops: '', 'Single sounds': '', Splice: '',
  Favourites: 'Sounds you give a heart are here.',
  Collections: 'This collection is empty. Add sounds with the three dots beside them.',
  'Your sounds': 'Add sound files of your own. They are kept in this browser, for all your songs.',
  'Recently used': 'Sounds you put into a song are here, the last one first.',
};

/** Fetched when their tab opens: nobody else needs the arrangements. */
function BeatsTab() {
  const [tab, setTab] = useState<typeof import('./Beats.tsx') | null>(null);
  const [problem, setProblem] = useState('');
  const load = () => {
    setProblem('');
    import('./Beats.tsx').then(setTab, (e) => {
      // The browser's own words are about modules and addresses.
      console.error(e);
      setProblem(navigator.onLine === false ? 'You are offline.' : 'They couldn\'t be fetched. If trying again doesn\'t help, reload the page.');
    });
  };
  useEffect(load, []);
  if (tab) return <tab.Beats />;
  if (!problem) return <p className="sounds-empty dim" role="status">Getting the beats</p>;
  return <div className="sounds-head" role="alert"><p>The beats can't be shown right now. {problem}</p><Button onClick={load}>Try again</Button></div>;
}

export default function SoundsPanel({ placeOf }: { placeOf: PlaceOf }) {
  const { width, volume, listening, favourites, collections, recent, splice } = useSounds();
  const { sounds: mine, stored } = useMine();
  const inFolder = useSplice((s) => s.sounds);
  const phone = useView((v) => v.size === 'phone');
  const songKey = useStudio((s) => s.project.key);
  const bpm = useStudio((s) => s.project.bpm);
  const meter = useStudio((s) => s.project.timeSignature.join('/'));
  const bare = useStudio((s) => isBare(s.project.tracks));
  const pitched = useStudio((s) => hasPitch(s.project.tracks));
  const [view, setView] = useState<View>('Packs');
  /** The pack or collection that is open. */
  const [inside, setInside] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>(ANY);
  const [filtering, setFiltering] = useState(false);
  const [online, setOnline] = useState(() => spliceAvailable && useAccount.getState().signedIn);
  const inBeats = view === 'Beats', inSearch = view === 'Splice' && online;
  /** They bring their own controls, and what is heard there isn't fitted to the song. */
  const apart = inBeats || inSearch;
  const box = useRef<HTMLElement>(null);
  const place = useRef(placeOf);
  place.current = placeOf;

  // The panel and not its search field: there L would be typed and Space wouldn't play. Tab goes on to the field.
  useEffect(() => { box.current?.focus(); return stopListening; }, []);
  useEffect(() => { readMine().catch(toastError); return db.watch(() => { readMine().catch(toastError); }); }, []);
  useEffect(() => { if (splice) start().catch(toastError); }, [splice]);
  useEffect(() => watchDrops((e) => place.current(e)), []);

  const everything = useMemo(() => [...mine, ...inFolder, ...ours], [mine, inFolder]);
  const byId = useMemo(() => new Map(everything.map((s) => [s.id, s])), [everything]);
  const known = (ids: readonly string[]): Sound[] => ids.flatMap((id) => byId.get(id) ?? []);
  const pack = view === 'Packs' ? packs.find((p) => p.id === inside) : undefined;
  const collection = view === 'Collections' ? collections.find((c) => c.id === inside) : undefined;
  const splicePack = view === 'Splice' && inFolder.some((s) => s.pack === inside) ? inside : null;
  const on = filtersOn(filter), looking = on > 0 || filter.words.trim() !== '';
  // Packs and collections are searched through together until one of them is open.
  const from: readonly Sound[] = pack ? pack.sounds : collection ? known(collection.sounds) : {
    Beats: [], Packs: everything, Loops: loops, 'Single sounds': singles, Favourites: known(favourites),
    Collections: known([...new Set(collections.flatMap((c) => c.sounds))]), 'Your sounds': mine, Splice: splicePack ? inFolder.filter((s) => s.pack === splicePack) : inFolder, 'Recently used': known(recent),
  }[view];
  const { found, near } = useMemo(() => {
    const all = search(from, filter);
    return all.length ? { found: all, near: false } : { found: closest(from, filter), near: true };
  }, [view, inside, filter, everything, favourites, collections, recent]);
  const change = (to: Partial<Filter>) => setFilter((f) => ({ ...f, ...to }));
  const go = (to: View, into: string | null = null) => { setView(to); setInside(into); };
  const count = near && found.length ? 'Nothing fits all words. These come closest.' : `${plural(found.length, 'sound')} found`;
  const nothing = on ? 'Nothing fits. Clear the filters, or add sounds of your own under Your sounds.'
    : `There is no sound for “${filter.words.trim()}” here. You can add sounds of your own under Your sounds.`;
  const shelves = !looking && !pack && !collection && (view === 'Packs' || view === 'Collections');

  return (
    <aside
      ref={box} tabIndex={-1} className="notes sounds" aria-label="Sounds" style={phone ? undefined : { width }}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        // The window sees the drop too, and leaves it alone because it is handled.
        e.preventDefault();
        go('Your sounds');
        droppedFiles(e.dataTransfer).then(addFiles).catch(toastError);
      }}
    >
      {!phone && <SideEdge label="Width of the sounds panel" width={width} limits={WIDTH} onWidth={setSoundsWidth} />}
      <header>
        <h2>Sounds</h2>
        <IconButton icon="close" label="Close sounds" shortcut="L" onClick={closeSounds} />
      </header>
      {!apart && <div className="sounds-find">
        <input
          type="search" className="ctl-input" aria-label="Search sounds" placeholder="Search by name, genre, instrument or mood" value={filter.words}
          onChange={(e) => change({ words: e.target.value })} onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.currentTarget.blur(); } }}
        />
        <Button aria-expanded={filtering} onClick={() => setFiltering(!filtering)}>{on ? `Filters (${on})` : 'Filters'}</Button>
      </div>}
      {filtering && !apart && (
        <div className="sounds-filters" role="group" aria-label="Filters">
          <Select label="Kind" value={filter.kind} options={any('Any kind', KINDS)} onChange={(kind) => change({ kind: kind as Kind | '' })} />
          <Select label="Genre" value={filter.genre} options={any('Any genre', genres)} onChange={(genre) => change({ genre })} />
          <Select label="Instrument" value={filter.instrument} options={any('Any instrument', instruments)} onChange={(instrument) => change({ instrument })} />
          <Select label="Key" value={filter.scale} options={[{ value: '', label: 'Major or minor' }, { value: 'major', label: 'Major' }, { value: 'minor', label: 'Minor' }]} onChange={(scale) => change({ scale })} />
          <NumberField label="Slowest" unit="bpm" digits={0} value={filter.from} min={TEMPO.min} max={TEMPO.max} onChange={(v) => change({ from: v, to: Math.max(v, filter.to) })} />
          <NumberField label="Fastest" unit="bpm" digits={0} value={filter.to} min={TEMPO.min} max={TEMPO.max} onChange={(v) => change({ to: v, from: Math.min(v, filter.from) })} />
          <Button disabled={!on} onClick={() => setFilter({ ...ANY, words: filter.words })}>Clear filters</Button>
        </div>
      )}
      <nav className="sounds-views" aria-label="Kinds of sounds">
        {VIEWS.filter((v) => splice || v !== 'Splice').map((v) => <button key={v} type="button" aria-current={v === view ? 'page' : undefined} onClick={() => go(v)}>{v}</button>)}
      </nav>
      <div className="sounds-body">
        {pack && (
          <div className="sounds-head">
            <Button onClick={() => go('Packs')}>All packs</Button>
            <h3>{pack.name}</h3>
            <p className="dim">{[pack.genre, `${pack.bpm} bpm`, ...(pack.key ? [keyName(pack.key)] : [])].join(', ')}. {pack.about}</p>
            <Button icon="loop" onClick={() => openPack(pack.id)}>Play in the Looper</Button>
          </div>
        )}
        {collection && (
          <div className="sounds-head">
            <Button onClick={() => go('Collections')}>All collections</Button>
            <h3>{collection.name}</h3>
            <IconButton icon="more" label={`More for ${collection.name}`} onClick={(e) => openMenu(e.currentTarget, collectionMenu(collection, () => go('Collections')), collection.name)} />
          </div>
        )}
        {view === 'Your sounds' && (
          <div className="sounds-head">
            <Button icon="folder" onClick={() => { chooseSounds().catch(toastError); }}>Add your sounds</Button>
            {!splice && <Button onClick={() => { showSplice(); go('Splice'); }}>Use your Splice sounds</Button>}
            {stored.length > 0 && <p className="dim">{plural(stored.length, 'sound')} in this browser, {formatSize(stored.reduce((sum, s) => sum + s.file.size, 0))}.</p>}
            <MyOnline />
          </div>
        )}
        {view === 'Collections' && !collection && (
          <div className="sounds-head">
            <Button icon="plus" onClick={() => askText({ title: 'New collection', label: 'Name', value: '', action: 'Create', done: (name) => go('Collections', addCollection(name)) })}>New collection</Button>
          </div>
        )}
        {inBeats && <BeatsTab />}
        {view === 'Splice' && <Splice online={online} show={setOnline} found={found} count={count} looking={looking} inside={splicePack} open={(name) => go('Splice', name)} />}
        {looking && !inBeats && view !== 'Splice' && <p className="sounds-count dim" role="status">{count}</p>}
        {inBeats || view === 'Splice' ? null : !shelves ? <SoundList key={`${view} ${inside}`} sounds={found} empty={looking ? nothing : EMPTY[view]} /> : view === 'Packs' ? (
          <ul className="sounds-shelf">
            {packs.map((p) => (
              <li key={p.id}><button type="button" onClick={() => go('Packs', p.id)}><b>{p.name}</b><small>{[p.genre, `${p.bpm} bpm`, ...(p.key ? [keyName(p.key)] : [])].join(', ')}</small></button></li>
            ))}
          </ul>
        ) : collections.length ? (
          <ul className="sounds-shelf">
            {collections.map((c) => (
              <li key={c.id}><button type="button" onClick={() => go('Collections', c.id)}><b>{c.name}</b><small>{plural(known(c.sounds).length, 'sound')}</small></button></li>
            ))}
          </ul>
        ) : <p className="sounds-empty dim">Collections keep sounds together that you want to find again, such as all for one song.</p>}
      </div>
      <footer>
        {!apart && meter !== '4/4' && <p>This song is in {meter}. The loops are in 4/4, so their bars don't line up with it.</p>}
        {!apart && <p className="dim">{bare ? `The first loop you add sets the tempo${songKey ? '' : ' and key'} of this song.` : songKey ? `You hear them in ${keyName(songKey)} at ${Math.round(bpm)} bpm, like the song.` : `You hear them at ${Math.round(bpm)} bpm, like the song. ${pitched ? 'It has no key yet, so each keeps its own.' : 'The first loop with a key sets the key of this song.'}`}</p>}
        <div>
          {!inBeats && <Switch label="Play while moving through the list" checked={listening} onChange={setListening} />}
          <Fader label="Volume of what you hear here" value={volume} min={0} max={1} defaultValue={0.8} format={formatPercent} onChange={setVolume} />
        </div>
      </footer>
    </aside>
  );
}

const collectionMenu = (c: Collection, leave: () => void) => [
  { label: 'Rename', icon: 'pencil' as const, run: () => askText({ title: 'Rename collection', label: 'Name', value: c.name, action: 'Rename', done: (name) => renameCollection(c.id, name) }) },
  { label: 'Delete', icon: 'trash' as const, run: () => {
    leave();
    const back = deleteCollection(c.id);
    toast({ text: `Collection “${c.name}” deleted. Its sounds are still here.`, actions: [{ label: 'Undo', run: back }] });
  } },
];
