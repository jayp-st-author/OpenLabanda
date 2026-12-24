/** Signing in and what follows from it: the profile, invitations, and the lists on the start screen. */
import { signOut, watchPerson } from '../../online/auth.ts';
import { SIGNED_IN } from '../../online/client.ts';
import { onlineAvailable } from '../../online/config.ts';
import { accept, myInvites } from '../../online/invites.ts';
import { whoami } from '../../online/profiles.ts';
import { songs } from '../../online/songs.ts';
import { closeSong } from '../song.ts';
import { toast, toastError } from '../toast.ts';
import { keep } from './keep.ts';
import { linkedPerson, openOnline, watchRoom } from './room.ts';
import { setMe, useOnline } from './state.ts';

/** Filled in by the dialogs, which this file would otherwise have to import. */
export const screens = {
  signIn: (_about: string): void => {}, notInvited: (): void => {}, profile: (): void => {}, newPassword: (): void => {}, page: (_handle: string): void => {},
};

const INVITE = 'openlab:invite';
/** What to go on with once someone has signed in and has a profile. */
let after: (() => void) | null = null;

/** Signing in was cancelled, so what was to follow is off too. */
export const forget = (): void => { after = null; localStorage.removeItem(INVITE); };

/** Do something that needs an account. Without one, signing in comes first and then this goes on. */
export function withAccount(about: string, then: () => void): void {
  const { me } = useOnline.getState();
  if (me?.profile && me.invited) { then(); return; }
  after = then;
  if (!me) screens.signIn(about); else if (!me.invited) screens.notInvited(); else screens.profile();
}

/** Ask again who I am, after signing in and after changing the profile. */
export async function refreshMe(id: string, email: string): Promise<void> {
  setMe({ id, email, ...await whoami() });
}

export async function refreshLists(): Promise<void> {
  const { me } = useOnline.getState();
  if (!me) return;
  if (!me.invited || !me.profile) {
    if (me.invited) useOnline.setState({ songs: [], invites: await myInvites() });
    return;
  }
  const [mine, invites] = await Promise.all([songs(), myInvites()]);
  useOnline.setState({ songs: mine, invites });
}
export const refreshQuietly = (): void => { refreshLists().catch((e) => console.debug('Online:', e)); };

export async function answer(code: string): Promise<void> {
  const { song } = await accept(code);
  refreshQuietly();
  if (song) await openOnline(song); else toast({ text: 'You are in the band. Its songs are on your start screen.' });
}

/** Go on with what someone came for: an invitation link, or what they pressed before signing in. */
export function proceed(): void {
  const { me } = useOnline.getState();
  if (!me) return;
  if (!me.invited) { screens.notInvited(); return; }
  if (!me.profile) { screens.profile(); return; }
  const code = localStorage.getItem(INVITE);
  localStorage.removeItem(INVITE);
  const then = after;
  after = null;
  if (code) answer(code).catch(toastError);
  else then?.();
}

let known: string | null | undefined;
async function changed(id: string | null, email: string, pressed: boolean): Promise<void> {
  if (id === known) return;
  known = id;
  const person = linkedPerson();
  // Edits of one account must not go out under another.
  if (id && person && person !== id) await closeSong();
  if (!id) { setMe(null); useOnline.setState({ songs: null, invites: [] }); return; }
  await refreshMe(id, email);
  if (known !== id) return;
  refreshQuietly();
  if (pressed || localStorage.getItem(INVITE) || (useOnline.getState().me?.invited && !useOnline.getState().me?.profile)) proceed();
}

export async function leaveAccount(): Promise<void> {
  if (linkedPerson()) await closeSong();
  await signOut();
}

function readAddress(): void {
  const hash = new URLSearchParams(location.hash.slice(1));
  const clean = () => history.replaceState(null, '', location.pathname + location.search);
  const code = hash.get('invite');
  const handle = hash.get('u');
  if (code) {
    clean();
    localStorage.setItem(INVITE, code);
    const { me } = useOnline.getState();
    if (known) proceed(); else if (!me) screens.signIn('Sign in to open your invitation.');
  } else if (handle) {
    clean();
    screens.page(handle);
  } else if (hash.get('error')) {
    clean();
    toast({ text: hash.get('error_code') === 'otp_expired' ? 'This link has expired or was used before. Ask for a new one.' : hash.get('error_description') ?? 'Signing in didn\'t work. Try again.', tone: 'error' });
  }
}

/** Does nothing where the online studio isn't set up. */
export function watchOnline(): () => void {
  if (!onlineAvailable) return () => {};
  watchRoom();
  // Coming back from a mail or from Google counts as having pressed "Sign in".
  let pressed = /access_token=|code=/.test(location.hash + location.search);
  const cameBack = pressed;
  readAddress();
  const off: (() => void)[] = [];
  let stopped = false;
  let tries: ReturnType<typeof setTimeout> | undefined;
  const watch = () => watchPerson((user, event) => {
    // Calling the library from inside its own callback would lock it up.
    setTimeout(() => {
      if (event === 'PASSWORD_RECOVERY') { known = user?.id ?? null; if (user) void refreshMe(user.id, user.email ?? '').then(refreshQuietly, console.debug); screens.newPassword(); return; }
      // The sign-in is still there, but couldn't be renewed without a connection. That isn't signing out.
      if (!user && localStorage.getItem(SIGNED_IN)) return;
      const mine = pressed || event === 'SIGNED_IN';
      if (user) pressed = false;
      const attempt = () => changed(user?.id ?? null, user?.email ?? '', mine).catch((e) => {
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
  // The library is big, so on an ordinary start the studio comes first.
  if (cameBack || useOnline.getState().me || localStorage.getItem(INVITE)) void watch();
  else tries = setTimeout(watch, 1500);
  const onFocus = () => { if (document.visibilityState === 'visible') refreshQuietly(); };
  window.addEventListener('hashchange', readAddress);
  document.addEventListener('visibilitychange', onFocus);
  off.push(() => window.removeEventListener('hashchange', readAddress), () => document.removeEventListener('visibilitychange', onFocus));
  return () => { stopped = true; clearTimeout(tries); for (const stop of off) stop(); };
}

/** Songs of mine that are on this computer, for when the list can't be asked for. */
export const linkedHere = async () => (await keep.links()).filter((l) => l.person === useOnline.getState().me?.id);
