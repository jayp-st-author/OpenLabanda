/** Putting the open song online, and who may do what with it. */
import { useEffect, useState } from 'react';
import { moveToBand } from '../../online/bands.ts';
import { removeMember, setRole, type SongPerson } from '../../online/songs.ts';
import { room as onlineRoom } from '../../online/sounds.ts';
import { useStudio } from '../../model/store.ts';
import { song } from '../actions.ts';
import { Button, Dialog, IconButton, Progress, Select } from '../controls.tsx';
import { askSure, closeDialog, showDialog } from '../dialogs/ask.tsx';
import { ExportDialog } from '../dialogs/ExportDialog.tsx';
import { formatSize, plural } from '../format.ts';
import { toast, toastError } from '../toast.ts';
import { Face, Failed, useJob } from './bits.tsx';
import { ACCESS, InvitePeople } from './Invite.tsx';
import { endSharing, putOnline, sizeOf, tryAgain } from './room.ts';
import { forget, refreshLists, refreshQuietly, withAccount } from './session.ts';
import { colorsOf, type Room, stuckText, useOnline } from './state.ts';

const ROLE = { owner: 'Owner', editor: 'Can edit', listener: 'Can listen' };

const openExport = () => { forget(); showDialog(<ExportDialog />); };
export const openShare = (): void => withAccount(
  'Sign in to put this song online and work on it with others.', () => showDialog(<ShareDialog />),
  <p className="online-links in-text">Only want to send it to someone? <button type="button" onClick={openExport}>Export</button> makes an MP3, without an account.</p>,
);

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
    void Promise.all([sizeOf(song()), onlineRoom().catch(() => null)]).then(([bytes, r]) => setSize({ bytes, left: r && r.total - r.used }), toastError);
  }, []);
  // Sounds are packed on their way, so one that seems a little too large may still fit. The server has the last word.
  const tight = size?.left != null && size.bytes > size.left;
  return (
    <div className="form">
      <p>Only people you invite can open it, and it keeps a copy on this computer.</p>
      <p role="status" className="dim">{size ? `Its sounds take ${formatSize(size.bytes)}.${size.left == null ? '' : ` ${formatSize(Math.max(0, size.left))} of the shared space is free.`}` : 'Looking how large it is'}</p>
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
  useEffect(refreshQuietly, []);
  const owner = room.role === 'owner';
  const leave = () => {
    const go = () => { endSharing(room.song, room.role).then(() => { refreshQuietly(); toast({ text: owner ? 'The song is no longer online. It is still on this computer.' : 'You left the song. Your copy is still on this computer.' }); }).catch(toastError); };
    askSure(owner
      ? { title: 'Stop sharing this song?', text: 'It goes offline for everyone, with its messages and online versions, and out of its band. If you published it, that is taken down too. Everyone keeps the copy on their own computer.', action: 'Stop sharing', done: go }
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
      {owner && <InvitePeople to={{ song: room.song }} people={room.people} />}
      {owner && <BandAndPublish song={room.song} />}
      <div className="online-links"><button type="button" onClick={leave}>{owner ? 'Stop sharing' : 'Leave song'}</button></div>
    </div>
  );
}

/** Which band the song is in, and whether a mix of it is out. */
function BandAndPublish({ song: id }: { song: string }) {
  const bands = useOnline((s) => s.bands);
  const online = useOnline((s) => s.songs?.find((x) => x.id === id));
  const { busy, error, run } = useJob();
  const publish = () => void run(async () => { (await import('./Publish.tsx')).openPublish(id, online?.listen); });
  const move = (to: string) => void run(async () => { await moveToBand(id, to || null); await refreshLists(); });
  return (
    <section className="online-part">
      {bands.length > 0 && <Select label="Band" value={online?.band ?? ''} disabled={busy || !online} options={[{ value: '', label: 'In no band' }, ...bands.map((b) => ({ value: b.id, label: b.name }))]} onChange={move} />}
      {online?.band && <p className="dim">Everyone in the band can work on this song, also people who join later.</p>}
      <div className="online-head">
        <Button disabled={busy || !online} onClick={publish}>{online?.listen ? 'Change what is published' : 'Publish'}</Button>
        <span className="dim">{online?.listen ? 'A mix of this song is on your profile.' : 'Puts a finished mix on your profile. The song itself stays private.'}</span>
      </div>
      <Failed>{error}</Failed>
    </section>
  );
}

/** Sounds on their way. Only while the song first goes online does stopping mean taking it back. */
function Sending({ room: { upload, starting, problem, stuck, line, song: id } }: { room: Room }) {
  if (!upload && !problem && !starting && !stuck.length) return null;
  const cancel = () => { endSharing(id, 'owner', false).then(() => { refreshQuietly(); toast({ text: 'The song is only on this computer again.' }); }).catch(toastError); };
  return (
    <section className="online-part">
      <Failed>{problem}</Failed>
      <Failed>{stuckText(stuck)}</Failed>
      {stuck.length > 0 && <Button onClick={tryAgain}>Try again</Button>}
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
  const change = (work: () => Promise<unknown>) => void run(work);
  const warn = (what: string, links = 0) => {
    if (links) toast({ text: `${p.name} ${what}, but ${plural(links, 'invitation link')} to this song still ${links === 1 ? 'works' : 'work'}. If ${p.name} may have ${links === 1 ? 'it' : 'one'}, take ${links === 1 ? 'it' : 'them'} back under Share.`, closed() {} });
  };
  return (
    <li>
      <Face person={p} color={colorsOf(room.people).get(p.id)} />
      <span className="rows-main">{p.name}{me && ' (you)'}<Failed>{error}</Failed></span>
      {p.band ? <span className="dim">Can edit, through the band</span> : owner && p.role !== 'owner' ? (
        <>
          <Select hideLabel label={`What ${p.name} may do`} value={p.role} disabled={busy} options={ACCESS} onChange={(to) => change(async () => { const { links } = await setRole(room.song, p.id, to); if (to === 'listener') warn('can only listen now', links); })} />
          <IconButton icon="close" label={`Remove ${p.name}`} disabled={busy} onClick={() => change(async () => warn('is out', (await removeMember(room.song, p.id)).links))} />
        </>
      ) : <span className="dim">{ROLE[p.role]}</span>}
    </li>
  );
}
