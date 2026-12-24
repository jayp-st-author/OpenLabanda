/** Putting the open song online, and who may do what with it. */
import { useEffect, useRef, useState } from 'react';
import { type Band, bands } from '../../online/bands.ts';
import { removeMember, setBand, setRole, type SongPerson, unpublish } from '../../online/songs.ts';
import { room as onlineRoom } from '../../online/sounds.ts';
import { useStudio } from '../../model/store.ts';
import { song } from '../actions.ts';
import { Button, Dialog, IconButton, Progress, Select, Switch } from '../controls.tsx';
import { askSure, closeDialog, showDialog } from '../dialogs/ask.tsx';
import { wasCancelled } from '../exporting.ts';
import { formatSize } from '../format.ts';
import { toast, toastError } from '../toast.ts';
import { CopyField, Face, Failed, linkTo, useJob } from './bits.tsx';
import { ACCESS, InvitePeople } from './Invite.tsx';
import { currentPeople, endSharing, publishSong, putOnline, sizeOf } from './room.ts';
import { refreshLists, refreshQuietly, withAccount } from './session.ts';
import { colorsOf, type Room, useOnline } from './state.ts';

/** What everything online together may take. */
const SPACE = 1_000_000_000;
const ROLE = { owner: 'Owner', editor: 'Can edit', listener: 'Can listen' };

export const openShare = (): void => withAccount('Sign in to put this song online and work on it with others.', () => showDialog(<ShareDialog />));

export function ShareDialog() {
  const room = useOnline((s) => s.room);
  const name = useStudio((s) => s.project.name);
  return (
    <Dialog title={room ? `Share "${name}"` : 'Put this song online'} onClose={closeDialog}>
      {room ? <Shared room={room} /> : <Local />}
    </Dialog>
  );
}

function Local() {
  const [size, setSize] = useState<{ bytes: number; left: number | null } | null>(null);
  const { busy, error, run } = useJob();
  useEffect(() => {
    void Promise.all([sizeOf(song()), onlineRoom().catch(() => null)]).then(([bytes, r]) => setSize({ bytes, left: r && SPACE - r.used }), toastError);
  }, []);
  // Sounds are packed on their way, so one that seems a little too large may still fit. The server has the last word.
  const tight = size?.left != null && size.bytes > size.left;
  return (
    <div className="form">
      <p>Only people you invite can open it, and it keeps a copy on this computer.</p>
      <p role="status" className="dim">{size ? `Its sounds take ${formatSize(size.bytes)}.${size.left == null ? '' : ` There is ${formatSize(Math.max(0, size.left))} left online.`}` : 'Looking how large it is'}</p>
      {tight && <Failed>This may not fit. Take an old song offline first, or remove recordings you don't use.</Failed>}
      <Failed>{error}</Failed>
      <div className="ctl-dialog-actions">
        <Button onClick={closeDialog}>Cancel</Button>
        <Button primary disabled={busy || !size} onClick={() => void run(async () => { await putOnline(); refreshQuietly(); })}>Put this song online</Button>
      </div>
    </div>
  );
}

function Shared({ room }: { room: Room }) {
  useEffect(() => { currentPeople(); refreshQuietly(); }, []);
  const owner = room.role === 'owner';
  const mine = room.people.find((p) => p.id === useOnline.getState().me?.id);
  const leave = () => {
    const go = () => { endSharing(room.song, room.role).then(() => { refreshQuietly(); toast({ text: owner ? 'The song is no longer online. It is still on this computer.' : 'You left the song. Your copy is still on this computer.' }); }).catch(toastError); };
    askSure(owner
      ? { title: 'Stop sharing this song?', text: 'It goes offline for everyone, with its messages and online versions. Everyone keeps the copy on their own computer.', action: 'Stop sharing', done: go }
      : { title: 'Leave this song?', text: 'You no longer see what the others change. Your copy stays on this computer. To come back you need a new invitation.', action: 'Leave song', done: go });
  };
  return (
    <div className="form">
      <Sending room={room} />
      <section className="online-part">
        <h3>People</h3>
        <ul className="rows">{room.people.map((p) => <PersonRow key={p.id} person={p} room={room} owner={owner} />)}</ul>
        {!room.people.length && <p className="dim">Who is in the song shows once there is a connection.</p>}
      </section>
      {owner && <InvitePeople target={{ song: room.song }} />}
      {owner && <WithBand song={room.song} />}
      {owner && <Publish song={room.song} />}
      {mine?.in_band && !owner
        ? <p className="dim">You are in this song because its band is. To leave it, leave the band.</p>
        : <div className="online-links"><button type="button" onClick={leave}>{owner ? 'Stop sharing' : 'Leave song'}</button></div>}
    </div>
  );
}

/** Sounds on their way. Only while the song first goes online does stopping mean taking it back. */
function Sending({ room: { upload, starting, problem, line, song: id } }: { room: Room }) {
  if (!upload && !problem && !starting) return null;
  const cancel = () => { endSharing(id, 'owner').then(() => { refreshQuietly(); toast({ text: 'The song is only on this computer again.' }); }).catch(toastError); };
  return (
    <section className="online-part">
      <Failed>{problem}</Failed>
      {upload && (
        <>
          <p role="status">{line === 'online' ? `Sending the sounds, ${formatSize(upload.total)}` : 'Waiting for the connection to send the rest'}</p>
          <Progress value={upload.total ? upload.done / upload.total : 0} label="Sending the sounds" />
          <p className="dim">You can close this and go on working. If it stops, it goes on when the song is open here again.</p>
        </>
      )}
      {starting && <Button onClick={cancel}>Cancel</Button>}
    </section>
  );
}

function PersonRow({ person: p, room, owner }: { person: SongPerson; room: Room; owner: boolean }) {
  const { busy, error, run } = useJob();
  const me = p.id === useOnline((s) => s.me?.id);
  const change = (work: () => Promise<unknown>) => void run(async () => { await work(); currentPeople(); });
  return (
    <li>
      <Face person={p} color={colorsOf(room.people).get(p.id)} />
      <span className="rows-main">{p.name}{me && ' (you)'}<small className="dim">@{p.handle}</small><Failed>{error}</Failed></span>
      {owner && !p.in_band && p.role !== 'owner' ? (
        <>
          <Select hideLabel label={`What ${p.name} may do`} value={p.role} disabled={busy} options={ACCESS} onChange={(to) => change(() => setRole(room.song, p.id, to))} />
          <IconButton icon="close" label={`Remove ${p.name}`} disabled={busy} onClick={() => change(() => removeMember(room.song, p.id))} />
        </>
      ) : <span className="dim">{ROLE[p.role]}{p.in_band && p.role !== 'owner' && ', with the band'}</span>}
    </li>
  );
}

function WithBand({ song: id }: { song: string }) {
  const [mine, setMine] = useState<Band[]>([]);
  const band = useOnline((s) => s.songs?.find((x) => x.id === id)?.band ?? '');
  const { busy, error, run } = useJob();
  useEffect(() => { bands().then(setMine, (e) => console.debug('Online:', e)); }, []);
  if (!mine.length) return null;
  return (
    <section className="online-part">
      <Select
        label="Share with a band. Everyone in it can edit the song" value={band} disabled={busy} options={[{ value: '', label: 'No band' }, ...mine.map((b) => ({ value: b.id, label: b.name }))]}
        onChange={(to) => void run(async () => { await setBand(id, to || null); await refreshLists(); currentPeople(); })}
      />
      <Failed>{error}</Failed>
    </section>
  );
}

function Publish({ song: id }: { song: string }) {
  const info = useOnline((s) => s.songs?.find((x) => x.id === id));
  const handle = useOnline((s) => s.me?.profile?.handle ?? '');
  const [copyable, setCopyable] = useState(!!info?.allow_copy);
  const [done, setDone] = useState<number | null>(null);
  const stop = useRef<AbortController | null>(null);
  const { busy, error, run } = useJob();
  useEffect(() => () => stop.current?.abort(), []);
  const go = () => void run(async () => {
    const over = stop.current = new AbortController();
    setDone(0);
    try { await publishSong(copyable, setDone, over.signal); await refreshLists(); }
    catch (e) { if (!wasCancelled(e) && !over.signal.aborted) throw e; }
    finally { setDone(null); }
  });
  return (
    <section className="online-part">
      <h3>Publish</h3>
      <p>{info?.published ? 'The mix is on your profile, where anyone can listen to it. Publish again after changing the song.' : 'Puts the mix on your profile, where anyone with the link can listen to it. The song itself stays between you.'}</p>
      <Switch label="Others may open a copy with all tracks" checked={copyable} disabled={busy} onChange={setCopyable} />
      {done !== null && <Progress value={done} label="Publishing" />}
      <Failed>{error}</Failed>
      <div className="dock-row">
        {done !== null ? <Button onClick={() => stop.current?.abort()}>Cancel</Button> : <Button disabled={busy} onClick={go}>{info?.published ? 'Publish again' : 'Publish'}</Button>}
        {info?.published && <Button disabled={busy} onClick={() => void run(async () => { await unpublish(id); await refreshLists(); })}>Take back</Button>}
      </div>
      {info?.published && <CopyField label="Link to your profile" value={linkTo('u', handle)} />}
    </section>
  );
}
