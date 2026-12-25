/** What people in this studio see of someone: name, username, picture, a few words, and published songs. */
import { useEffect, useState } from 'react';
import { describe, type Profile, profileOf } from '../../online/people.ts';
import { takeDown } from '../../online/published.ts';
import { Button, Dialog } from '../controls.tsx';
import { askSure, closeDialog, showDialog } from '../dialogs/ask.tsx';
import { formatTime, formatWhen } from '../format.ts';
import { toastError } from '../toast.ts';
import { Failed, plain, Text, useJob } from './bits.tsx';
import { Picture, PictureField } from './Picture.tsx';
import { refreshMe, refreshQuietly, screens } from './session.ts';
import { useOnline } from './state.ts';

const show = (handle?: string): void => showDialog(<ProfileDialog handle={handle} />);

/** Without a `handle` my own. */
export function ProfileDialog({ handle }: { handle?: string }) {
  const me = useOnline((s) => s.me?.id);
  const [who, setWho] = useState<Profile | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { profileOf(handle).then(setWho, (e) => setError(plain((e as Error).message))); }, [handle]);
  const mine = who?.id === me;
  const down = (s: Profile['songs'][number]) => askSure({
    title: `Take down "${s.name}"?`, text: 'Nobody can listen to it or open a copy any more. Copies that others already have stay with them. Your song itself stays as it is.', action: 'Take it down',
    done: () => { takeDown(s.id).then(() => { refreshQuietly(); show(); }).catch(toastError); },
  });
  return (
    <Dialog title={mine ? 'Your profile' : who?.name ?? 'Profile'} onClose={closeDialog}>
      <Failed>{error}</Failed>
      {!who && !error && <p role="status">Opening the profile</p>}
      {who && (
        <div className="form">
          <div className="online-head">
            <Picture src={who.picture} name={who.name} />
            <span className="rows-main"><b>{who.name}</b><small className="dim">{who.handle ? `@${who.handle}` : mine ? 'No username yet' : ''}</small></span>
            {mine && <Button icon="pencil" onClick={() => showDialog(<EditProfileDialog old={who} />)}>Edit</Button>}
          </div>
          {who.about && <p className="online-text">{who.about}</p>}
          <section className="online-part">
            <h3>Published songs</h3>
            {!who.songs.length && <p className="dim">{mine ? 'None yet. Open one of your online songs, press Share and then Publish.' : 'None yet.'}</p>}
            <ul className="rows">
              {who.songs.map((s) => (
                <li key={s.id}>
                  <span className="rows-main">{s.name}<small className="dim">{formatTime(s.seconds, 0)}, {formatWhen(s.at)}</small></span>
                  <Button icon="play" aria-label={`Listen to ${s.name}`} onClick={() => screens.listen(s.id)}>Listen</Button>
                  {mine && <Button aria-label={`Take down ${s.name}`} onClick={() => down(s)}>Take down</Button>}
                </li>
              ))}
            </ul>
          </section>
          {mine && <p className="dim">Only people who are invited to this online studio can see your profile, and only if they know your username or open one of your published songs. Your email address is never shown.</p>}
        </div>
      )}
    </Dialog>
  );
}

export function EditProfileDialog({ old }: { old: Profile }) {
  const me = useOnline((s) => s.me);
  const [name, setName] = useState(old.name);
  const [handle, setHandle] = useState(old.handle ?? '');
  const [about, setAbout] = useState(old.about);
  const [picture, setPicture] = useState(old.picture);
  const { busy, error, run } = useJob();
  const save = () => void run(async () => {
    // First what can be refused, so that a username that is taken leaves the rest as it was.
    await describe({ ...(handle && handle !== old.handle ? { handle } : {}), about, ...(picture === old.picture ? {} : { picture }) });
    if (me) await refreshMe(me.id, me.email, name === old.name ? undefined : name);
    show();
  });
  return (
    <Dialog title="Edit your profile" onClose={closeDialog}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); if (name.trim()) save(); }}>
        <PictureField value={picture} name={name} onChange={setPicture} />
        <Text label="Name" autoComplete="name" required maxLength={80} value={name} onChange={setName} />
        <Text label="Username" autoComplete="off" maxLength={30} required={!!old.handle} value={handle} onChange={(v) => setHandle(v.trim().replace(/^@/, '').toLowerCase())} note="2 to 30 letters, digits or underscores. Others can invite you with it." />
        <label className="ctl-field wide"><span>About you</span><textarea className="ctl-input" rows={4} maxLength={1000} value={about} onChange={(e) => setAbout(e.target.value)} /></label>
        <Failed>{error}</Failed>
        <div className="ctl-dialog-actions"><Button onClick={() => show()}>Cancel</Button><Button primary type="submit" disabled={busy || !name.trim()}>Save</Button></div>
      </form>
    </Dialog>
  );
}
