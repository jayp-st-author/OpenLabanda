/** The sounds of a view, one row each. A row is a grid row and not a button, because buttons can't be dragged here (see keepFocus in App.tsx). */
import { useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { instrumentName } from '../../sounds/catalogue.ts';
import type { Sound } from '../../sounds/types.ts';
import { song } from '../actions.ts';
import { Button, IconButton, type MenuItem, openMenu } from '../controls.tsx';
import { askSure, askText, showDialog } from '../dialogs/ask.tsx';
import { keyName } from '../dock/music.ts';
import { formatTime, plural } from '../format.ts';
import { Icon } from '../icons.tsx';
import { addToLooper, fitsPad } from '../looper/play.ts';
import { toast, toastError, useView } from '../session.ts';
import { barLength } from '../../model/ops.ts';
import { startDrag } from './drag.ts';
import { listen, listenOrStop, useListening } from './listen.ts';
import { deleteSound, deleteThere, useMine } from './mine.ts';
import { MySoundDialog } from './MySoundDialog.tsx';
import { addSound } from './put.ts';
import { addCollection, toggleFavourite, toggleInCollection, useSounds } from './state.ts';

export function facts(s: Sound): string {
  return [
    ...(s.type === 'audio' ? [s.pack, ...(s.seconds ? [formatTime(s.seconds)] : [])] : [instrumentName(s) === s.name ? s.kind : instrumentName(s)]),
    ...(s.type === 'loop' ? [plural(s.bars, 'bar')] : []),
    ...(s.bpm ? [`${Math.round(s.bpm)} bpm`] : []), ...(s.key ? [keyName(s.key)] : []), ...(s.type === 'audio' ? s.moods : []),
  ].join(', ');
}

export async function add(sound: Sound): Promise<void> {
  const clip = await addSound(sound);
  // On a phone the panel covers the song.
  if (clip && useView.getState().size === 'phone') toast({ text: `“${sound.name}” added at bar ${Math.floor(clip.start / barLength(song()) + 1e-6) + 1}` });
}
const newCollection = (sound: Sound) => askText({ title: 'New collection', label: 'Name', value: '', action: 'Create', done: (name) => { addCollection(name, [sound.id]); } });

function menuOf(sound: Sound): MenuItem[] {
  const { collections } = useSounds.getState();
  const { stored, there } = useMine.getState();
  const mine = [...stored, ...there].find((m) => m.id === sound.id);
  const remove = () => {
    if (stored.some((m) => m.id === sound.id)) { deleteSound(sound.id).catch(toastError); return; }
    askSure({
      title: `Delete “${sound.name}”`, text: 'This sound is only on your other devices and online. It is deleted there too, and that can\'t be undone from here. Songs that use it keep it.', action: 'Delete',
      done: () => { deleteThere(sound.id).catch(toastError); },
    });
  };
  return [
    { label: 'Add at the playhead', icon: 'plus', run: () => { add(sound).catch(toastError); } },
    ...(fitsPad(sound) ? [{ label: 'Add to the Looper', icon: 'loop' as const, run: () => addToLooper(sound) }] : []),
    'line', { heading: 'Collections' },
    ...collections.map((c) => ({ label: c.name, checked: c.sounds.includes(sound.id), run: () => toggleInCollection(c.id, sound.id) })),
    { label: 'New collection', run: () => newCollection(sound) },
    ...(mine ? ['line' as const, { label: 'Name, tempo and key', icon: 'pencil' as const, run: () => showDialog(<MySoundDialog sound={mine} />) },
      { label: 'Delete', icon: 'trash' as const, run: remove }] : []),
  ];
}

/** Rows drawn at first, and again with each press of the button at the end: a folder can have thousands of sounds. */
const ROWS = 500;
/** So that its length is known before it is dragged. Whoever uses it hears of a problem. */
const glance = (sound: Sound): void => { if (sound.type === 'audio') sound.measure?.(true).catch(() => {}); };

export function SoundList({ sounds: all, empty }: { sounds: readonly Sound[]; empty: string }) {
  const [limit, setLimit] = useState(ROWS);
  const sounds = all.length > limit ? all.slice(0, limit) : all;
  const grid = useRef<HTMLDivElement>(null);
  const [chosen, setChosen] = useState('');
  const playing = useListening((s) => s.id);
  const favourites = useSounds((s) => s.favourites);
  if (!sounds.length) return <p className="sounds-empty dim">{empty}</p>;
  const at = Math.max(0, sounds.findIndex((s) => s.id === chosen));

  const go = (to: number) => {
    const sound = sounds[to];
    if (!sound) return;
    setChosen(sound.id);
    grid.current?.querySelector<HTMLElement>(`[data-row="${to}"]`)?.focus();
    if (useSounds.getState().listening) listen(sound).catch(toastError);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: sounds.length - 1 }[e.key];
    if (to !== undefined) { e.preventDefault(); go(to); return; }
    // The buttons in a row answer Enter themselves.
    if (e.key === 'Enter' && !(e.target as Element).closest('button')) { e.preventDefault(); listenOrStop(sounds[at]!).catch(toastError); }
  };
  const list = (
    <div ref={grid} className="sounds-list" role="grid" aria-label="Sounds. Arrow keys move, Enter plays or stops, Tab goes to the buttons of a sound." onKeyDown={onKeyDown}>
      {sounds.map((s, i) => {
        const on = playing === s.id, liked = favourites.includes(s.id), tab = i === at ? 0 : -1;
        return (
          <div
            key={s.id} role="row" data-row={i} tabIndex={tab} className={on ? 'on' : ''} aria-selected={i === at} aria-label={`${s.name}, ${facts(s)}${on ? ', playing' : ''}`}
            onPointerEnter={() => glance(s)} onFocus={() => glance(s)}
            draggable onDragStart={(e) => startDrag(e, s)}
            onClick={(e) => { if ((e.target as Element).closest('button')) return; setChosen(s.id); listenOrStop(s).catch(toastError); }}
            onDoubleClick={(e) => { if (!(e.target as Element).closest('button')) add(s).catch(toastError); }}
          >
            <div role="gridcell" className="sounds-name"><Icon name={on ? 'stop' : 'play'} /><span><b>{s.name}</b><small>{facts(s)}</small></span></div>
            <div role="gridcell">
              <IconButton icon="heart" label={`Favourite: ${s.name}`} on={liked} tabIndex={tab} onClick={() => toggleFavourite(s.id)} />
              <IconButton icon="more" label={`More for ${s.name}`} tabIndex={tab} onClick={(e) => openMenu(e.currentTarget, menuOf(s), s.name)} />
              <IconButton icon="plus" label={`Add ${s.name} at the playhead`} tabIndex={tab} onClick={() => { add(s).catch(toastError); }} />
            </div>
          </div>
        );
      })}
    </div>
  );
  return all.length > limit ? <>{list}<Button onClick={() => setLimit(limit + ROWS)}>{`Show more, ${plural(all.length - limit, 'sound')} left`}</Button></> : list;
}
