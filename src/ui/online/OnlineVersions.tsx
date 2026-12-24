/** Versions everyone in the song sees, under the ones that are only on this computer. */
import { useEffect, useState } from 'react';
import { type OnlineVersion, versions } from '../../online/songs.ts';
import { run } from '../actions.ts';
import { Button } from '../controls.tsx';
import { closeDialog } from '../dialogs/ask.tsx';
import { formatWhen } from '../format.ts';
import { Failed } from './bits.tsx';
import { goBackOnline } from './room.ts';
import { useOnline } from './state.ts';

export function OnlineVersions() {
  const song = useOnline((s) => s.room?.song);
  const room = useOnline((s) => s.room);
  const [list, setList] = useState<OnlineVersion[] | null>(null);
  const [failed, setFailed] = useState('');
  useEffect(() => { if (song) versions(song).then(setList, () => setFailed('There is no connection, so the online versions can\'t be shown.')); }, [song]);
  if (!room) return null;
  const nameOf = (id: string | null) => room.people.find((p) => p.id === id)?.name ?? (id && room.names[id]);
  return (
    <section className="online-part" aria-label="Online versions">
      <h3>Online, for everyone in the song</h3>
      <Failed>{failed}</Failed>
      {list?.length === 0 && <p className="dim">None yet.</p>}
      <ul className="rows">
        {list?.map((v) => (
          <li key={v.id}>
            <span className="rows-main">{v.name ?? 'Saved by itself'}<small className="dim">{[formatWhen(v.at), nameOf(v.author)].filter(Boolean).join(', by ')}</small></span>
            {room.role !== 'listener' && <Button aria-label={`Go back to ${v.name ?? formatWhen(v.at)}`} onClick={() => { closeDialog(); run(goBackOnline(v.id)); }}>Go back to this</Button>}
          </li>
        ))}
      </ul>
    </section>
  );
}
