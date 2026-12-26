/** Requests that were begun under one account. */
import { expect, test, vi } from 'vitest';

const user = (uid: string) => ({ uid, getIdToken: async () => `pass of ${uid}` });
const auth = vi.hoisted(() => ({ currentUser: null as unknown, authStateReady: async () => {} }));
vi.mock('../src/online/firebase.ts', () => ({ initializeApp: () => ({}), initializeAuth: () => auth, getDatabase: () => ({}), browserLocalPersistence: null, browserPopupRedirectResolver: null }));
for (const name of ['FIREBASE_API_KEY', 'FIREBASE_AUTH_DOMAIN', 'FIREBASE_DATABASE_URL', 'FIREBASE_PROJECT_ID', 'DOORMAN_URL']) vi.stubEnv(`VITE_${name}`, 'http://only-a-test');

test('never go out with the pass of another person', async () => {
  const { ask } = await import('../src/online/client.ts');
  const { endMine, keepMine, myList } = await import('../src/online/mine.ts');
  const { download, upload } = await import('../src/online/sounds.ts');
  const sent: unknown[] = [];
  vi.stubGlobal('fetch', async (_: string, { headers }: { headers: Record<string, string> }) => { sent.push(headers.authorization); return Response.json({ ready: true }); });
  auth.currentUser = user('b0');
  const about = { id: 'x', name: 'x', tags: [], bpm: null, key: null, duration: 1, ext: 'wav', addedAt: 1 };
  for (const go of [
    () => myList('a0'), () => keepMine(about, 'a0'), () => endMine('x', 1, 'a0'), () => upload({ as: 'a0' }, 'x', new Blob(['x'])), () => download({ as: 'a0' }, 'x'), () => myList(null),
  ]) await expect(go()).rejects.toThrow('Somebody else is signed in now.');
  expect(sent).toEqual([]);
  await myList('b0');
  await ask('who');
  expect(sent).toEqual(['Bearer pass of b0', 'Bearer pass of b0']);
});
