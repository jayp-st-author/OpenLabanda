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

test('a sign-in that ran out isn\'t the same as a song that is private', async () => {
  const { read } = await import('../src/online/client.ts');
  auth.currentUser = user('b0');
  for (const [status, error, as] of [[401, 'Permission denied', 403], [401, 'Auth token is expired', 401], [403, '', 403], [503, '', 503]] as const) {
    vi.stubGlobal('fetch', async () => Response.json({ error }, { status }));
    await expect(read('songs/x')).rejects.toMatchObject({ status: as });
  }
});

test('a song that can\'t be read just now stays on the list as it was, and the others are new', async () => {
  const { songs } = await import('../src/online/songs.ts');
  auth.currentUser = user('b0');
  let broken: RegExp = /songs\/b/;
  vi.stubGlobal('fetch', async (url: URL) => {
    const at = String(url);
    if (broken.test(at)) return Response.json({}, { status: 503 });
    if (at.includes('/mine/')) return Response.json({ a: 'owner', b: 'owner', c: 'owner' });
    return Response.json(at.includes('/edits/') ? 5 : { title: 'New name', by: 'B' });
  });
  const known = [{ id: 'b', name: 'Old name', owner: 'B', role: 'owner' as const, at: 9 }];
  expect((await songs(known)).map((x) => [x.id, x.name])).toEqual([['b', 'Old name'], ['a', 'New name'], ['c', 'New name']]);
  expect((await songs()).map((x) => x.id)).toEqual(['a', 'c']);
  // Without any of them it isn't an empty list.
  broken = /songs/;
  await expect(songs()).rejects.toMatchObject({ status: 503 });
});

test('a pass from before the link in the mail was opened is renewed, also when the account already knows', async () => {
  const { whoami } = await import('../src/online/people.ts');
  const sent: unknown[] = [];
  vi.stubGlobal('fetch', async (_: string, { headers }: { headers: Record<string, string> }) => { sent.push(headers.authorization); return Response.json({}); });
  // The page was closed after the account was looked up and before the new pass came.
  let verified = false;
  auth.currentUser = { uid: 'b0', emailVerified: true, reload: async () => {}, getIdTokenResult: async () => ({ claims: { email_verified: verified } }), getIdToken: async (renew?: boolean) => { verified ||= !!renew; return verified ? 'new' : 'old'; } };
  await whoami();
  expect(sent).toEqual(['Bearer new']);
});

test('the original copy is folded only until its next edit or loss of the shared song', async () => {
  const { songs } = await import('../src/online/songs.ts');
  auth.currentUser = user('b0');
  let last = 3, shared = true;
  const fetch = vi.fn(async ({ pathname }: URL) => {
    if (pathname.startsWith('/mine/')) return Response.json({ p: 'owner', ...(shared && { s: 'editor' }) });
    if (pathname.startsWith('/edits/')) return Response.json({ last, at: 1 });
    return Response.json({ title: 'Old', by: 'B', ...(pathname.includes('/p.') && { into: { song: 's', number: 3 } }) });
  });
  vi.stubGlobal('fetch', fetch);
  const copy = async () => (await songs()).find((x) => x.id === 'p');
  expect(await copy()).toMatchObject({ folded: true });
  expect(fetch).toHaveBeenCalledTimes(5);
  last++;
  expect(await copy()).toMatchObject({ name: 'Old (my version)', folded: false });
  last--;
  shared = false;
  expect(await copy()).toMatchObject({ name: 'Old (my version)', folded: false });
});
