/** When the library of the online studio is loaded: never for someone who has nothing to do with it. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { attribute, closeAll, fire, onWindow, settle, show } from './dock-kit.ts';
import { indexedDb } from './online-kit.ts';

const fb = vi.hoisted(() => ({
  initializeApp: vi.fn(() => ({})), signInWithPopup: vi.fn(async () => {}), tell: null as ((user: unknown) => void) | null,
  auth: { currentUser: null, authStateReady: async () => {} },
}));
vi.mock('../src/online/firebase.ts', () => ({
  initializeApp: fb.initializeApp, initializeAuth: () => fb.auth, getDatabase: () => ({}), browserLocalPersistence: null, browserPopupRedirectResolver: null,
  GoogleAuthProvider: class {}, signInWithPopup: fb.signInWithPopup, onAuthStateChanged: (_: unknown, tell: (user: unknown) => void) => { fb.tell = tell; return () => {}; },
}));
for (const name of ['FIREBASE_API_KEY', 'FIREBASE_AUTH_DOMAIN', 'FIREBASE_DATABASE_URL', 'FIREBASE_PROJECT_ID', 'DOORMAN_URL']) vi.stubEnv(`VITE_${name}`, 'http://only-a-test');
vi.stubEnv('VITE_GOOGLE', 'true');
vi.stubGlobal('indexedDB', indexedDb());
vi.stubGlobal('location', new URL('http://studio.test/app/'));
vi.stubGlobal('history', { state: null, replaceState() {} });

const FIREBASE_KEEPS = 'firebase:authUser:http://only-a-test:[DEFAULT]';
let off = (): void => {};
/** The page opens, and enough time goes by for whatever it would do by itself. */
async function visit() {
  const session = await import('../src/ui/online/session.ts');
  const { SignInDialog } = await import('../src/ui/online/SignIn.tsx');
  const { Home } = await import('../src/ui/home/Home.tsx');
  const windows: ReturnType<typeof show>[] = [];
  session.screens.signIn = (about) => { windows.push(show(SignInDialog, { about })); };
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  off = session.watchOnline();
  show(Home, { openFiles() {} });
  await vi.advanceTimersByTimeAsync(60_000);
  vi.useRealTimers();
  await settle();
  return { session, windows };
}
beforeEach(() => { vi.resetModules(); vi.clearAllMocks(); fb.tell = null; });
afterEach(() => { off(); closeAll(); location.hash = ''; for (const k of [FIREBASE_KEEPS, 'openlab:me', 'openlab:invite']) localStorage.removeItem(k); });

it('a visitor without an account starts nothing, until the window for signing in opens', async () => {
  const { session, windows } = await visit();
  expect(fb.initializeApp).not.toHaveBeenCalled();
  const then = vi.fn();
  session.withAccount('Sign in to share.', then);
  const google = () => windows[0]!.get('Continue with Google');
  // Too early for the browser to let a window open, so nothing is tried.
  expect(attribute(google(), 'aria-disabled')).toBe(true);
  fire(google(), 'onClick');
  await vi.waitFor(async () => { await settle(); expect(attribute(google(), 'aria-disabled')).toBe(false); });
  expect(fb.initializeApp).toHaveBeenCalledOnce();
  expect(fb.signInWithPopup).not.toHaveBeenCalled();
  fire(google(), 'onClick');
  await vi.waitFor(() => expect(fb.signInWithPopup).toHaveBeenCalledOnce());
  // Whoever is signed in is heard of from here on.
  expect(fb.tell).not.toBeNull();
});

it.each([
  ['Firebase', FIREBASE_KEEPS, '{}'],
  ['the studio', 'openlab:me', JSON.stringify({ id: 'a0', email: 'anna@example.test', name: 'Anna', verified: true, invited: false, admin: false })],
])('someone %s remembers is signed in again with the page', async (_, key, value) => {
  localStorage.setItem(key, value);
  const { windows } = await visit();
  expect(fb.initializeApp).toHaveBeenCalledOnce();
  expect(fb.tell).not.toBeNull();
  expect(windows).toEqual([]);
});

it.each([`#listen/${crypto.randomUUID()}`, '#invite=abc'])('the address %s asks to sign in, and that starts it', async (hash) => {
  location.hash = hash;
  const { windows } = await visit();
  expect(windows).toHaveLength(1);
  expect(fb.initializeApp).toHaveBeenCalledOnce();
});

it('signing in in another tab counts here too', async () => {
  await visit();
  onWindow('storage');
  await settle();
  expect(fb.initializeApp).not.toHaveBeenCalled();
  localStorage.setItem(FIREBASE_KEEPS, '{}');
  onWindow('storage');
  await vi.waitFor(() => expect(fb.initializeApp).toHaveBeenCalledOnce());
});
