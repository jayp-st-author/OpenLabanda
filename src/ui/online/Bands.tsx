/** Bands: a fixed group that shares songs, with one chat. The Library shows `BandLinks` and `BandPage`, and dialogs do elsewhere. */
import { useEffect, useState } from 'react';
import { type Band, bandPicture, changeBand, deleteBand, leaveBand, makeBand, type Mate, moveToBand, watchBand } from '../../online/bands.ts';
import { type Message, post } from '../../online/chat.ts';
import { useStudio } from '../../model/store.ts';
import { Button, Dialog, IconButton } from '../controls.tsx';
import { askSure, closeDialog, showDialog } from '../dialogs/ask.tsx';
import { plural } from '../format.ts';
import { toast, toastError } from '../toast.ts';
import { Face, Failed, Text, useJob } from './bits.tsx';
import { Talk } from './Chat.tsx';
import { InvitePeople } from './Invite.tsx';
import type { Outgoing } from './keep.ts';
import { BandFace, PictureField } from './Picture.tsx';
import { refreshLists, refreshQuietly } from './session.ts';
import { OnlineSongs } from './Songs.tsx';
import { colorsOf, useOnline } from './state.ts';

export const openBand = (id: string): void => showDialog(<BandDialog id={id} />);

/** My bands. Nothing while there is none. `current`: the one whose page is shown. */
export function BandLinks({ open = openBand, current }: { open?(id: string): void; current?: string | null }) {
  const bands = useOnline((s) => s.bands);
  if (!bands.length) return null;
  return (
    <ul className="band-links" aria-label="Bands">
      {bands.map((b) => <li key={b.id}><button type="button" aria-current={b.id === current ? 'page' : undefined} onClick={() => open(b.id)}><BandFace band={b} /><span>{b.name}</span></button></li>)}
    </ul>
  );
}

export function BandsDialog() {
  const some = useOnline((s) => s.bands.length > 0);
  useEffect(refreshQuietly, []);
  return (
    <Dialog title="Bands" onClose={closeDialog}>
      <div className="form">
        <p>Everyone in a band can work on the songs that are in it. A band has a chat of its own.</p>
        {!some && <p className="dim">You are in no band yet.</p>}
        <BandLinks />
        <Button primary icon="plus" onClick={() => showDialog(<EditBandDialog />)}>New band</Button>
      </div>
    </Dialog>
  );
}

/** Without a `band` a new one. `done`: where to go afterwards, instead of to the band's dialog. */
export function EditBandDialog({ band, done = openBand }: { band?: Band; done?(id: string): void }) {
  const [name, setName] = useState(band?.name ?? '');
  const [picture, setPicture] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  useEffect(() => { if (band) bandPicture(band).then((x) => setPicture((now) => now ?? x), console.debug); }, []);
  const { busy, error, run } = useJob();
  const back = () => { if (band) done(band.id); else closeDialog(); };
  const save = () => void run(async () => {
    const id = band?.id ?? await makeBand(name, picture);
    if (band) await changeBand(id, { name, ...(changed ? { picture } : {}) });
    await refreshLists();
    done(id);
  });
  return (
    <Dialog title={band ? 'Change the band' : 'New band'} onClose={closeDialog}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); if (name.trim()) save(); }}>
        <Text label="Name of the band" autoComplete="off" required maxLength={80} value={name} onChange={setName} />
        <PictureField value={picture} name={name} onChange={(to) => { setPicture(to); setChanged(true); }} />
        <Failed>{error}</Failed>
        <div className="ctl-dialog-actions"><Button onClick={back}>Cancel</Button><Button primary type="submit" disabled={busy || !name.trim()}>{band ? 'Save' : 'Create band'}</Button></div>
      </form>
    </Dialog>
  );
}

export function BandDialog({ id }: { id: string }) {
  const name = useOnline((s) => s.bands.find((b) => b.id === id)?.name);
  return <Dialog title={name ?? 'Band'} onClose={closeDialog} wide><BandPage id={id} left={() => showDialog(<BandsDialog />)} /></Dialog>;
}

/**
 * Everything about one band. `left`: where to go when it is over, because this person left it or it was deleted.
 * `edited`: where to go after changing its name or picture.
 */
export function BandPage({ id, left, edited }: { id: string; left?(): void; edited?(): void }) {
  const band = useOnline((s) => s.bands.find((b) => b.id === id));
  const me = useOnline((s) => s.me);
  const [people, setPeople] = useState<Mate[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [gone, setGone] = useState(false);
  const { busy, error, run } = useJob();
  useEffect(() => {
    setGone(false);
    setPeople([]);
    setMessages([]);
    refreshQuietly();
    return watchBand(id, { people: setPeople, messages: setMessages, gone: () => { setGone(true); refreshQuietly(); } });
  }, [id]);
  if (gone) return <p role="status">You are no longer in this band, or it was deleted. Your own songs are still yours.</p>;
  if (!band) return <p role="status">The band shows once there is a connection.</p>;
  const owner = band.role === 'owner';
  const over = (work: Promise<unknown>, text: string) => { work.then(() => { refreshQuietly(); toast({ text }); left?.(); }).catch(toastError); };
  const remove = (p: Mate) => void run(async () => {
    const { links = 0 } = await leaveBand(id, p.id);
    if (links) toast({ text: `${p.name} is out, but ${plural(links, 'invitation link')} to this band still ${links === 1 ? 'works' : 'work'}. If ${p.name} may have one, take ${links === 1 ? 'it' : 'them'} back.`, closed() {} });
  });
  return (
    <div className="form band">
      <div className="online-head">
        <BandFace band={band} size={72} />
        <span className="rows-main"><b>{band.name}</b><small className="dim">{people.length ? plural(people.length, 'person', 'people') : ''}</small></span>
        {owner && <Button icon="pencil" onClick={() => showDialog(<EditBandDialog band={band} done={edited} />)}>Change name or picture</Button>}
      </div>
      <section className="online-part online-list"><h3>Songs</h3><OnlineSongs band={id} /><ShareOpenSong band={band} /></section>
      <section className="online-part"><h3>Chat</h3><BandChat id={id} people={people} messages={messages} /></section>
      <section className="online-part">
        <h3>People</h3>
        <ul className="rows">
          {people.map((p) => (
            <li key={p.id}>
              <Face person={p} color={colorsOf(people).get(p.id)} />
              <span className="rows-main">{p.name}{p.id === me?.id && ' (you)'}</span>
              {p.role === 'owner' ? <span className="dim">Owner</span> : owner && <IconButton icon="close" label={`Remove ${p.name} from the band`} disabled={busy} onClick={() => remove(p)} />}
            </li>
          ))}
        </ul>
        <Failed>{error}</Failed>
      </section>
      {owner && <InvitePeople to={{ band: id }} people={people} />}
      <div className="online-links">
        {owner
          ? <button type="button" onClick={() => askSure({ title: `Delete ${band.name}?`, text: 'Its chat goes for good. Every song goes back to the person who owns it, with everything in it. Only people who were invited to a song by name stay in it.', action: 'Delete band', done: () => over(deleteBand(id), 'The band is gone. Every song is with its owner.') })}>Delete band</button>
          : <button type="button" onClick={() => askSure({ title: `Leave ${band.name}?`, text: 'Your own songs go with you. You no longer see the band\'s other songs, unless someone invited you to them by name. To come back you need a new invitation.', action: 'Leave band', done: () => over(leaveBand(id, me!.id), 'You left the band.') })}>Leave band</button>}
      </div>
    </div>
  );
}

/** The open song, when it is mine and online, can go in from here. */
function ShareOpenSong({ band }: { band: Band }) {
  const room = useOnline((s) => s.room);
  const songs = useOnline((s) => s.songs);
  const name = useStudio((s) => s.project.name);
  const { busy, error, run } = useJob();
  if (room?.role !== 'owner' || songs?.find((s) => s.id === room.song)?.band === band.id) return null;
  return <><Button disabled={busy} onClick={() => void run(async () => { await moveToBand(room.song, band.id); await refreshLists(); })}>{`Move "${name}" into the band`}</Button><Failed>{error}</Failed></>;
}

function BandChat({ id, people, messages }: { id: string; people: Mate[]; messages: Message[] }) {
  const me = useOnline((s) => s.me);
  const [waiting, setWaiting] = useState<Outgoing[]>([]);
  const send = (text: string, key: string = crypto.randomUUID()) => {
    const name = people.find((p) => p.id === me?.id)?.name;
    if (!me || !name) { toast({ text: 'There is no connection, so the message wasn\'t sent.', tone: 'error', actions: [{ label: 'Send again', run: () => send(text, key) }] }); return; }
    setWaiting((all) => [...all, { key, text, at: new Date().toISOString() }]);
    post(id, { id: me.id, name }, text, key, 'talk')
      .catch((e) => { console.debug('Online:', e); toast({ text: 'The message wasn\'t sent.', tone: 'error', actions: [{ label: 'Send again', run: () => send(text, key) }] }); })
      .finally(() => setWaiting((all) => all.filter((m) => m.key !== key)));
  };
  const known = new Set(messages.map((m) => m.key));
  return <div className="chat band-chat"><Talk about="the band" empty="No messages yet." people={people} messages={messages} outbox={waiting.filter((m) => !known.has(m.key))} send={send} /></div>;
}
