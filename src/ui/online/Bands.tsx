/** Bands: people who share songs without inviting each other every time. */
import { useCallback, useEffect, useState } from 'react';
import { type Band, bands, leaveBand, makeBand, removeFromBand, renameBand } from '../../online/bands.ts';
import { setBand } from '../../online/songs.ts';
import { useStudio } from '../../model/store.ts';
import { Button, Dialog, IconButton } from '../controls.tsx';
import { askSure, askText, closeDialog, showDialog } from '../dialogs/ask.tsx';
import { plural } from '../format.ts';
import { toastError } from '../toast.ts';
import { Face, Failed, Text, useJob } from './bits.tsx';
import { InvitePeople } from './Invite.tsx';
import { currentPeople } from './room.ts';
import { refreshLists, refreshQuietly } from './session.ts';
import { OnlineSongs } from './Songs.tsx';
import { useOnline } from './state.ts';

function useBands() {
  const [list, setList] = useState<Band[] | null>(null);
  const [failed, setFailed] = useState('');
  const load = useCallback(() => bands().then((b) => { setList(b); setFailed(''); }, () => setFailed('There is no connection, so your bands can\'t be shown.')), []);
  useEffect(() => { void load(); }, [load]);
  return { list, failed, load };
}

export function BandsDialog() {
  const { list, failed } = useBands();
  const [title, setTitle] = useState('');
  const { busy, error, run } = useJob();
  const make = () => void run(async () => { const id = await makeBand(title.trim()); showDialog(<BandDialog id={id} />); });
  return (
    <Dialog title="Bands" onClose={closeDialog}>
      <div className="form">
        <p>Everyone in a band can edit the songs that are shared with it.</p>
        <Failed>{failed}</Failed>
        <ul className="rows">
          {list?.map((b) => (
            <li key={b.id}>
              <span className="rows-main">{b.name}<small className="dim">{plural(b.people.length, 'person', 'people')}</small></span>
              <Button aria-label={`Open ${b.name}`} onClick={() => showDialog(<BandDialog id={b.id} />)}>Open</Button>
            </li>
          ))}
        </ul>
        <form className="online-invite" onSubmit={(e) => { e.preventDefault(); if (title.trim()) make(); }}>
          <Text label="Name of a new band" maxLength={80} autoComplete="off" value={title} onChange={setTitle} />
          <Button primary type="submit" disabled={busy || !title.trim()}>Create band</Button>
        </form>
        <Failed>{error}</Failed>
      </div>
    </Dialog>
  );
}

export function BandDialog({ id }: { id: string }) {
  const { list, failed, load } = useBands();
  const me = useOnline((s) => s.me);
  const room = useOnline((s) => s.room);
  const songs = useOnline((s) => s.songs);
  const open = useStudio((s) => s.project.name);
  const { busy, error, run } = useJob();
  useEffect(refreshQuietly, []);
  const band = list?.find((b) => b.id === id);
  const back = () => showDialog(<BandsDialog />);
  if (!band) return <Dialog title="Band" onClose={closeDialog}>{list ? <p>You are no longer in this band.</p> : failed ? <Failed>{failed}</Failed> : <p role="status">Looking for the band</p>}</Dialog>;
  const admin = band.people.some((p) => p.id === me?.id && p.admin);
  const share = room?.role === 'owner' && songs?.find((s) => s.id === room.song)?.band !== id;
  const after = (work: () => Promise<unknown>) => () => { work().then(() => { refreshQuietly(); back(); }).catch(toastError); };
  return (
    <Dialog title={band.name} onClose={closeDialog}>
      <div className="form">
        <section className="online-part">
          <h3>People</h3>
          <ul className="rows">
            {band.people.map((p) => (
              <li key={p.id}>
                <Face person={p} />
                <span className="rows-main">{p.name}{p.id === me?.id && ' (you)'}<small className="dim">@{p.handle}</small></span>
                {p.admin && <span className="dim">Runs the band</span>}
                {admin && p.id !== me?.id && <IconButton icon="close" label={`Remove ${p.name} from the band`} disabled={busy} onClick={() => void run(async () => { await removeFromBand(id, p.id); await load(); })} />}
              </li>
            ))}
          </ul>
        </section>
        {admin && <InvitePeople target={{ band: id }} />}
        <section className="online-part">
          <h3>Songs</h3>
          <OnlineSongs band={id} />
          {share && <Button disabled={busy} onClick={() => void run(async () => { await setBand(room.song, id); await refreshLists(); currentPeople(); })}>Share "{open}" with the band</Button>}
        </section>
        <Failed>{error}</Failed>
        <div className="online-links">
          <button type="button" onClick={back}>All bands</button>
          {admin && <button type="button" onClick={() => askText({ title: 'Rename band', label: 'Name', value: band.name, action: 'Rename', done: (name) => { renameBand(id, name.slice(0, 80)).then(() => showDialog(<BandDialog id={id} />)).catch(toastError); } })}>Rename band</button>}
          <button type="button" onClick={() => askSure({ title: `Leave ${band.name}?`, text: band.people.length > 1 ? 'You no longer see the band\'s songs, unless they are yours or someone invited you to them.' : 'You are the last one, so the band will be gone. Your songs stay.', action: 'Leave band', done: after(() => leaveBand(id)) })}>Leave band</button>
        </div>
      </div>
    </Dialog>
  );
}
