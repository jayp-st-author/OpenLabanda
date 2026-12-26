/** Another key: move the song there, or only correct what the bar says. */
import { useState } from 'react';
import { edit, song } from '../actions.ts';
import { radioArrow } from '../buttons.tsx';
import { Button, Dialog } from '../controls.tsx';
import { keyName } from '../dock/music.ts';
import { plural } from '../format.ts';
import { toast, useTransportState } from '../session.ts';
import { leftOut, semitonesUp, transposeSong } from '../transpose.ts';
import { closeDialog, showDialog } from './ask.tsx';

const relabel = (key: string | null) => edit('Change key', (p) => (p.key === key ? p : { ...p, key }));

export function changeKey(key: string | null): void {
  if (useTransportState.getState().recording) { toast({ text: 'You can change the key when the recording is over.' }); return; }
  const up = semitonesUp(song(), key);
  if (up === null) relabel(key);
  else showDialog(<KeyDialog to={key!} up={up} />);
}

function KeyDialog({ to, up }: { to: string; up: number }) {
  const ways = [{ by: up, label: `Up ${plural(up, 'semitone')}` }, { by: up - 12, label: `Down ${plural(12 - up, 'semitone')}` }];
  const [by, setBy] = useState(up <= 6 ? up : up - 12);
  const name = keyName(to);
  const { notes, clips } = leftOut(song(), by);
  const out = [notes && plural(notes, 'note'), clips && plural(clips, 'audio clip')].filter(Boolean).join(' and ');
  const one = notes + clips === 1;
  return (
    <Dialog title={`Change the key to ${name}`} onClose={closeDialog}>
      <div className="form">
        <p>Transposing moves every note and audio clip. Drum tracks stay as they are. The song keeps its length and tempo.</p>
        <div className="choices" role="radiogroup" aria-label="Which way" onKeyDown={(e) => radioArrow(e, (i) => setBy(ways[i]!.by))}>
          {ways.map((w) => <button key={w.by} type="button" role="radio" aria-checked={w.by === by} tabIndex={w.by === by ? 0 : -1} onClick={() => setBy(w.by)}>{w.label}</button>)}
        </div>
        {out && <p role="status">{out} {one ? 'is' : 'are'} too {by > 0 ? 'high' : 'low'} to go that far. If you go on, {one ? 'it stays' : 'they stay'} at the old pitch.</p>}
      </div>
      <div className="ctl-dialog-actions">
        {out && <Button onClick={closeDialog}>Cancel</Button>}
        <Button onClick={() => { closeDialog(); relabel(to); }}>Only change the label</Button>
        <Button primary onClick={() => { closeDialog(); edit('Transpose song', (p) => transposeSong(p, by, to)); }}>{out ? `Transpose without ${one ? 'it' : 'them'}` : `Transpose the song to ${name}`}</Button>
      </div>
    </Dialog>
  );
}
