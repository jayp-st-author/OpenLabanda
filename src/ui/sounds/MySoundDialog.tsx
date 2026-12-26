/** What the user says about a sound of their own. */
import { useState } from 'react';
import type { AboutSound } from '../../online/mine.ts';
import { TEMPO } from '../../sounds/search.ts';
import { Button, Dialog, Select, Switch } from '../controls.tsx';
import { closeDialog } from '../dialogs/ask.tsx';
import { keyOptions } from '../dock/music.ts';
import { toastError } from '../session.ts';
import { changeSound } from './mine.ts';

export function MySoundDialog({ sound }: { sound: AboutSound }) {
  const [name, setName] = useState(sound.name);
  const [tags, setTags] = useState(sound.tags.join(', '));
  const [tempo, setTempo] = useState(sound.bpm ? String(sound.bpm) : '');
  const [key, setKey] = useState(sound.key ?? '');
  const [follows, setFollows] = useState(sound.follows ?? true);
  const bpm = tempo.trim() ? Number(tempo.replace(',', '.')) : null;
  const wrong = bpm !== null && !(bpm >= TEMPO.min && bpm <= TEMPO.max);
  const save = () => {
    if (!name.trim() || wrong) return;
    closeDialog();
    changeSound(sound.id, { name: name.trim(), tags: [...new Set(tags.split(',').map((t) => t.trim()).filter(Boolean))], bpm, key: key || null, follows }).catch(toastError);
  };
  return (
    <Dialog title="Your sound" onClose={closeDialog}>
      <form className="sounds-form" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <label className="ctl-field"><span>Name</span><input className="ctl-input" value={name} autoFocus onChange={(e) => setName(e.target.value)} /></label>
        <label className="ctl-field"><span>Words to find it by, with commas between them</span><input className="ctl-input" value={tags} onChange={(e) => setTags(e.target.value)} /></label>
        <label className="ctl-field">
          <span>Tempo in beats a minute. Leave it empty for a single hit</span>
          <input className="ctl-input num" inputMode="decimal" value={tempo} aria-invalid={wrong} onChange={(e) => setTempo(e.target.value)} />
        </label>
        {wrong && <p role="alert">Type a tempo from {TEMPO.min} to {TEMPO.max}, or leave it empty.</p>}
        <Select label="Key" value={key} options={[{ value: '', label: 'Not known' }, ...keyOptions(key)]} onChange={setKey} />
        <Switch label="Follow the song's key" checked={follows && !!key} disabled={!key} onChange={setFollows} />
        <div className="ctl-dialog-actions">
          <Button onClick={closeDialog}>Cancel</Button>
          <Button primary type="submit" disabled={!name.trim() || wrong}>Save</Button>
        </div>
      </form>
    </Dialog>
  );
}
