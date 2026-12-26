/** The tab with finished beats. Loaded when it opens, together with the arrangements. */
import { useEffect, useState } from 'react';
import { useStudio } from '../../model/store.ts';
import { type Beat, beats } from '../../sounds/beats.ts';
import { isBare, keyInSong } from '../../sounds/fit.ts';
import type { Project } from '../../model/types.ts';
import { song } from '../actions.ts';
import { Button, Dialog, IconButton } from '../controls.tsx';
import { closeDialog, showDialog } from '../dialogs/ask.tsx';
import { keyName } from '../dock/music.ts';
import { formatTime } from '../format.ts';
import { toastError } from '../session.ts';
import { addBeat, beatPosition, fillSong, mayUse, openBeat, playBeat, seekBeat, stopBeat, useBeat } from './beat.ts';

const factsOf = (b: Beat): string => [b.genre, `${b.bpm} bpm`, keyName(b.key), formatTime(b.seconds, 0)].join(', ');

/** Nothing in it that a beat would change or get mixed up with. Empty tracks don't count, but a recording without its clip does. */
const isEmpty = (p: Project): boolean => (
  isBare(p.tracks) && !p.notes.trim() && !p.markers.length && !p.buses.length && !p.mastering && !p.cover && !Object.keys(p.assets).length
);

function put(beat: Beat): void {
  if (!mayUse()) return;
  if (isEmpty(song())) fillSong(beat); else showDialog(<UseBeat beat={beat} />);
}

function UseBeat({ beat }: { beat: Beat }) {
  const { bpm, key, timeSignature } = useStudio((s) => s.project);
  const meter = timeSignature.join('/');
  return (
    <Dialog title={`Use “${beat.name}”`} onClose={closeDialog}>
      <p>There is something in this song already. Open the beat as a new song, or add its tracks to this one, from the start of the bar the playhead is in.</p>
      <p className="dim">
        Here it plays in {keyName(keyInSong(beat, key)!)} at {Math.round(bpm)} bpm{key ? ', like the song' : ''}.
        {meter !== '4/4' && ` This song is in ${meter} and the beat is in 4/4, so their bars don't line up.`}
      </p>
      <div className="ctl-dialog-actions">
        <Button onClick={closeDialog}>Cancel</Button>
        <Button onClick={() => { closeDialog(); if (mayUse()) addBeat(beat); }}>Add to this song</Button>
        <Button primary onClick={() => { closeDialog(); if (mayUse()) openBeat(beat).catch(toastError); }}>Open as a new song</Button>
      </div>
    </Dialog>
  );
}

function Position({ beat, playing }: { beat: Beat; playing: boolean }) {
  const [at, setAt] = useState(beatPosition);
  useEffect(() => {
    setAt(beatPosition());
    if (!playing) return;
    const timer = setInterval(() => setAt(beatPosition()), 200);
    return () => clearInterval(timer);
  }, [playing]);
  const [now, end] = [formatTime(Math.min(at, beat.seconds), 0), formatTime(beat.seconds, 0)];
  const section = beat.sections.findLast((s) => s.bar * 240 / beat.bpm <= at + 0.01)?.name;
  return (
    <div className="sounds-beat-time num">
      <span aria-hidden="true">{now}</span>
      <input
        type="range" aria-label={`Position in ${beat.name}`} aria-valuetext={`${now} of ${end}, ${section}`} min={0} max={beat.seconds} step={0.1} value={Math.min(at, beat.seconds)}
        onChange={(e) => { const to = Number(e.target.value); seekBeat(to); setAt(to); }}
      />
      <span className="sounds-beat-part">{section}</span>
    </div>
  );
}

export function Beats() {
  const { id, playing } = useBeat();
  useEffect(() => stopBeat, []);
  return (
    <>
      <p className="sounds-empty dim">Made by OpenLabanda.Studio. Use them in your songs however you like, also for money.</p>
      <ul className="sounds-beats" aria-label="Beats">
        {beats.map((b) => {
          const here = b.id === id, on = here && playing;
          return (
            <li key={b.id} className={here ? 'on' : ''}>
              <IconButton icon={on ? 'pause' : 'play'} label={`${on ? 'Pause' : 'Play'} ${b.name}`} onClick={() => { playBeat(b).catch(toastError); }} />
              <div><b>{b.name}</b><small>{factsOf(b)}</small></div>
              <Button aria-label={`Use this beat: ${b.name}`} onClick={() => put(b)}>Use this beat</Button>
              {here && <Position beat={b} playing={playing} />}
              {here && <p className="dim">{b.about}</p>}
            </li>
          );
        })}
      </ul>
    </>
  );
}
