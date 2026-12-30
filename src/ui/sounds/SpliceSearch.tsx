/** Searching Splice with the user's own account, and putting what they find into the song. */
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { inApp } from '../android.ts';
import { signIn, signOut, spliceAvailable, useSplice } from '../../splice/account.ts';
import type { Found } from '../../splice/answers.ts';
import { type Choice, search, type Wanted } from '../../splice/search.ts';
import { song } from '../actions.ts';
import { Button, IconButton, type MenuItem, openMenu, Select, Switch } from '../controls.tsx';
import { formatTime, plural } from '../format.ts';
import { Icon } from '../icons.tsx';
import { toastError } from '../session.ts';
import { messageOf } from '../toast.ts';
import { startDrag } from './drag.ts';
import { stopListening } from './listen.ts';
import { readMine, useMine } from './mine.ts';
import { add } from './SoundList.tsx';
import { hear, hearOrStop, recordingOf, useSpliceSounds } from './spliceGet.ts';
import { useSounds } from './state.ts';
import './sounds.css';

const facts = (s: Found): string => [
  ...(s.pack ? [s.pack] : []), ...(s.bpm ? [`${Math.round(s.bpm)} bpm`] : []), ...(s.keyText ? [s.keyText] : []), ...(s.seconds ? [formatTime(s.seconds)] : []),
  ...(s.shift === null ? [] : [s.shift ? `goes with it ${plural(Math.abs(s.shift), 'semitone')} ${s.shift > 0 ? 'higher' : 'lower'}` : 'goes with it as it is']), ...s.tags,
].join(', ');

export default function SpliceSearch() {
  const signedIn = useSplice((s) => s.signedIn);
  if (inApp()) return <p className="dim">Sign in to Splice in a browser on a computer.</p>;
  return !spliceAvailable ? null : signedIn ? <Search /> : <SignIn />;
}

function SignIn() {
  const [waiting, setWaiting] = useState(false);
  const [problem, setProblem] = useState('');
  const start = () => {
    setWaiting(true);
    setProblem('');
    // False: a later press took over, and what is shown is about that one.
    signIn().then((done) => { if (done) setWaiting(false); }, (e: unknown) => { setWaiting(false); setProblem(messageOf(e)); });
  };
  return (
    <div className="sounds-head">
      <p>Sign in with your Splice account to search Splice here and put sounds straight into your song. Searching is free; each new sound uses one of your credits.</p>
      <Button primary onClick={start}>Sign in to Splice</Button>
      {waiting && <p className="dim" role="status">Go on in the window that opened. If you closed it, press the button again.</p>}
      {problem && <p role="alert">{problem}</p>}
    </div>
  );
}

function Search() {
  const [words, setWords] = useState('');
  const [choice, setChoice] = useState<Choice>({ type: '', fits: false, sort: 'relevance' });
  const [wanted, setWanted] = useState<Wanted | null>(null);
  const [found, setFound] = useState<{ sounds: Found[]; more: boolean; page: number } | null>(null);
  const [looking, setLooking] = useState(false);
  const [problem, setProblem] = useState('');
  const asked = useRef<AbortController | null>(null);
  useEffect(() => { readMine().catch(toastError); return () => { asked.current?.abort(new Error('Cancelled.')); stopListening(); }; }, []);

  const look = (what: Wanted, how = choice, page = 1) => {
    asked.current?.abort(new Error('Cancelled.'));
    const { signal } = asked.current = new AbortController();
    if (page === 1) { stopListening(); setFound(null); }
    setWanted(what);
    setLooking(true);
    setProblem('');
    search(what, how, song(), page, signal).then((got) => {
      if (signal.aborted) return;
      setLooking(false);
      // Splice's list may have moved on by one between two pages.
      setFound((old) => (page === 1 || !old ? { ...got, page } : { ...got, page, sounds: [...old.sounds, ...got.sounds.filter((s) => !old.sounds.some((x) => x.id === s.id))] }));
    }).catch((e: unknown) => {
      if (signal.aborted) return;
      console.debug('Splice:', e);
      setLooking(false);
      setProblem(messageOf(e));
    });
  };
  const start = () => { if (words.trim()) look({ by: 'words', words }); };
  const change = (to: Partial<Choice>) => {
    const next = { ...choice, ...to };
    setChoice(next);
    if (wanted) look(wanted, next);
  };
  return (
    <>
      <form className="sounds-find splice-find" onSubmit={(e) => { e.preventDefault(); start(); }}>
        <input
          type="search" className="ctl-input" aria-label="Search Splice" placeholder="Describe a sound, such as warm lo-fi guitar loop" maxLength={500} value={words}
          onChange={(e) => setWords(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.currentTarget.blur(); } }}
        />
        <Button type="submit" icon="search" disabled={!words.trim()}>Search</Button>
      </form>
      <div className="splice-choices" role="group" aria-label="What to search for">
        <Select label="Kind" hideLabel value={choice.type} options={[{ value: '', label: 'Both' }, { value: 'loop', label: 'Loops' }, { value: 'oneshot', label: 'One-shots' }]} onChange={(type) => change({ type })} />
        <Select label="Order" hideLabel value={choice.sort} options={[{ value: 'relevance', label: 'Best match' }, { value: 'popularity', label: 'Most used' }, { value: 'recency', label: 'Newest' }]} disabled={!!wanted && wanted.by !== 'words'} onChange={(sort) => change({ sort })} />
        <Switch label="Fits this song" checked={choice.fits} onChange={(fits) => change({ fits })} />
      </div>
      {wanted && wanted.by !== 'words' && <p className="sounds-count">{wanted.by === 'similar' ? 'Similar to' : 'Goes with'} “{wanted.to.name}”</p>}
      {looking && <p className="sounds-count dim" role="status">Searching Splice</p>}
      {problem && (
        <div className="sounds-head" role="alert">
          <p>{problem}</p>
          {wanted && <Button onClick={() => look(wanted, choice, found ? found.page + 1 : 1)}>Try again</Button>}
        </div>
      )}
      {found && !found.sounds.length && <p className="sounds-empty dim" role="status">Splice has nothing that fits. Try other words{choice.fits ? ' or turn off “Fits this song”' : ''}.</p>}
      {found && found.sounds.length > 0 && <Results sounds={found.sounds} look={look} />}
      {found?.more && !looking && !problem && <div className="sounds-head"><Button onClick={() => look(wanted!, choice, found.page + 1)}>More</Button></div>}
      <div className="sounds-head"><Button onClick={signOut}>Sign out of Splice</Button></div>
    </>
  );
}

/** Moves and sounds like SoundList. */
function Results({ sounds, look }: { sounds: Found[]; look(what: Wanted): void }) {
  const grid = useRef<HTMLDivElement>(null);
  const [chosen, setChosen] = useState('');
  const { playing, getting } = useSpliceSounds();
  const mine = useMine((s) => s.sounds);
  const at = Math.max(0, sounds.findIndex((s) => s.id === chosen));
  const go = (to: number) => {
    const sound = sounds[to];
    if (!sound) return;
    setChosen(sound.id);
    grid.current?.querySelector<HTMLElement>(`[data-row="${to}"]`)?.focus();
    if (useSounds.getState().listening) { if (sound.preview) hear(sound); else stopListening(); }
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: sounds.length - 1 }[e.key];
    if (to !== undefined) { e.preventDefault(); go(to); return; }
    // The buttons and links in a row answer Enter themselves.
    if (e.key === 'Enter' && !(e.target as Element).closest('button, a')) { e.preventDefault(); hearOrStop(sounds[at]!); }
  };
  const menuOf = (s: Found): MenuItem[] => [
    { label: 'Similar sounds', icon: 'search', run: () => look({ by: 'similar', to: s }) },
    { label: 'What goes with this', icon: 'plus', run: () => look({ by: 'compatible', to: s }) },
    ...(s.page ? ['line' as const, { label: 'Open on Splice', run: () => { window.open(s.page!, '_blank', 'noopener,noreferrer'); } }] : []),
  ];
  return (
    <div ref={grid} className="sounds-list" role="grid" aria-label="Sounds at Splice. Arrow keys move, Enter plays or stops, Tab goes to the buttons of a sound." onKeyDown={onKeyDown}>
      {sounds.map((s, i) => {
        const on = playing === s.id, busy = getting.includes(s.id), have = mine.some((m) => m.id === s.id), tab = i === at ? 0 : -1;
        const about = [...(busy ? ['Getting it'] : have ? ['You have it'] : []), facts(s)].filter(Boolean).join(', ');
        return (
          <div
            key={s.id} role="row" data-row={i} tabIndex={tab} className={on ? 'on' : ''} aria-selected={i === at} aria-label={`${s.name}, ${about}${on ? ', playing' : ''}`}
            draggable onDragStart={(e) => startDrag(e, recordingOf(s))}
            onClick={(e) => { if ((e.target as Element).closest('button, a')) return; setChosen(s.id); hearOrStop(s); }}
          >
            <div role="gridcell" className="sounds-name">{s.preview && <Icon name={on ? 'stop' : 'play'} />}<span><b>{s.name}</b><small>{about}</small></span></div>
            <div role="gridcell">
              {!s.preview && s.page && <a className="ctl-icon" href={s.page} target="_blank" rel="noopener noreferrer" draggable={false} title="Hear it on Splice" aria-label={`Hear it on Splice: ${s.name}`} tabIndex={tab}><Icon name="headphones" /></a>}
              <IconButton icon="more" label={`More for ${s.name}`} tabIndex={tab} onClick={(e) => openMenu(e.currentTarget, menuOf(s), s.name)} />
              <IconButton icon="plus" label="Add to the song" aria-label={`Add to the song: ${s.name}`} tabIndex={tab} disabled={busy} onClick={() => { add(recordingOf(s)).catch(toastError); }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}
