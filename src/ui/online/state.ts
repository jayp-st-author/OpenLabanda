/** Who is signed in, their songs and invitations, and what goes on in the open song. */
import { create } from 'zustand';
import type { Band } from '../../online/bands.ts';
import type { Message } from '../../online/chat.ts';
import type { Invite } from '../../online/invites.ts';
import type { Me as Account, Person } from '../../online/people.ts';
import type { OnlineSong, Role, SongPerson } from '../../online/songs.ts';
import type { Heard } from '../../share/presence.ts';
import type { Outgoing } from './keep.ts';

/** A sound that didn't get through, or that nobody has online. `over`: it isn't tried again by itself. */
export interface Stuck { id: string; name: string; way: 'send' | 'get'; over: boolean }

export interface Me extends Account { id: string; email: string }

/** The open song, when it is also online. */
export interface Room {
  song: string;
  role: Role;
  line: 'online' | 'reconnecting' | 'offline';
  /** Edits the server hasn't got yet; counted while the line is down. */
  waiting: number;
  people: SongPerson[];
  /** Who has it open, by tab. */
  others: ReadonlyMap<string, Heard>;
  messages: Message[];
  outbox: Outgoing[];
  /** The time of the last message that was read. */
  seen: number;
  /** Bytes of sounds on their way up. */
  upload: { done: number; total: number } | null;
  /** It is only just going online, and its sounds aren't all there yet. */
  starting: boolean;
  /** Why sounds aren't going up, when waiting won't help. */
  problem: string;
  stuck: Stuck[];
}
interface Online {
  me: Me | null;
  songs: OnlineSong[] | null;
  bands: Band[];
  invites: Invite[];
  room: Room | null;
  chat: boolean;
}

const ME = 'openlab:me';
/** Known without a connection, so songs that are online open on a train too. */
const remembered = (): Me | null => {
  try { return JSON.parse(globalThis.localStorage?.getItem(ME) ?? 'null') as Me | null; } catch { return null; }
};
export const useOnline = create<Online>(() => ({ me: remembered(), songs: null, bands: [], invites: [], room: null, chat: false }));
export function setMe(me: Me | null): void {
  if (me) localStorage.setItem(ME, JSON.stringify(me)); else localStorage.removeItem(ME);
  useOnline.setState({ me });
}
export const setRoom = (change: Partial<Room>): void => useOnline.setState((s) => (s.room ? { room: { ...s.room, ...change } } : s));

// --- What people look like -------------------------------------------------------------------

// Far from the lavender of the studio's own playhead and the red of recording.
const COLORS = ['#f2b84b', '#4fc3b0', '#f08a5d', '#9ccc50', '#f07fb0', '#5fb0ee', '#d9a98a', '#d8dc6a'];
/** The same on every screen: from the account, and the next free one when two would get the same. */
export function colorsOf(people: readonly Pick<Person, 'id'>[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const { id } of [...people].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const from = [...id].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) % 9973, 7);
    const free = COLORS.map((_, i) => COLORS[(from + i) % COLORS.length]!).find((c) => ![...out.values()].includes(c));
    out.set(id, free ?? COLORS[from % COLORS.length]!);
  }
  return out;
}
export const initials = (name: string): string => {
  const words = name.trim().split(/\s+/);
  return [words[0], words.length > 1 ? words.at(-1) : ''].map((w) => [...w ?? ''][0] ?? '').join('').toUpperCase();
};

/** The connection in words, for the place where it says "Saved". Null for songs that are only here. */
export function lineText(room: Room | null, signedIn = true): string | null {
  if (!room) return null;
  const waiting = room.waiting ? `: ${room.waiting} ${room.waiting === 1 ? 'change' : 'changes'} waiting` : '';
  if (!signedIn) return `Signed out${waiting}`;
  if (room.line === 'online') {
    const unsent = room.stuck.filter((x) => x.way === 'send');
    if (room.problem || unsent.some((x) => x.over)) return 'Sounds not sent';
    if (room.upload?.total) return `Sending sounds, ${Math.floor(room.upload.done / room.upload.total * 100)} %`;
    if (unsent.length) return 'Sounds not sent';
    return room.stuck.length ? 'Sounds missing' : room.role === 'listener' ? 'Listen only' : 'Online';
  }
  return room.line === 'reconnecting' ? 'Reconnecting' : `Offline${waiting}`;
}
/** Which sounds are stuck, and what that means. */
export function stuckText(stuck: Stuck[]): string {
  return (['send', 'get'] as const).flatMap((way) => {
    const names = stuck.filter((x) => x.way === way).map((x) => `"${x.name}"`);
    if (!names.length) return [];
    const one = names.length === 1;
    const which = names.length > 4 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more sounds` : names.join(', ');
    return way === 'send' ? `${which} couldn't be sent, so the others don't hear ${one ? 'it' : 'them'} yet.` : `${which} couldn't be fetched, so ${one ? 'it stays' : 'they stay'} silent here.`;
  }).join(' ');
}
export const unread = (room: Room | null, me: Me | null): number => (
  room?.messages.filter((m) => m.at > room.seen && m.kind === 'text' && m.author !== me?.id).length ?? 0
);
