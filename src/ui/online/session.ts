/** Signing in and what follows from it: a name, invitations, and the lists in the Library. */
import type { ReactNode } from 'react';
import { ready, signOut, watchPerson } from '../../online/auth.ts';
import { bands } from '../../online/bands.ts';
import { config, onlineAvailable } from '../../online/config.ts';
import { accept, myInvites } from '../../online/invites.ts';
import { deleteAccount, whoami } from '../../online/people.ts';
import { songs } from '../../online/songs.ts';
import { closeSong } from '../song.ts';
import { toastError } from '../toast.ts';
import { keep } from './keep.ts';
import { watchQueue } from './queue.ts';
import { linkedPerson, openOnline, unlinkAll, watchRoom } from './room.ts';
import { setMe, useOnline } from './state.ts';

/** Filled in by the dialogs, which this file would otherwise have to import. */
export const screens = {
  signIn: (_about: string, _instead?: ReactNode): void => {}, notInvited: (): void => {}, name: (): void => {}, band: (_id: string): void => {}, listen: (_id: string): void => {}, account: (): void => {},
};

const INVITE = 'openlab:invite';
/** What to go on with once someone has signed in and has a name. */
let after: (() => void) | null = null;

/** Signing in was cancelled, so what was to follow is off too. */
export const forget = (): void => { after = null; localStorage.removeItem(INVITE); };

/** Do something that needs an account. Without one, signing in comes first and then this goes on. `instead` is said there about a way without. */
export function withAccount(about: string, then: () => void, instead?: ReactNode): void {
  const { me } = useOnline.getState();
  if (me?.name && me.invited) { then(); return; }
  after = then;
  if (!me) screens.signIn(about, instead); else if (!me.invited) screens.notInvited(); else screens.name();
}

/** Ask again who I am, after signing in. With `name`, that is what others see from now on. */
export async function refreshMe(id: string, email: string, name?: string): Promise<void> {
  setMe({ id, email, ...await whoami(name) });
}

/** When that was last done, in ms. */
let refreshed = 0;
export async function refreshLists(): Promise<void> {
  const { me } = useOnline.getState();
  if (!me) return;
  if (!me.invited || !me.name) {
    if (me.invited) useOnline.setState({ songs: [], invites: await myInvites() });
    return;
  }
  // One that fails must not take the others along: without its invitations, the list of songs is still right.
  const parts = await Promise.allSettled([
    songs(useOnline.getState().songs ?? []).then((mine) => ({ songs: mine })), myInvites().then((invites) => ({ invites })), bands().then((groups) => ({ bands: groups })),
  ]);
  refreshed = Date.now();
  useOnline.setState(Object.assign({}, ...parts.map((p) => (p.status === 'fulfilled' ? p.value : {}))));
  const failed = parts.find((p) => p.status === 'rejected');
  if (failed) throw failed.reason;
}
export const refreshQuietly = (): void => { refreshLists().catch((e) => console.debug('Online:', e)); };

export async function answer(it: { code: string } | { id: string }): Promise<void> {
  const to = await accept(it);
  // Accepting may have been what let this account in.
  const { me } = useOnline.getState();
  if (me) await refreshMe(me.id, me.email).catch((e) => console.debug('Online:', e));
  refreshQuietly();
  if ('band' in to) screens.band(to.band); else await openOnline(to.song);
}

/** Go on with what someone came for: an invitation link, or what they pressed before signing in. */
export function proceed(): void {
  const { me } = useOnline.getState();
  if (!me) return;
  if (!me.invited) { screens.notInvited(); return; }
  if (!me.name) { screens.name(); return; }
  const code = localStorage.getItem(INVITE);
  localStorage.removeItem(INVITE);
  const then = after;
  after = null;
  if (code) answer({ code }).catch(toastError);
  else then?.();
}

let known: string | null | undefined;
async function changed(id: string | null, email: string, pressed: boolean): Promise<void> {
  if (id === known) return;
  known = id;
  // Whatever still goes on for the one before ends now, not only when the new one is known.
  const before = useOnline.getState().me;
  if (before && before.id !== id) { setMe(null); useOnline.setState({ songs: null, bands: [], invites: [] }); }
  const person = linkedPerson();
  // Edits of one account must not go out under another.
  if (id && person && person !== id) await closeSong();
  if (!id) return;
  await refreshMe(id, email);
  if (known !== id) return;
  refreshQuietly();
  if (pressed || localStorage.getItem(INVITE) || (useOnline.getState().me?.invited && !useOnline.getState().me?.name)) proceed();
}

export async function leaveAccount(): Promise<void> {
  if (linkedPerson()) await closeSong();
  await signOut();
}

/** Deletes everything online, and then lets go of it here. The songs in this browser stay. */
export async function endAccount(id: string): Promise<void> {
  if (linkedPerson()) await closeSong();
  if (linkedPerson()) throw new Error('The open song couldn\'t be saved. Close it first.');
  await deleteAccount(id);
  forget();
  await unlinkAll(id);
  await (await import('../sounds/sync.ts')).forgetAccount(id);
  await signOut();
}

function readAddress(): void {
  // It stays in the address, so that the page can be opened again and the link copied from there.
  const published = /^#listen\/([0-9a-f-]{36})$/.exec(location.hash)?.[1];
  if (published) { withAccount('Sign in to listen to this song.', () => screens.listen(published)); return; }
  const code = new URLSearchParams(location.hash.slice(1)).get('invite');
  if (!code) return;
  history.replaceState(null, '', location.pathname + location.search);
  localStorage.setItem(INVITE, code);
  if (known) proceed(); else if (!useOnline.getState().me) screens.signIn('Sign in to open your invitation.');
}

/** Whether someone is signed in here, asked without the library: we remember them, and so does Firebase, under this name. */
const remembered = (): boolean => !!useOnline.getState().me || !!localStorage.getItem(`firebase:authUser:${config.apiKey}:[DEFAULT]`);

/** Loads the library, once. `pressed`: whoever is signed in from now on has just done that. */
let start = (_pressed: boolean): void => {};
/** For the window where someone signs in. Until then a stranger's browser has nothing to do with Google. */
export function warmUp(): Promise<void> {
  start(true);
  return ready();
}

/** Does nothing where the online studio isn't set up. */
export function watchOnline(): () => void {
  if (!onlineAvailable) return () => {};
  watchRoom();
  const off = [watchQueue()];
  let stopped = false;
  let tries: ReturnType<typeof setTimeout> | undefined;
  let started = false;
  /** When the page opens with someone signed in, the first answer isn't because of a press. */
  let pressed = true;
  const watch = () => watchPerson((user) => {
    const byPress = pressed;
    pressed = true;
    // Calling the library from inside its own callback could lock it up.
    setTimeout(() => {
      const attempt = () => changed(user?.uid ?? null, user?.email ?? '', byPress && !!user).catch((e) => {
        // Offline: what was remembered from last time will do for now.
        console.debug('Online:', e);
        known = undefined;
        clearTimeout(tries);
        tries = setTimeout(attempt, 10_000);
      });
      void attempt();
    });
  }).then((stop) => { if (stopped) stop(); else off.push(stop); }, (e) => {
    console.debug('Online:', e);
    if (!stopped) tries = setTimeout(watch, 10_000);
  });
  start = (byPress) => {
    if (started || stopped) return;
    started = true;
    pressed = byPress;
    void watch();
  };
  if (remembered()) start(false);
  readAddress();
  // Signed in in another tab.
  const onStorage = () => { if (remembered()) start(true); };
  // With 500 songs that is a thousand small reads.
  const onFocus = () => { if (document.visibilityState === 'visible' && Math.abs(Date.now() - refreshed) > 60_000) refreshQuietly(); };
  window.addEventListener('hashchange', readAddress);
  window.addEventListener('storage', onStorage);
  document.addEventListener('visibilitychange', onFocus);
  off.push(() => window.removeEventListener('hashchange', readAddress), () => window.removeEventListener('storage', onStorage), () => document.removeEventListener('visibilitychange', onFocus));
  return () => { stopped = true; clearTimeout(tries); for (const stop of off) stop(); };
}

/** Songs of mine that are on this computer, for when the list can't be asked for. */
export const linkedHere = async () => (await keep.links()).filter((l) => l.person === useOnline.getState().me?.id);
