/**
 * The open song has an address, `#song/<id>`, on top of the Library's. So the browser's Back button leaves the song, and
 * Forward and a reload open it again. A band's page in the Library has one too, `#band/<id>`, between the two. This file
 * follows what is open; nobody else has to think of the address.
 */
import { create } from 'zustand';
import { onlineAvailable } from '../../online/config.ts';
import type { Id } from '../../model/types.ts';
import { useStudio } from '../../model/store.ts';
import { closeDialog } from '../dialogs/ask.tsx';
import { offerPresetLink } from '../dock/PresetLinkDialog.tsx';
import { PRESET_HASH } from '../dock/presetLink.ts';
import { db, toast, toastError } from '../session.ts';
import { closeSong, KEEP_DAYS, openSaved, useApp } from '../song.ts';

/** On the browser's entries of songs and bands that have the Library below them. */
const ABOVE = { library: true };
const isAbove = (): boolean => !!(history.state as Partial<typeof ABOVE> | null)?.library;
const library = (): string => location.pathname + location.search;
const addressOf = (id: Id): string => `#song/${encodeURIComponent(id)}`;

/** The band whose page the Library shows, also while a song is open over it. */
export const useBand = create<{ id: string | null }>(() => ({ id: null }));
/** Null: the Library's own lists. */
export function showBand(id: string | null): void {
  useBand.setState({ id });
  tell();
}
/** Without the online settings it is an address like any other that means nothing here. */
const askedBand = (): string | null => (onlineAvailable && /^#band\/([0-9a-f-]{36})$/.exec(location.hash)?.[1]) || null;

const openSong = (): Id | null => (useApp.getState().screen === 'studio' ? useStudio.getState().project.id : null);
function askedFor(): Id | null {
  const id = /^#song\/(.+)$/.exec(location.hash)?.[1];
  try { return id ? decodeURIComponent(id) : null; } catch { return id!; }
}

/** An invitation, a published song or a preset. */
const isForeign = (): boolean => !!location.hash && !askedFor() && !askedBand();

function takePresetAddress(): Promise<void> | undefined {
  const hash = location.hash;
  if (!hash.startsWith(PRESET_HASH)) return;
  const id = openSong();
  const band = useBand.getState().id;
  // Restore the address of the screen underneath, without following it or adding a history entry.
  history.replaceState(history.state, '', library() + (id ? addressOf(id) : band ? `#band/${band}` : ''));
  return offerPresetLink(hash, location.origin + location.pathname);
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
  const [id, at] = [openSong(), askedFor()];
  const [band, atBand] = [useBand.getState().id, askedBand()];
  if (id === at && (id || band === atBand)) return;
  if (id && at) history.replaceState(history.state, '', addressOf(id));
  else if (id) history.pushState(ABOVE, '', addressOf(id));
  else if (at ? isAbove() : !band && isAbove()) {
    leaving = setTimeout(landed, 1000);
    history.back();
  } else if (band && atBand) history.replaceState(history.state, '', `#band/${band}`);
  else if (band && !at) history.pushState(ABOVE, '', `#band/${band}`);
  else history.replaceState(null, '', library() + (band ? `#band/${band}` : ''));
}
function landed(): void {
  clearTimeout(leaving);
  leaving = undefined;
  // After a reload with a song open, only the address below it knows of the band.
  if (!openSong() && !useBand.getState().id) useBand.setState({ id: askedBand() });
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
    if (isForeign()) continue;
    if (!at) useBand.setState({ id: askedBand() });
    if (at === openSong()) continue;
    // An open dialog belongs to the screen that goes away.
    closeDialog();
    // Only until it is open or closed: its sounds may take a while, and somebody may go back before they are here.
    const there = new Promise<void>((resolve) => { wake = resolve; });
    await Promise.race([(at ? openAsked(at) : closeSong()).catch(toastError), there]);
  } while (again);
  following = false;
  // A song that couldn't be left or opened puts the address back. Whoever another address belongs to hears of it only after this.
  if (!isForeign()) tell();
}

export function watchAddress(): () => void {
  let shown = openSong();
  const off = useApp.subscribe(() => {
    if (openSong() === shown) return;
    shown = openSong();
    wake();
    tell();
  });
  const onPreset = () => { void takePresetAddress(); };
  const onMove = () => { if (takePresetAddress()) return; if (leaving) landed(); else void follow(); };
  window.addEventListener('popstate', onMove);
  window.addEventListener('hashchange', onPreset);
  return () => { off(); window.removeEventListener('popstate', onMove); window.removeEventListener('hashchange', onPreset); };
}

/** For the start of the studio: the Library, or the song or band the address asks for. */
export async function openAddress(): Promise<void> {
  const preset = takePresetAddress();
  await db.expireDeleted(KEEP_DAYS * 86_400_000).catch(console.error);
  if (preset) return preset;
  const [id, band] = [askedFor(), askedBand()];
  if (!id && !band) return;
  if (!isAbove()) {
    history.replaceState(null, '', library());
    history.pushState(ABOVE, '', id ? addressOf(id) : `#band/${band}`);
  }
  await follow();
}
