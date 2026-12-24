/** A person's page: my own to edit, anyone's to read and listen to. */
import { useEffect, useState } from 'react';
import { copySong, type Published, published, unpublish } from '../../online/songs.ts';
import { deleteAccount, profileOf, type Profile, savePicture, saveProfile } from '../../online/profiles.ts';
import { deleteSong, songs } from '../../online/songs.ts';
import { cleanup, download } from '../../online/sounds.ts';
import { signOut } from '../../online/auth.ts';
import { Button, Dialog } from '../controls.tsx';
import { closeDialog, showDialog } from '../dialogs/ask.tsx';
import { chooseFiles } from '../files.ts';
import { formatWhen } from '../format.ts';
import { closeSong } from '../song.ts';
import { toast } from '../toast.ts';
import { CopyField, Face, Failed, linkTo, Text, useJob } from './bits.tsx';
import { openOnline } from './room.ts';
import { proceed, refreshLists, refreshMe, refreshQuietly, withAccount } from './session.ts';
import { useOnline } from './state.ts';

const HANDLE = /^[a-z0-9_]{2,32}$/;

/** Says while typing whether a handle can be had. */
function useHandle(handle: string, mine?: string) {
  const [state, setState] = useState<'' | 'free' | 'taken' | 'bad'>('');
  useEffect(() => {
    setState('');
    if (!handle || handle === mine) return undefined;
    if (!HANDLE.test(handle)) { setState('bad'); return undefined; }
    let on = true;
    const timer = setTimeout(() => { profileOf(handle).then((p) => { if (on) setState(p ? 'taken' : 'free'); }, () => {}); }, 300);
    return () => { on = false; clearTimeout(timer); };
  }, [handle, mine]);
  return state;
}
const HANDLE_TEXT = { '': 'People find you by it. Small letters, digits and _.', free: 'This one is free.', taken: 'Someone else has this one.', bad: 'Use 2 to 32 small letters, digits or _.' };

/** `first`: right after signing in for the first time. */
export function EditProfileDialog({ first }: { first?: boolean }) {
  const me = useOnline((s) => s.me);
  const old = me?.profile;
  const [name, setName] = useState(old?.name ?? '');
  const [handle, setHandle] = useState(old?.handle ?? '');
  const [bio, setBio] = useState(old?.bio ?? '');
  const [picture, setPicture] = useState<{ file: File; url: string } | null>(null);
  const [remove, setRemove] = useState(false);
  const state = useHandle(handle, old?.handle);
  const { busy, error, run } = useJob();
  useEffect(() => () => { if (picture) URL.revokeObjectURL(picture.url); }, [picture]);
  if (!me) return null;
  const save = () => run(async () => {
    await saveProfile(handle, name, bio);
    // The profile exists now, so a bad picture must not keep someone at this step.
    let bad: unknown;
    if (picture || (remove && old?.picture)) await savePicture(picture?.file ?? null).catch((e) => { bad = e; });
    await refreshMe(me.id, me.email);
    if (bad) throw bad;
    closeDialog();
    refreshQuietly();
    if (first) proceed();
  });
  return (
    <Dialog title={first ? 'Who are you?' : 'Edit profile'} onClose={closeDialog}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        {first && <p>This is what people you work with see. You can change it later.</p>}
        <Text label="Name" autoComplete="name" required maxLength={80} value={name} onChange={setName} />
        <Text label="Handle" autoComplete="off" required maxLength={32} value={handle} onChange={(v) => setHandle(v.toLowerCase().replace(/^@/, ''))} note={<span role="status" className={state}>{HANDLE_TEXT[state]}</span>} />
        {!first && (
          <label className="ctl-field wide"><span>About you</span><textarea className="ctl-input" rows={3} maxLength={1000} value={bio} onChange={(e) => setBio(e.target.value)} /></label>
        )}
        <div className="online-row">
          {picture ? <img className="face" style={{ width: 56, height: 56 }} src={picture.url} alt="The new picture" /> : <Face size={56} person={{ id: me.id, name: name || '?', picture: remove ? null : old?.picture }} />}
          <Button onClick={() => void chooseFiles('image/*', false).then(([file]) => { if (file) { setPicture({ file, url: URL.createObjectURL(file) }); setRemove(false); } })}>{old?.picture || picture ? 'Change picture' : 'Add a picture'}</Button>
          {(picture || (old?.picture && !remove)) && <Button onClick={() => { setPicture(null); setRemove(true); }}>Remove</Button>}
        </div>
        <Failed>{error}</Failed>
        <div className="ctl-dialog-actions">
          {!first && <Button onClick={() => showDialog(<PageDialog handle={old?.handle ?? ''} />)}>Cancel</Button>}
          <Button primary type="submit" disabled={busy || !name.trim() || state === 'taken' || state === 'bad' || !handle}>{first ? 'Go on' : 'Save'}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Someone's page, also for people without an account. */
export function PageDialog({ handle }: { handle: string }) {
  const me = useOnline((s) => s.me);
  const [page, setPage] = useState<{ who: Profile | null; songs: Published[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const load = () => {
    setFailed(false);
    profileOf(handle).then(async (who) => setPage({ who, songs: who ? await published(who.id) : [] })).catch((e) => { console.debug('Online:', e); setFailed(true); });
  };
  useEffect(load, [handle]);
  const mine = !!me && page?.who?.id === me.id;
  const who = page?.who;
  return (
    <Dialog title={mine ? 'Profile' : who?.name ?? 'Profile'} onClose={closeDialog}>
      {failed && <><Failed>There is no connection, so this page can't be shown.</Failed><div className="ctl-dialog-actions"><Button onClick={load}>Try again</Button></div></>}
      {!page && !failed && <p role="status">Looking for @{handle}</p>}
      {page && !who && <p>Nobody has the handle @{handle}.</p>}
      {who && (
        <div className="form">
          <div className="online-row">
            <Face person={who} size={72} />
            <div className="online-main"><b>{who.name}</b><span className="dim">@{who.handle}</span></div>
            {mine && <Button onClick={() => showDialog(<EditProfileDialog />)}>Edit</Button>}
          </div>
          {who.bio && <p className="online-bio">{who.bio}</p>}
          <h3>Songs</h3>
          {page.songs.length === 0 && <p className="dim">{mine ? 'Nothing yet. Open a song that is online, press Share and then Publish.' : 'Nothing published yet.'}</p>}
          <ul className="online-songs">{page.songs.map((s) => <Song key={s.id} song={s} mine={mine} changed={load} />)}</ul>
          {mine && <CopyField label="Link to this page. Anyone can open it." value={linkTo('u', who.handle)} />}
          {mine && <div className="online-links"><button type="button" onClick={() => showDialog(<DeleteAccountDialog />)}>Delete my account</button></div>}
        </div>
      )}
    </Dialog>
  );
}

function Song({ song, mine, changed }: { song: Published; mine: boolean; changed(): void }) {
  const [url, setUrl] = useState('');
  const { busy, error, run } = useJob();
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  const copy = () => withAccount('Sign in to open your own copy of this song.', () => {
    closeDialog();
    copySong(song.id).then(async (id) => { refreshQuietly(); await openOnline(id); toast({ text: 'This is your own copy. The original stays as it is.' }); })
      .catch((e) => toast({ text: (e as Error).message, tone: 'error' }));
  });
  return (
    <li>
      <div className="online-row">
        <div className="online-main"><b>{song.name}</b><span className="dim">{formatWhen(song.published_at)}</span></div>
        {!url && <Button icon="play" aria-label={`Listen to ${song.name}`} disabled={busy} onClick={() => void run(async () => setUrl(URL.createObjectURL(await download(song.listen))))}>{busy ? 'Loading' : 'Listen'}</Button>}
        {song.allow_copy && !mine && <Button aria-label={`Open a copy of ${song.name}`} onClick={copy}>Open a copy</Button>}
        {mine && <Button aria-label={`Take back ${song.name}`} disabled={busy} onClick={() => void run(async () => { await unpublish(song.id); changed(); })}>Take back</Button>}
      </div>
      {url && <audio controls autoPlay src={url} aria-label={song.name} />}
      <Failed>{error}</Failed>
    </li>
  );
}

export function DeleteAccountDialog() {
  const me = useOnline((s) => s.me);
  const [typed, setTyped] = useState('');
  const [step, setStep] = useState('');
  const { busy, error, run } = useJob();
  const handle = me?.profile?.handle ?? '';
  const go = () => void run(async () => {
    // Its unsent edits have nowhere to go any more; the song itself stays in this browser.
    if (useOnline.getState().room) await closeSong();
    for (const s of await songs()) {
      if (s.role !== 'owner') continue;
      setStep(`Deleting "${s.name}"`);
      await deleteSong(s.id);
    }
    setStep('Deleting your account');
    await cleanup();
    await savePicture(null);
    await deleteAccount(handle);
    await signOut().catch(() => {});
    closeDialog();
    toast({ text: 'Your account is gone. The songs in this browser are still here.' });
  }).finally(() => { setStep(''); void refreshLists().catch(() => {}); });
  return (
    <Dialog title="Delete my account" onClose={() => { if (!busy) closeDialog(); }}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); if (typed.trim() === handle) go(); }}>
        <p>Your profile, your messages and every song you own online will be gone, also for the people in those songs. Songs in this browser stay. This can't be undone.</p>
        <Text label={`Type your handle, ${handle}, to go on`} autoComplete="off" disabled={busy} value={typed} onChange={setTyped} />
        {step && <p role="status">{step}</p>}
        <Failed>{error}</Failed>
        <div className="ctl-dialog-actions">
          <Button disabled={busy} onClick={closeDialog}>Cancel</Button>
          <Button danger type="submit" disabled={busy || typed.trim() !== handle}>Delete my account</Button>
        </div>
      </form>
    </Dialog>
  );
}
