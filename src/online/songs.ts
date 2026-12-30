import type { Project } from '../model/types.ts';
import { applyBatch, checkShared } from '../share/batch.ts';
import type { Change } from '../share/changes.ts';
import type { Batch, Numbered, Snapshot } from '../share/session.ts';
import { ask, client, person, read, Refused, write } from './client.ts';
import type { Access } from './invites.ts';
import type { Person } from './people.ts';

export type Role = 'owner' | Access;
/** `folded`: only set for copies from before joining. `at`: when it was last changed, in ms. `listen`: where it is published. `from`: what it is a copy of. */
export interface OnlineSong { folded?: boolean; id: string; name: string; owner: string; role: Role; at: number; band?: string; listen?: string; from?: { name: string; by: string } }
/** `band`: in the song because of its band. */
export type SongPerson = Person & { role: Role; band?: boolean };
export interface OnlineVersion { id: string; name: string | null; number: number; author: string; at: number }

const ROLES = ['owner', 'editor', 'listener'];
/** The owner first, then by name. */
export const peopleOf = (rows: Record<string, { role: Role; name: string; band?: string }> | null): SongPerson[] => Object.entries(rows ?? {})
  .filter(([, m]) => ROLES.includes(m?.role)).map(([id, { role, name, band }]) => ({ id, role, name: String(name), ...(band ? { band: true } : {}) }))
  .sort((a, b) => Number(b.role === 'owner') - Number(a.role === 'owner') || a.name.localeCompare(b.name));
export const songPeople = async (song: string) => peopleOf(await read(`members/${song}`));

/** `known`: from the last time, for those that can't be read just now. */
export async function songs(known: readonly OnlineSong[] = []): Promise<OnlineSong[]> {
  const mine = Object.entries(await read<Record<string, Role>>(`mine/${(await person()).uid}`) ?? {});
  let failed = 0;
  const about = async ([id, role]: [string, Role]): Promise<OnlineSong[]> => {
    try {
      const song = await read<{ title: string; by: string; into?: { song: string; number: number }; band?: string; listen?: string; from?: { name: string; by: string } }>(`songs/${id}`);
      if (!song) return [];
      // Get the time and edit number together, without the list of edits.
      const edits = song.into && await read<{ at: number; last: number }>(`edits/${id}`, { orderBy: '"$key"', endAt: '"last"' });
      const at = song.into ? edits?.at : await read<number>(`edits/${id}/at`);
      const folded = song.into && edits?.last === song.into.number && mine.some(([s]) => s === song.into!.song);
      const name = song.into && !folded && !song.title.endsWith(' (my version)') ? song.title + ' (my version)' : song.title;
      return [{ id, role, name, owner: song.by, at: at ?? 0, band: song.band, listen: song.listen, from: song.from, folded }];
    } catch (e) {
      // Taken out of it just now.
      if (e instanceof Refused && e.status === 403) return [];
      // One of hundreds mustn't take the others with it. When it is all of them, nothing is known.
      if (++failed === mine.length) throw e;
      return known.filter((s) => s.id === id);
    }
  };
  // Someone can have hundreds, and a browser gives up when it has too many requests at once.
  const all: OnlineSong[] = [];
  for (let i = 0; i < mine.length; i += 50) all.push(...(await Promise.all(mine.slice(i, i + 50).map(about))).flat());
  return all.sort((a, b) => b.at - a.at);
}
/** `links`: how many open invitation links there are, with which they could leave and come in anew. */
export const setRole = (song: string, who: string, role: Access) => ask<{ links?: number }>('role', { song, person: who, role });
/** Also how someone leaves by themselves. `links`: how many open invitation links could let them in again. */
export const removeMember = (song: string, who: string) => ask<{ links?: number }>('remove', { song, person: who });
/** Automatic cleanup passes the account that started the unfinished upload. */
export const deleteSong = (song: string, { as, signal, copy }: { as?: string; signal?: AbortSignal; copy?: boolean } = {}) => ask('delete', { song, copy }, { as, signal });
export const setTitle = (song: string, title: string) => ask('title', { song, title });

/** In ms. Whoever put a song online without what is in it won't come back to it after this long. */
const LEFT = 3_600_000;
/**
 * Puts a song online without its sounds. Send those with `upload`. `as`: only while that person is signed in. The same
 * `key` never makes a second one: `there` says that it was online before, and nothing in it is changed. `begun`: this
 * browser asked for it earlier and may not have heard the answer.
 */
export async function newSong(doc: Project, as?: string, key?: string, begun = false): Promise<{ song: string; there: boolean }> {
  const project = checkShared(doc);
  const { song, since } = await ask<{ song: string; since?: number }>('create', { title: project.name, ...(key && { key }) }, { as });
  if (since !== undefined) {
    if (await read(`saves/${song}/base/key`)) return { song, there: true };
    // ponytail: two that find the same one left behind in the same second would both fill it. The doorman would have to say who may.
    if (!begun && since > Date.now() - LEFT) throw new Error('This song is just going online from another device. Try again later.');
  }
  try { await saveVersion(song, { project, number: 0 }); } catch (e) {
    await deleteSong(song, { as }).catch(() => {});
    throw e;
  }
  return { song, there: false };
}

// --- Versions --------------------------------------------------------------------------------

/** Everything about a song is stored as text: the database would drop what is empty or null, and doesn't allow every name. */
const LARGEST = 5_000_000;
/** Without a title it is where new people start, and only the owner can save one. */
export async function saveVersion(song: string, state: Snapshot, title?: string, key: string = crypto.randomUUID()): Promise<void> {
  const { fb } = await client();
  const project = JSON.stringify(state.project);
  if (project.length > LARGEST) throw new Error('This song is too large to keep online, even without its sounds.');
  const by = (await person()).uid;
  await write({
    [`saves/${song}/list/${key}`]: { number: state.number, by, at: fb.serverTimestamp(), ...(title ? { name: title } : {}) },
    [`saves/${song}/songs/${key}`]: project, ...(title ? {} : { [`saves/${song}/base`]: { key, number: state.number } }),
  });
}
export async function versions(song: string): Promise<(OnlineVersion & { base: boolean })[]> {
  const [list, base] = await Promise.all([read<Record<string, { number: number; by: string; at: number; name?: string }>>(`saves/${song}/list`), read<string>(`saves/${song}/base/key`)]);
  return Object.entries(list ?? {}).map(([id, { number, by, at, name }]) => ({ id, number, author: by, at, name: name ?? null, base: id === base })).sort((a, b) => b.at - a.at);
}
export const version = async (song: string, id: string): Promise<Project> => checkShared(JSON.parse(await read<string>(`saves/${song}/songs/${id}`) ?? 'null'));
/** Only the owner can, and not the one that new people start from. */
export const deleteVersion = (song: string, id: string) => write({ [`saves/${song}/list/${id}`]: null, [`saves/${song}/songs/${id}`]: null });
/** Those that saved themselves: only the newest stay, the one that new people start from among them. */
const KEEP = 20;
export async function dropOldVersions(song: string): Promise<void> {
  for (const { id } of (await versions(song)).filter((v) => !v.name && !v.base).slice(KEEP - 1)) await deleteVersion(song, id);
}
/** The number of the version that new people start from. */
export const savedNumber = async (song: string): Promise<number> => await read<number>(`saves/${song}/base/number`) ?? 0;

// --- Edits -----------------------------------------------------------------------------------

/** The rules take the next number only once, also when the sender lost the reply. */
export function editRow(batch: Batch, number: number, me: string, at: unknown) {
  return {
    last: number, at, [`list/${number}`]: { client: batch.client, n: batch.n, by: me, changes: JSON.stringify(batch.changes) },
    [`clients/${batch.client}`]: { uid: me, n: batch.n },
  };
}

export interface BatchRow { client: string; n: number; by: string; changes: string }
/** Someone else's edit. One that can't be read still has its number, and then changes nothing. */
export function batchOf(number: number, row: BatchRow): Numbered {
  let changes: Change[] | null = null;
  try { changes = JSON.parse(row.changes) as Change[]; } catch { /* It stays as it is: `applyBatch` leaves out what isn't a list of changes. */ }
  return { number, client: row.client, n: row.n, changes: changes as Change[] };
}
/** From where new people start, and everything since. */
export async function openSong(song: string): Promise<Snapshot & { base: Project }> {
  const base = await read<{ key: string; number: number }>(`saves/${song}/base`);
  if (!base) throw new Error('This song never got online completely. Ask its owner to share it again.');
  const project = await version(song, base.key);
  const state = { project, base: project, number: base.number };
  const rows = await read<Record<string, BatchRow | null>>(`edits/${song}/list`, { orderBy: '"$key"', startAt: `"${base.number + 1}"` });
  for (const [number, row] of Object.entries(rows ?? {}).sort(([a], [b]) => Number(a) - Number(b))) {
    // The numbers have no gaps. The database fills what comes before with null when it answers with a list.
    if (!row || Number(number) !== state.number + 1) continue;
    state.project = applyBatch(state.project, batchOf(Number(number), row).changes) ?? state.project;
    state.number = Number(number);
  }
  return state;
}
