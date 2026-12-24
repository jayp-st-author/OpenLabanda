/** Versions everyone in the song sees, under the ones that are only on this computer. */
import { useEffect, useState } from 'react';
import { deleteVersion, type OnlineVersion, versions } from '../../online/songs.ts';
import { run } from '../actions.ts';
import { Button, IconButton } from '../controls.tsx';
import { closeDialog } from '../dialogs/ask.tsx';
import { formatWhen } from '../format.ts';
import { Failed, useJob } from './bits.tsx';
import { goBackOnline } from './room.ts';
import { useOnline } from './state.ts';

export function OnlineVersions() {
  const song = useOnline((s) => s.room?.song);
  const room = useOnline((s) => s.room);
  const [list, setList] = useState<OnlineVersion[] | null>(null);
  const [failed, setFailed] = useState('');
  const { busy, error, run: work } = useJob();
  useEffect(() => { if (song) versions(song).then(setList, () => setFailed('There is no connection, so the online versions can\'t be shown.')); }, [song]);
  if (!room) return null;
  const nameOf = (id: string | null) => room.people.find((p) => p.id === id)?.name ?? (id && room.names[id]);
  return (
    <section className="online-part" aria-label="Online versions">
      <h3>Online, for everyone in the song</h3>
      <Failed>{failed || error}</Failed>
      {list?.length === 0 && <p className="dim">None yet.</p>}
      <ul className="rows">
        {list?.map((v) => (
          <li key={v.id}>
            <span className="rows-main">{v.name ?? 'Saved by itself'}<small className="dim">{[formatWhen(v.at), nameOf(v.author)].filter(Boolean).join(', by ')}</small></span>
            {room.role !== 'listener' && <Button aria-label={`Go back to ${v.name ?? formatWhen(v.at)}`} onClick={() => { closeDialog(); run(goBackOnline(v.id)); }}>Go back to this</Button>}
            {room.role === 'owner' && <IconButton icon="close" label={`Delete the online version ${v.name ?? formatWhen(v.at)}`} disabled={busy} onClick={() => void work(async () => { await deleteVersion(v.id); setList((all) => all?.filter((x) => x.id !== v.id) ?? null); })} />}
          </li>
        ))}
      </ul>
    </section>
  );
}
