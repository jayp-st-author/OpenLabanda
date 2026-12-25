/** My songs online, the ones shared with me, and invitations. On the start screen and in the account menu. */
import { useEffect, useMemo, useState } from 'react';
import { endInvite } from '../../online/invites.ts';
import type { OnlineSong } from '../../online/songs.ts';
import { run } from '../actions.ts';
import { Button, Dialog, Menu } from '../controls.tsx';
import { askSure, closeDialog } from '../dialogs/ask.tsx';
import { formatWhen } from '../format.ts';
import { Icon } from '../icons.tsx';
import { openSaved } from '../song.ts';
import { toast } from '../toast.ts';
import { Failed, useJob } from './bits.tsx';
import type { Link } from './keep.ts';
import { endSharing, openOnline } from './room.ts';
import { answer, linkedHere, refreshLists, refreshQuietly } from './session.ts';
import { useOnline } from './state.ts';

export function Invitations() {
  const invites = useOnline((s) => s.invites);
  const { busy, error, run: work } = useJob();
  if (!invites.length) return null;
  return (
    <>
      <ul className="online-invites" aria-label="Invitations">
        {invites.map((i) => (
          <li key={i.id}>
            <span><b>{i.sender}</b> invites you to {i.band ? 'the band' : i.role === 'editor' ? 'work on' : 'listen to'} <b>{i.title}</b></span>
            <Button primary disabled={busy} aria-label={`Accept the invitation to ${i.title}`} onClick={() => void work(async () => { await answer({ id: i.id }); if (!i.band) closeDialog(); })}>Accept</Button>
            <Button disabled={busy} aria-label={`Decline the invitation to ${i.title}`} onClick={() => void work(async () => { await endInvite(i.id); await refreshLists(); })}>Decline</Button>
          </li>
        ))}
      </ul>
      <Failed>{error}</Failed>
    </>
  );
}

const about = (s: OnlineSong): string => [
  formatWhen(s.at), s.role !== 'owner' && `from ${s.owner}`, s.role === 'listener' && 'listen only',
  s.band && `in ${useOnline.getState().bands.find((b) => b.id === s.band)?.name ?? 'a band'}`, s.listen && 'published',
  // Under its first name it says so itself.
  s.from && !s.name.startsWith('Copy of') && `copy of ${s.from.name} by ${s.from.by}`,
].filter(Boolean).join(', ');

/** With a `band` only what is in it. */
export function OnlineSongs({ band }: { band?: string }) {
  const all = useOnline((s) => s.songs);
  const songs = useMemo(() => (band ? all?.filter((s) => s.band === band) ?? [] : all), [all, band]);
  const room = useOnline((s) => s.room);
  const [here, setHere] = useState<Link[]>([]);
  useEffect(() => { linkedHere().then(setHere, console.debug); }, [songs, room?.song]);
  const open = (job: Promise<void>) => { closeDialog(); run(job); };
  if (!songs) {
    // No connection yet: what was opened here before opens without one.
    return (
      <>
        <p className="dim" role="status">{here.length ? 'These open without a connection. The rest shows once there is one.' : 'Your online songs show once there is a connection.'}</p>
        <ul>{here.map((l) => <li key={l.id}><button type="button" className="start-song" onClick={() => open(openSaved(l.id))}><span>{l.name}</span></button></li>)}</ul>
      </>
    );
  }
  if (band && !songs.length) return <p className="dim">None yet. Open one of your online songs, press Share and choose this band.</p>;
  if (!songs.length) return <p className="dim">Nothing yet. Open a song, press Share, and it shows here on every device you sign in on.</p>;
  const end = (s: OnlineSong) => {
    const owner = s.role === 'owner';
    askSure({
      title: owner ? `Stop sharing "${s.name}"?` : `Leave "${s.name}"?`,
      text: `${owner ? 'It goes offline for everyone, with its messages and online versions. If you published it, that is taken down too.' : 'You no longer see what the others change.'} ${here.some((l) => l.song === s.id) ? 'The copy on this computer stays.' : 'It was never opened on this computer, so there is no copy of it here.'}`,
      action: owner ? 'Stop sharing' : 'Leave song',
      done: () => run(endSharing(s.id, s.role).then(() => { refreshQuietly(); toast({ text: owner ? 'The song is no longer online.' : 'You left the song.' }); })),
    });
  };
  return (
    <ul>
      {songs.map((s) => (
        <li key={s.id}>
          <button type="button" className="start-song" onClick={() => open(openOnline(s.id))}><span>{s.name}</span><span className="dim">{about(s)}</span></button>
          <Menu label={`More for ${s.name}, online`} items={() => [{ label: s.role === 'owner' ? 'Stop sharing' : 'Leave song', run: () => end(s) }]}><Icon name="more" /></Menu>
        </li>
      ))}
    </ul>
  );
}

/** Songs that are listed as online ones, so they need no second place in the list of recent songs. */
export function useLinkedIds(): Set<string> {
  const songs = useOnline((s) => s.songs);
  const person = useOnline((s) => s.me?.id);
  const [ids, setIds] = useState<Set<string>>(new Set());
  useEffect(() => { linkedHere().then((l) => setIds(new Set(l.filter((x) => !songs || songs.some((s) => s.id === x.song)).map((x) => x.id))), console.debug); }, [songs, person]);
  return ids;
}

/** The part of the start screen that is about songs online. */
export function OnlineList() {
  const me = useOnline((s) => s.me);
  useEffect(refreshQuietly, []);
  if (!me) return null;
  return (
    <section className="online-list" aria-label="Online">
      <h2>Online</h2>
      <Invitations />
      {me.invited && me.name && <OnlineSongs />}
    </section>
  );
}
export function SongsDialog() {
  useEffect(refreshQuietly, []);
  return <Dialog title="Online songs" onClose={closeDialog}><div className="online-list"><Invitations /><OnlineSongs /></div></Dialog>;
}
