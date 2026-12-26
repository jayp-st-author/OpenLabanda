/** The songs of the Library: those in this browser and those online, in one list to search and sort. */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Id } from '../../model/types.ts';
import type { OnlineSong } from '../../online/songs.ts';
import type { SongAbout } from '../../storage/about.ts';
import type { DeletedInfo, ProjectInfo } from '../../storage/db.ts';
import { formatTime, formatWhen, plural } from '../format.ts';
import type { Link } from '../online/keep.ts';
import { db } from '../session.ts';

export interface Entry {
  key: string;
  /** Null for a song that is only online so far. */
  id: Id | null;
  name: string;
  /** What the list shows and sorts by, in ms. */
  at: number;
  createdAt: number;
  savedAt: number;
  about?: SongAbout;
  online?: OnlineSong;
  /** What a search looks in. */
  words: string;
}
export type View = 'all' | 'bandlab' | 'shared' | 'together' | 'deleted';
export type Sort = 'changed' | 'name' | 'newest';

/** Without capitals and accents, so nobody has to type them. */
const plain = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export function entriesOf(songs: readonly ProjectInfo[], online: readonly OnlineSong[], links: readonly Pick<Link, 'id' | 'song'>[]): Entry[] {
  const byId = new Map(online.map((s) => [s.id, s]));
  const linked = new Map(links.map((l) => [l.id, byId.get(l.song)]));
  const here = songs.map((s): Entry => {
    const shared = linked.get(s.id);
    if (shared) byId.delete(shared.id);
    const { id, savedAt, about, createdAt = savedAt } = s;
    const name = shared?.name ?? s.name;
    return {
      key: id, id, name, savedAt, createdAt, about, online: shared,
      at: shared ? Math.max(shared.at, savedAt) : about?.cameAt ?? savedAt,
      words: plain([name, shared?.owner, ...about?.people ?? []].join('\n')),
    };
  });
  const elsewhere = [...byId.values()].map((s): Entry => ({ key: `online ${s.id}`, id: null, name: s.name, at: s.at, createdAt: s.at, savedAt: s.at, online: s, words: plain(`${s.name}\n${s.owner}`) }));
  return [...here, ...elsewhere];
}

const IN: Record<View, (e: Entry) => boolean> = {
  all: () => true, bandlab: (e) => !!e.about?.isImport, shared: (e) => !!e.online && e.online.role !== 'owner',
  together: (e) => !!e.online && e.online.role !== 'listener', deleted: () => false,
};
const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const ORDER: Record<Sort, (a: Entry, b: Entry) => number> = {
  changed: (a, b) => b.at - a.at, name: (a, b) => names.compare(a.name, b.name), newest: (a, b) => b.createdAt - a.createdAt,
};
export function arrange(entries: readonly Entry[], view: View, sort: Sort, search: string): Entry[] {
  const wanted = plain(search).split(/\s+/).filter(Boolean);
  return entries.filter((e) => IN[view](e) && wanted.every((w) => e.words.includes(w))).sort(ORDER[sort]);
}

const peopleText = ([first, ...others]: readonly string[]): string => (others.length ? `${first} + ${plural(others.length, 'other')}` : first ?? '');
/** The line under the name, without what isn't known. `way`: it is only on its way online. */
export function lineOf({ at, about, online }: Entry, way = ''): string {
  const tempo = about && [`${Math.round(about.bpm * 100) / 100} BPM`, about.key].filter(Boolean).join(', ');
  return [
    online ? online.owner : peopleText(about?.people ?? []), at > 0 && formatWhen(at), !!about?.length && formatTime(about.length, 0), tempo,
    way || (online && (online.role === 'listener' ? 'Online, listen only' : 'Online')),
  ].filter(Boolean).join(' · ');
}

/** Milliseconds between two looks at the list while old songs are being filled in. */
const PAUSE = 500;

/** What is in this browser, looked at again whenever another tab changed it. */
export function useSongs() {
  const [songs, setSongs] = useState<ProjectInfo[] | null>(null);
  const [bin, setBin] = useState<{ songs: DeletedInfo[]; size: number }>({ songs: [], size: 0 });
  /** Why the songs can't be shown. They are not gone then, so this must not look like an empty Library. */
  const [problem, setProblem] = useState('');
  const newest = useRef(0);
  const refresh = useCallback(() => {
    // An older look must not come in after a newer one.
    const mine = ++newest.current;
    const show = <T,>(set: (value: T) => void) => (value: T) => { if (mine === newest.current) set(value); };
    db.deleted().then(show(setBin), console.error);
    return db.list().then(show((list) => { setSongs(list); setProblem(''); }), show((e: Error) => { console.error(e); setProblem(e.message); }));
  }, []);
  useEffect(() => {
    const gone = new AbortController();
    let looked = 0;
    void refresh().then(() => db.fillAbout(() => {
      if (gone.signal.aborted || performance.now() - looked < PAUSE) return;
      looked = performance.now();
      void refresh();
    }, gone.signal)).then(() => { if (looked && !gone.signal.aborted) void refresh(); }, console.error);
    const look = () => { if (document.visibilityState !== 'hidden') void refresh(); };
    const stop = db.watch(look);
    document.addEventListener('visibilitychange', look);
    return () => { gone.abort(); stop(); document.removeEventListener('visibilitychange', look); };
  }, [refresh]);
  return { songs, problem, bin, refresh };
}
