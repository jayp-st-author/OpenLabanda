/** The account itself: whose it is, what was reported to whoever runs the online studio, and how to delete it. */
import { useEffect, useState } from 'react';
import { hasPassword, signInAgain } from '../../online/auth.ts';
import { Refused } from '../../online/client.ts';
import { dismiss, REASONS, type Reported, reports, takeDownReported } from '../../online/published.ts';
import { type OnlineSong, songPeople, songs } from '../../online/songs.ts';
import { Button, Dialog } from '../controls.tsx';
import { askSure, closeDialog, showDialog } from '../dialogs/ask.tsx';
import { formatWhen } from '../format.ts';
import { db } from '../session.ts';
import { toast, toastError } from '../toast.ts';
import { Together } from './BandlabOnline.tsx';
import { Failed, plain, PrivacyLink, TermsLink, Text, useJob } from './bits.tsx';
import { endAccount, linkedHere, refreshMe, screens } from './session.ts';
import { useOnline } from './state.ts';

export function AccountDialog() {
  const me = useOnline((s) => s.me);
  if (!me) return null;
  if (me.leaving) return <DeleteDialog />;
  return (
    <Dialog title="Your account" onClose={closeDialog}>
      <div className="form">
        <p>You are signed in as <b>{me.email}</b>. <PrivacyLink />, <TermsLink /></p>
        <Together account />
        {me.owner && <Reports />}
        <section className="online-part">
          <h3>Delete your account</h3>
          <p>This deletes everything of yours that is online. Songs in this browser stay.</p>
          <div><Button danger onClick={() => showDialog(<DeleteDialog />)}>Delete account</Button></div>
        </section>
      </div>
    </Dialog>
  );
}

function Reports() {
  const [list, setList] = useState<Reported[] | null>(null);
  const { busy, error, setError, run } = useJob();
  useEffect(() => { reports().then(setList, (e) => setError(plain((e as Error).message))); }, []);
  const down = (it: Reported) => askSure({
    title: `Take down "${it.name}"?`, text: 'Nobody can listen to it or open a copy any more. Copies that others already have stay with them, and so does the song itself with whoever made it.', action: 'Take it down',
    done: () => { takeDownReported(it.id).then(screens.account, toastError); },
  });
  return (
    <section className="online-part">
      <h3>Reported songs</h3>
      {!list && !error && <p role="status">Looking for reports</p>}
      {list?.length === 0 && <p className="dim">None.</p>}
      <ul className="rows">
        {list?.map((it) => (
          <li key={it.id}>
            <span className="rows-main">
              {it.name}<small className="dim">By {it.by}</small>
              {it.reports.map((r) => <small key={`${r.name} ${r.at}`} className="online-text">{REASONS[r.reason]}. {r.text && `"${r.text}" `}<span className="dim">{r.name}, {formatWhen(r.at)}</span></small>)}
            </span>
            <Button aria-label={`Open ${it.name}`} onClick={() => screens.listen(it.id)}>Open</Button>
            <Button aria-label={`Take down ${it.name}`} onClick={() => down(it)}>Take it down</Button>
            <Button aria-label={`Dismiss the reports of ${it.name}`} disabled={busy} onClick={() => void run(async () => { await dismiss(it); setList(await reports()); })}>Dismiss</Button>
          </li>
        ))}
      </ul>
      <Failed>{error}</Failed>
    </section>
  );
}

/** Songs of mine online that others can open, with their names, and those that this browser doesn't have. */
interface Lost { shared: { song: OnlineSong; names: string[] }[]; elsewhere: OnlineSong[] }
async function lost(me: string): Promise<Lost> {
  const [all, links, kept] = await Promise.all([songs(), linkedHere(), db.list()]);
  // Not one that lies among the deleted songs, which goes by itself some day.
  const here = links.filter((l) => kept.some((p) => p.id === l.id));
  const mine = all.filter((s) => s.role === 'owner');
  const shared = await Promise.all(mine.map(async (song) => ({ song, names: (await songPeople(song.id)).filter((p) => p.id !== me).map((p) => p.name) })));
  return { shared: shared.filter((x) => x.names.length), elsewhere: mine.filter((s) => !here.some((l) => l.song === s.id)) };
}

function DeleteDialog() {
  const me = useOnline((s) => s.me);
  const leaving = !!me?.leaving;
  const [word, setWord] = useState('');
  const [what, setWhat] = useState<Lost | null>(null);
  /** Signing in was too long ago, and this is how they do it. */
  const [again, setAgain] = useState<'password' | 'google' | null>(null);
  const [password, setPassword] = useState('');
  const { busy, error, setError, run } = useJob();
  const id = me?.id;
  /** Deleting may have begun, here or in another tab. Then nothing can be looked up any more, and only going on is left. */
  const look = async () => { if (me) await refreshMe(me.id, me.email).catch(() => {}); return !!useOnline.getState().me?.leaving; };
  useEffect(() => { if (id && me.invited) lost(id).then(setWhat, async (e) => { if (!await look()) setError(plain((e as Error).message)); }); }, [id]);
  if (!id) return null;
  const go = () => void run(async () => {
    if (again) await signInAgain(again === 'password' ? password : undefined);
    try { await endAccount(id); } catch (e) {
      if (!(e instanceof Refused) || e.status !== 401) { await look(); throw e; }
      setAgain(await hasPassword() ? 'password' : 'google');
      return;
    }
    closeDialog();
    toast({ text: 'Your account is deleted. The songs in this browser are still here.' });
  });
  // What is lost has to be known before anybody can agree to it.
  const ready = leaving || (word.trim() === 'DELETE' && (!me.invited || !!what) && (again !== 'password' || !!password));
  return (
    <Dialog title={leaving ? 'Finish deleting your account' : 'Delete your account'} onClose={busy ? () => {} : closeDialog}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); if (ready && !busy) go(); }}>
        {leaving ? <p>Deleting this account was interrupted. It can't be used any more, and this deletes the rest of it.</p> : (
          <>
            <p>This can't be undone. It deletes:</p>
            <ul>
              <li>your online songs with their sounds and versions, and the songs you published</li>
              <li>your own sounds that are kept online, and your profile</li>
              <li>your place in other people's songs and in bands, and your messages there. A band of yours goes to whoever has been in it longest. If nobody can take it over, it is deleted.</li>
              <li>your sign-in and your email address. To come back online later you need a new invitation.</li>
            </ul>
            <p>This stays:</p>
            <ul>
              <li>the songs and sounds in this browser and on your other devices, as they were when you last had them open</li>
              <li>what you added to other people's songs, your name on songs they published, copies others made of your songs, and messages in songs and bands you left before</li>
            </ul>
            {!!what?.shared.length && (
              <div className="online-part">
                <p><b>Others lose these songs too:</b></p>
                <ul>{what.shared.map(({ song, names }) => <li key={song.id}>{song.name}, with {names.join(', ')}</li>)}</ul>
              </div>
            )}
            {!!what?.elsewhere.length && (
              <div className="online-part">
                <p><b>These songs aren't in this browser.</b> To keep them, open each one here first.</p>
                <ul>{what.elsewhere.map((s) => <li key={s.id}>{s.name}</li>)}</ul>
              </div>
            )}
            {me.invited && !what && !error && <p role="status">Looking at your songs</p>}
            <Text label="Type DELETE to go on" autoComplete="off" required disabled={busy} value={word} onChange={setWord} />
          </>
        )}
        {again && <p role="alert">You signed in a while ago. Sign in once more, so that it is certain that this is you.</p>}
        {again === 'password' && <Text label="Password" type="password" autoComplete="current-password" required disabled={busy} value={password} onChange={setPassword} />}
        <Failed>{error}</Failed>
        {busy && <p role="status">Deleting. Keep this page open.</p>}
        <div className="ctl-dialog-actions">
          <Button disabled={busy} onClick={closeDialog}>Cancel</Button>
          <Button danger type="submit" disabled={busy || !ready}>{again === 'google' ? 'Sign in with Google and delete' : leaving ? 'Delete the rest' : 'Delete everything'}</Button>
        </div>
      </form>
    </Dialog>
  );
}
