/**
 * The open song has an address, `#song/<id>`, on top of the Library's. So the browser's Back button leaves the song, and
 * Forward and a reload open it again. This file follows what is open; nobody else has to think of the address.
 */
import type { Id } from '../../model/types.ts';
import { useStudio } from '../../model/store.ts';
import { db, toast, toastError } from '../session.ts';
import { closeSong, KEEP_DAYS, openSaved, useApp } from '../song.ts';

/** On the browser's entries of songs that have the Library right below them. */
const ABOVE = { library: true };
const isAbove = (): boolean => !!(history.state as Partial<typeof ABOVE> | null)?.library;
const library = (): string => location.pathname + location.search;
const addressOf = (id: Id): string => `#song/${encodeURIComponent(id)}`;

const openSong = (): Id | null => (useApp.getState().screen === 'studio' ? useStudio.getState().project.id : null);
function askedFor(): Id | null {
  const id = /^#song\/(.+)$/.exec(location.hash)?.[1];
  try { return id ? decodeURIComponent(id) : null; } catch { return id!; }
}

/** The person went somewhere in the browser's history, and the studio is following. */
let following = false;
/** They went on in the meantime. */
let again = false;
/** On the way back to the Library's entry, which takes the browser a moment. */
let leaving: ReturnType<typeof setTimeout> | undefined;
let wake = (): void => {};

/** Make the address say what is open. */
function tell(): void {
  if (following || leaving) return;
  const id = openSong();
  const at = askedFor();
  if (id === at) return;
  if (id && at) history.replaceState(history.state, '', addressOf(id));
  else if (id) history.pushState(ABOVE, '', addressOf(id));
  else if (isAbove()) {
    leaving = setTimeout(landed, 1000);
    history.back();
  } else history.replaceState(null, '', library());
}
function landed(): void {
  clearTimeout(leaving);
  leaving = undefined;
  tell();
}

async function openAsked(id: Id): Promise<void> {
  if ((await db.list()).some((s) => s.id === id)) { await openSaved(id); return; }
  const text = 'The song at this address isn\'t in your Library. It may be under Deleted songs, or in another browser or on another device.';
  if (openSong()) toast({ text, tone: 'error' }); else useApp.setState({ notice: text });
}

/** Make the studio show what the address says. */
async function follow(): Promise<void> {
  if (following) { again = true; return; }
  following = true;
  do {
    again = false;
    const at = askedFor();
    // Other addresses, such as an invitation, belong to somebody else, and the song stays open.
    if (at === openSong() || (!at && location.hash)) continue;
    // Only until it is open or closed: its sounds may take a while, and somebody may go back before they are here.
    const there = new Promise<void>((resolve) => { wake = resolve; });
    await Promise.race([(at ? openAsked(at) : closeSong()).catch(toastError), there]);
  } while (again);
  following = false;
  // A song that couldn't be left or opened puts the address back.
  tell();
}

export function watchAddress(): () => void {
  let shown = openSong();
  const off = useApp.subscribe(() => {
    if (openSong() === shown) return;
    shown = openSong();
    wake();
    tell();
  });
  const onMove = () => { if (leaving) landed(); else void follow(); };
  window.addEventListener('popstate', onMove);
  return () => { off(); window.removeEventListener('popstate', onMove); };
}

/** For the start of the studio: the Library, or the song the address asks for. */
export async function openAddress(): Promise<void> {
  await db.expireDeleted(KEEP_DAYS * 86_400_000).catch(console.error);
  const id = askedFor();
  if (!id) return;
  if (!isAbove()) {
    history.replaceState(null, '', library());
    history.pushState(ABOVE, '', addressOf(id));
  }
  await follow();
}
