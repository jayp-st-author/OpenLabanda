/** The online screens without a server: signing in, sharing, chat, and what the top bar says. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { attribute, closeAll, fire, press, refresh, settle, show, type Shown, Stand } from './dock-kit.ts';
import { indexedDb } from './online-kit.ts';
import { addRegion, addTrack, newMidiRegion, newProject, newTrack } from '../src/model/ops.ts';
import type { Room } from '../src/ui/online/state.ts';

const auth = vi.hoisted(() => ({ signIn: vi.fn(async (..._: unknown[]) => {}), register: vi.fn(async (..._: unknown[]) => {}), verifyMail: vi.fn(async () => {}) }));
const answers = vi.hoisted(() => ({ asked: [] as [string, unknown][], of: {} as Record<string, unknown>, at: {} as Record<string, unknown> }));
/** The line to the database: what listens where, for a test to say something. */
const line = vi.hoisted(() => {
  const on = new Map<string, { tell(value: unknown): void; refuse(): void }>();
  return { on, fb: { ref: (_: unknown, path: string) => path, query: (path: string) => path, orderByChild() {}, limitToLast() {}, serverTimestamp: () => 'now', onValue: (path: string, tell: (x: { val(): unknown }) => void, refuse: () => void) => { on.set(path, { tell: (value) => tell({ val: () => value }), refuse }); return () => { on.delete(path); }; } } };
});
vi.mock('../src/online/auth.ts', () => ({ ...auth, google: vi.fn(), signInAgain: vi.fn(), hasPassword: vi.fn(async () => true), forgotPassword: vi.fn(), signOut: vi.fn(), ready: vi.fn(async () => {}), watchPerson: vi.fn(async () => () => {}) }));
vi.mock('../src/online/client.ts', () => ({
  ask: async (what: string, about: unknown) => { answers.asked.push([what, about]); const it = answers.of[what] ?? []; if (it instanceof Error) throw it; return it; }, read: async (path: string) => answers.at[path] ?? null, write: async (values: unknown) => { answers.asked.push(['write', values]); }, client: async () => ({ fb: line.fb, db: {} }), holdLine: () => () => {}, person: async () => ({ uid: 'a0', getIdTokenResult: async () => ({ claims: { email_verified: true } }) }),
  Refused: class extends Error { constructor(message: string, readonly status: number) { super(message); } }, DENIED: 'private',
}));
const SETTINGS = { VITE_FIREBASE_API_KEY: 'key', VITE_FIREBASE_AUTH_DOMAIN: 'studio.test', VITE_FIREBASE_DATABASE_URL: 'http://database.test', VITE_FIREBASE_PROJECT_ID: 'demo', VITE_DOORMAN_URL: 'http://door.test' };
for (const [name, value] of Object.entries(SETTINGS)) vi.stubEnv(name, value);
vi.stubGlobal('indexedDB', indexedDb());
vi.stubGlobal('location', new URL('http://studio.test/app/'));
Object.assign(Stand.prototype, { showModal() {}, close() {} });

const { useStudio } = await import('../src/model/store.ts');
const { useOnline, lineText, stuckText, unread, colorsOf } = await import('../src/ui/online/state.ts');
const { SignInDialog, NameDialog, NotInvitedDialog } = await import('../src/ui/online/SignIn.tsx');
const { ShareDialog } = await import('../src/ui/online/ShareDialog.tsx');
const { ChatPanel, openChat } = await import('../src/ui/online/Chat.tsx');
const { useNotes } = await import('../src/ui/notes.ts');
const { TopBar } = await import('../src/ui/TopBar.tsx');
const { Home } = await import('../src/ui/home/Home.tsx');
const { transport, useView } = await import('../src/ui/session.ts');
const { outlines } = await import('../src/ui/online/Others.tsx');
const { keep } = await import('../src/ui/online/keep.ts');
const { useQueue } = await import('../src/ui/online/queue.ts');

const ANNA = { id: 'a0', name: 'Anna Ray' };
const BEN = { id: 'b0', name: 'Ben Oh' };
const at = Date.parse('2026-01-02T10:00:00Z');
const when = new Date(at).toISOString();
const online = (change: Partial<Room> = {}): Room => ({
  song: 's', role: 'owner', line: 'online', waiting: 0, people: [{ ...ANNA, role: 'owner' }, { ...BEN, role: 'listener' }],
  others: new Map(), messages: [], outbox: [], seen: 0, upload: null, starting: false, problem: '', stuck: [], ...change,
});
const type = (el: Stand, value: string) => { el.value = value; fire(el, 'onChange'); };
const field = (s: Shown, kind: string) => s.all('input').find((el) => attribute(el, 'type') === kind)!;
const submit = async (s: Shown) => { fire(s.all('form')[0]!, 'onSubmit'); await settle(); await settle(); };

beforeEach(() => {
  answers.asked = [];
  answers.of = {};
  answers.at = {};
  useStudio.getState().open(newProject('Our song'));
  useOnline.setState({ me: { ...ANNA, email: 'anna@example.test', verified: true, invited: true, admin: false }, room: null, chat: false, songs: [], bands: [], invites: [] });
});
afterEach(() => { closeAll(); vi.clearAllMocks(); vi.useRealTimers(); });

it('another account ends what goes on for the one before at once, also while nobody can say who it is', async () => {
  const { watchPerson } = await import('../src/online/auth.ts');
  const { watchOnline } = await import('../src/ui/online/session.ts');
  let tell = (_: { uid: string; email: string }): void => {};
  vi.mocked(watchPerson).mockImplementationOnce(async (change) => { tell = change as typeof tell; return () => {}; });
  answers.of = { who: new TypeError('Failed to fetch') };
  const off = watchOnline();
  await settle();
  tell({ uid: 'b0', email: 'ben@example.test' });
  await vi.waitFor(() => expect(useOnline.getState().me).toBeNull());
  off();
});

it('on a phone each match opens from one Answer row and earlier copies follow the songs', async () => {
  useView.setState({ size: 'phone' });
  useQueue.setState({ people: [{ ...BEN, same: ['One', 'Two'], agreed: false }] });
  try {
    const page = show(Home, { openFiles() {} });
    await settle();
    const song = { id: 's', role: 'editor' as const, name: 'Together', owner: 'Ben', at };
    useOnline.setState({ songs: [song, { ...song, id: 'p', name: 'Earlier', role: 'owner', folded: true }] });
    await vi.waitFor(() => { refresh(); expect(page.find('Copies from before joining (1)')).toBeDefined(); });
    const match = page.get('Work together').closest('details');
    expect(match?.children[0]?.words).toMatch(/Ben Oh has 2 of the same songs.*Answer/);
    expect(match?.matches('details[open]')).toBe(false);
    expect(page.get('Keep apart').closest('details')).toBe(match);
    useQueue.setState({ people: [{ ...BEN, same: ['One', 'Two'], agreed: false, answer: true }] });
    refresh();
    expect(page.text()).toContain('Waiting for Ben Oh');
    expect(page.get('Songs').words).toContain('Together');
    expect(page.get('Songs').words).not.toContain('Earlier');
    expect(page.get('Copies from before joining (1)').closest('details')?.words).toContain('Earlier');
  } finally {
    useQueue.setState({ people: [] });
    useView.setState({ size: 'wide' });
  }
});

it('the online songs are listed even when the invitations can\'t be read', async () => {
  const { refreshLists } = await import('../src/ui/online/session.ts');
  const { songs, bands, invites } = useOnline.getState();
  answers.of = { waiting: new Error('No') };
  useOnline.setState({ songs: null });
  await expect(refreshLists()).rejects.toThrow('No');
  expect(useOnline.getState()).toMatchObject({ songs: [], bands: [], invites });
  useOnline.setState({ songs, bands });
});

it('coming back to the tab looks at the online songs at most once a minute', async () => {
  const { refreshLists, watchOnline } = await import('../src/ui/online/session.ts');
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const realPage = globalThis.document;
  vi.stubGlobal('document', page);
  vi.useFakeTimers({ toFake: ['Date'], now: at });
  const off = watchOnline();
  await refreshLists();
  const looks = () => answers.asked.filter(([what]) => what === 'waiting').length;
  const before = looks();
  const back = async () => { page.dispatchEvent(new Event('visibilitychange')); await settle(); return looks() - before; };
  expect(await back()).toBe(0);
  vi.setSystemTime(at + 61_000);
  expect(await back()).toBe(1);
  off();
  vi.stubGlobal('document', realPage);
});

it('the Library doesn\'t say that songs stay here while those from BandLab go online, or have gone', () => {
  const s = show(Home, { openFiles() {} });
  expect(s.text()).toContain('What you share is online too, and so are your songs from BandLab');
  useQueue.setState({ choice: { on: false, told: true, paused: false }, all: 3, waiting: new Set(['x']) });
  refresh();
  expect(s.text()).toContain('so are songs from BandLab that went online before');
  useQueue.setState({ all: 1 });
  refresh();
  expect(s.text()).toContain('Only what you share goes online.');
  useQueue.setState({ choice: { on: true, told: false, paused: false }, all: 0, waiting: new Set() });
});

it('signs in, and says in plain words why it didn\'t work', async () => {
  auth.signIn.mockRejectedValueOnce(new Error('Firebase: Error (auth/invalid-credential).'));
  const s = show(SignInDialog, {});
  expect(s.find('Continue with Google')).toBeUndefined();
  type(field(s, 'email'), ' anna@example.test ');
  type(field(s, 'password'), 'secret-1');
  await submit(s);
  expect(auth.signIn).toHaveBeenCalledWith('anna@example.test', 'secret-1');
  expect(s.text()).toContain('That email and password don\'t belong together.');
  fire(s.get('Forgot the password'), 'onClick');
  expect([field(s, 'password'), s.text().includes('belong together')]).toEqual([undefined, false]);
  await submit(s);
  expect(s.text()).toContain('If anna@example.test has an account, a link to choose a new password is on its way.');
});

it('leads a new person from the account to the mail and then to a name', async () => {
  const s = show(SignInDialog, {});
  fire(s.get('Create account'), 'onClick');
  type(field(s, 'email'), 'new@example.test');
  type(field(s, 'password'), 'secret-12');
  await submit(s);
  expect(auth.register).toHaveBeenCalledWith('new@example.test', 'secret-12');
  expect(auth.verifyMail).toHaveBeenCalledOnce();

  useOnline.setState({ me: { id: 'n0', email: 'new@example.test', verified: false, invited: false, admin: false, name: null } });
  answers.of.who = { verified: false, invited: false, admin: false, name: null };
  const wait = show(NotInvitedDialog, {});
  expect(wait.text()).toMatch(/We sent an email to.*new@example\.test/);
  fire(wait.get('I opened it'), 'onClick');
  await vi.waitFor(() => { refresh(); expect(wait.text()).toContain('wasn\'t opened yet'); });
  answers.of.who = { verified: true, invited: false, admin: false, name: null };
  fire(wait.get('I opened it'), 'onClick');
  await vi.waitFor(() => { refresh(); expect(wait.text()).toContain('only open to invited people'); });

  answers.of.who = { verified: true, invited: true, admin: false, name: 'Nina' };
  const name = show(NameDialog, { first: true });
  expect(attribute(name.get('Go on'), 'disabled')).toBe(true);
  type(name.all('input')[0]!, 'Nina');
  await submit(name);
  expect(answers.asked).toContainEqual(['who', { name: 'Nina' }]);
  expect(useOnline.getState().me).toEqual({ id: 'n0', email: 'new@example.test', verified: true, invited: true, admin: false, name: 'Nina' });
});

it('explains putting a song online, and lets only the owner invite and change roles', async () => {
  answers.of.room = { used: 9_950_000_000, total: 10_000_000_000 };
  const s = show(ShareDialog, {});
  await vi.waitFor(() => { refresh(); expect(s.text()).toContain('50 MB of the shared space is free.'); });
  expect(s.text()).toContain('Only people you invite can open it, and it keeps a copy on this computer.');

  answers.of.invite = { code: 'c0de' };
  useOnline.setState({ room: online() });
  refresh();
  fire(s.get('What Ben Oh may do'), 'onChange', { target: { value: 'editor', blur() {}, matches: () => true } });
  await settle();
  expect(answers.asked).toContainEqual(['role', { song: 's', person: 'b0', role: 'editor' }]);
  type(s.all('input').find((el) => attribute(el, 'autoComplete') === 'off')!, 'new@example.test');
  await submit(s);
  expect(answers.asked).toContainEqual(['invite', { song: 's', role: 'editor', mail: 'new@example.test' }]);
  await vi.waitFor(() => { refresh(); expect(s.all('input').map((el) => attribute(el, 'value'))).toContain('http://studio.test/app/#invite=c0de'); });

  // Allowing less says which links could still undo it, allowing more doesn't.
  const { useToasts } = await import('../src/ui/toast.ts');
  answers.of.role = { links: 1 };
  const may = async (value: string) => { fire(s.get('What Ben Oh may do'), 'onChange', { target: { value, blur() {}, matches: () => true } }); await settle(); await settle(); };
  await may('editor');
  expect(useToasts.getState().toasts).toEqual([]);
  await may('listener');
  await vi.waitFor(() => { expect(useToasts.getState().toasts.at(-1)?.text).toBe('Ben Oh can only listen now, but 1 invitation link to this song still works. If Ben Oh may have it, take it back under Share.'); });

  // Removing someone ends the invitations to their address, but nobody knows who has a link.
  answers.of.remove = { links: 2 };
  answers.of.sent = [{ id: 'i', mail: null, role: 'editor', until: Date.now() + 86_400_000 }];
  fire(s.get('Remove Ben Oh'), 'onClick');
  await settle();
  expect(answers.asked).toContainEqual(['remove', { song: 's', person: 'b0' }]);
  await vi.waitFor(() => { expect(useToasts.getState().toasts.at(-1)?.text).toBe('Ben Oh is out, but 2 invitation links to this song still work. If Ben Oh may have one, take them back under Share.'); });
  useOnline.setState({ room: online({ people: [{ ...ANNA, role: 'owner' }] }) });
  refresh();
  await vi.waitFor(() => { refresh(); expect(s.find('Take back the invitation: Link for one person')).toBeDefined(); });

  useOnline.setState({ room: online({ role: 'listener' }) });
  refresh();
  expect([s.find('Invite'), s.find('Remove Ben Oh'), s.find('Stop sharing')]).toEqual([undefined, undefined, undefined]);
  expect(s.find('Leave song')).toBeDefined();
});

it('shows messages, goes to a time in them, and marks what still waits', () => {
  const seek = vi.spyOn(transport, 'seek').mockImplementation(() => {});
  const by = (person: typeof BEN, key: string, text: string, kind: 'text' | 'joined' = 'text') => ({ key, author: person.id, name: person.name, kind, text, at });
  useOnline.setState({
    room: online({ messages: [by(BEN, '1', 'joined', 'joined'), by(BEN, '2', 'Louder at 1:23, not 12:345'), by(ANNA, '3', 'Done')], outbox: [{ key: 'k', text: 'On the train', at: when }] }),
  });
  const { room, me } = useOnline.getState();
  expect(unread(room, me)).toBe(1);
  useNotes.setState({ open: true });
  openChat(true);
  expect([useNotes.getState().open, unread(useOnline.getState().room, me)]).toEqual([false, 0]);
  const s = show(ChatPanel, {});
  expect(s.text()).toMatch(/Ben Oh.*joined/);
  expect(s.all('li').map((li) => attribute(li, 'className'))).toEqual(['chat-line', undefined, 'mine', 'mine']);
  expect(s.text()).toContain('waiting');
  expect(s.all('button').filter((b) => attribute(b, 'className') === 'chat-time')).toHaveLength(1);
  fire(s.get('Go to 1:23'), 'onClick');
  expect(seek).toHaveBeenCalledWith(83);
  press(s.all('textarea')[0]!, 'Escape');
  expect(useOnline.getState().chat).toBe(false);
});

it('says how the connection is, and draws everyone in a colour of their own', () => {
  expect(lineText(null)).toBeNull();
  expect(lineText(online())).toBe('Online');
  expect(lineText(online({ role: 'listener' }))).toBe('Listen only');
  expect(lineText(online({ line: 'reconnecting', waiting: 2 }))).toBe('Reconnecting');
  expect(lineText(online({ line: 'offline', waiting: 3 }))).toBe('Offline: 3 changes waiting');
  expect(lineText(online({ line: 'offline', waiting: 1 }))).toBe('Offline: 1 change waiting');
  expect(lineText(online({ upload: { done: 1, total: 4 } }))).toBe('Sending sounds, 25 %');
  const stuck = (way: 'send' | 'get', name: string) => ({ id: name, name, way, over: true });
  expect(lineText(online({ upload: { done: 0, total: 4 }, stuck: [stuck('get', 'A'), stuck('send', 'B')] }))).toBe('Sounds not sent');
  expect(lineText(online({ stuck: [stuck('get', 'A')] }))).toBe('Sounds missing');
  // Before it is tried again nothing pretends that all were sent, and while others are on their way that is what counts.
  const soon = { ...stuck('send', 'B'), over: false };
  expect([lineText(online({ stuck: [soon] })), lineText(online({ upload: { done: 1, total: 4 }, stuck: [soon] }))]).toEqual(['Sounds not sent', 'Sending sounds, 25 %']);
  expect(stuckText([stuck('get', 'Bass'), stuck('send', 'Take 1'), stuck('send', 'Take 2')])).toBe('"Take 1", "Take 2" couldn\'t be sent, so the others don\'t hear them yet. "Bass" couldn\'t be fetched, so it stays silent here.');
  expect(stuckText(['A', 'B', 'C', 'D', 'E'].map((x) => stuck('get', x)))).toBe('"A", "B", "C" and 2 more sounds couldn\'t be fetched, so they stay silent here.');
  useOnline.setState({ room: online({ stuck: [stuck('get', 'Bass')] }) });
  const share = show(ShareDialog, {});
  expect(share.text()).toContain('"Bass" couldn\'t be fetched');
  fire(share.get('Try again'), 'onClick');
  expect(useOnline.getState().room!.stuck).toEqual([]);
  useOnline.setState({ room: null });
  const people = Array.from({ length: 8 }, (_, i) => ({ id: `0000${i % 2}0${i}` }));
  expect(new Set(colorsOf(people).values()).size).toBe(8);
  expect(colorsOf([...people].reverse())).toEqual(colorsOf(people));

  const s = show(TopBar, { openFiles() {} });
  expect([s.text().includes('Saved'), !!s.find('Share'), !!s.find('Chat')]).toEqual([true, true, false]);
  useOnline.setState({ room: online({ others: new Map([['tab', { at: 0, who: { person: 'b0', name: 'Ben Oh', color: '#ffffff', trackId: null, regionIds: [], playhead: 0, playing: false, recording: true } }]]) }) });
  refresh();
  expect([s.text().includes('Online'), !!s.find('Chat'), !!s.find('Also here: Ben Oh (recording)')]).toEqual([true, true, true]);
  useView.setState({ size: 'phone' });
  refresh();
  expect([!!s.find('Share'), !!s.find('Chat'), !!s.find('Export')]).toEqual([true, true, false]);
  useView.setState({ size: 'wide' });
});

const button = (s: Shown, name: string | RegExp) => fire(s.get(name), 'onClick');
const SONG = { id: 's', name: 'Our song', owner: 'Anna Ray', role: 'owner' as const, at };

it('invites by username without a link to send, and shows it under that name', async () => {
  answers.of.invite = { code: 'c0de' };
  answers.of.sent = [{ id: 'i', mail: null, handle: 'ben_oh', role: 'editor', until: Date.now() + 86_400_000 }];
  useOnline.setState({ room: online() });
  const s = show(ShareDialog, {});
  type(s.all('input').find((el) => attribute(el, 'autoComplete') === 'off')!, ' @ben_oh ');
  await submit(s);
  expect(answers.asked).toContainEqual(['invite', { song: 's', role: 'editor', handle: 'ben_oh' }]);
  await vi.waitFor(() => { refresh(); expect(s.text()).toContain('waiting for @ben_oh in this studio'); expect(s.find('Take back the invitation: @ben_oh')).toBeDefined(); });
  expect(s.find('Invitation link')).toBeUndefined();
});

it('shows a band with its people, songs and chat, and closes it at once for whoever is out', async () => {
  const { BandLinks, BandPage } = await import('../src/ui/online/Bands.tsx');
  expect(show(BandLinks, {}).all('li')).toEqual([]);
  answers.at = { 'mybands/a0': { b: 'member', c: 'owner' }, 'bands/b': { name: 'The Band' }, 'bands/c': { name: 'Another' }, 'mine/a0': { s: 'owner', t: 'editor' }, 'songs/s': { title: 'Our song', by: 'Anna Ray' }, 'songs/t': { title: 'Theirs', by: 'Ben Oh', band: 'b' } };
  const opened: string[] = [];
  const page = show(BandPage, { id: 'b' });
  await vi.waitFor(() => { refresh(); expect(page.text()).toContain('Theirs'); });
  const links = show(BandLinks, { open: (id: string) => opened.push(id) });
  expect(links.all('li')).toHaveLength(2);
  fire(links.all('button')[1]!, 'onClick');
  expect(opened).toEqual(['b']);
  expect([page.text().includes('Our song'), page.find('Invite'), page.find('Delete band')]).toEqual([false, undefined, undefined]);

  line.on.get('crew/b')!.tell({ b0: { role: 'owner', name: 'Ben Oh' }, a0: { role: 'member', name: 'Anna Ray' } });
  line.on.get('talk/b')!.tell({ m: { by: 'b0', name: 'Ben Oh', text: 'At 1:23', at } });
  refresh();
  expect(page.text()).toMatch(/2 people[\s\S]*At 1:23/);
  // Times belong to one song, and a band has many.
  expect([page.find('Go to 1:23'), page.find('Remove Ben Oh from the band')]).toEqual([undefined, undefined]);
  type(page.all('textarea')[0]!, ' Hello ');
  fire(page.all('form')[0]!, 'onSubmit');
  await vi.waitFor(() => { expect(answers.asked.map(([what]) => what)).toContain('write'); });
  const [, sent] = answers.asked.find(([what]) => what === 'write')! as [string, Record<string, unknown>];
  expect([Object.keys(sent)[0]!.replace(/[0-9a-f-]{36}$/, 'key'), Object.values(sent)[0]]).toEqual(['talk/b/key', { by: 'a0', name: 'Anna Ray', text: 'Hello', at: 'now' }]);
  useOnline.setState({ room: online(), songs: [{ ...SONG }] });
  refresh();
  button(page, 'Move "Our song" into the band');
  await settle();
  expect(answers.asked).toContainEqual(['bandSong', { song: 's', band: 'b' }]);

  line.on.get('crew/b')!.tell({ b0: { role: 'owner', name: 'Ben Oh' } });
  await vi.waitFor(() => { refresh(); expect(page.text()).toContain('You are no longer in this band'); });
  expect([page.text().includes('At 1:23'), line.on.size]).toEqual([false, 0]);
});

it('makes a band, and the share window moves a song in and out', async () => {
  const { EditBandDialog } = await import('../src/ui/online/Bands.tsx');
  answers.of.bandNew = { band: 'b' };
  const s = show(EditBandDialog, {});
  expect(attribute(s.get('Create band'), 'disabled')).toBe(true);
  type(s.all('input')[0]!, 'The Band');
  await submit(s);
  expect(answers.asked).toContainEqual(['bandNew', { name: 'The Band', picture: null }]);
  s.close();

  useOnline.setState({ bands: [{ id: 'b', name: 'The Band', role: 'owner' }], songs: [{ ...SONG, band: 'b' }], room: online({ people: [{ ...ANNA, role: 'owner' }, { ...BEN, role: 'editor', band: true }] }) });
  const share = show(ShareDialog, {});
  expect([share.text().includes('through the band'), share.find('Remove Ben Oh')]).toEqual([true, undefined]);
  const select = share.all('select').find((el) => attribute(el, 'value') === 'b')!;
  fire(select, 'onChange', { target: { value: '', blur() {}, matches: () => true } });
  await settle();
  expect(answers.asked).toContainEqual(['bandSong', { song: 's', band: null }]);
});

it('the Library lists my bands and shows one in its main area, only for whoever is signed in', async () => {
  const { showBand } = await import('../src/ui/home/address.ts');
  vi.stubGlobal('history', { state: null, pushState: (_: unknown, __: string, to: string) => { location.hash = to; }, replaceState: (_: unknown, __: string, to: string) => { location.hash = /#.*$/.exec(to)?.[0] ?? ''; } });
  const id = crypto.randomUUID();
  const s = show(Home, { openFiles() {} });
  await settle();
  expect(s.text()).not.toContain('Bands');
  answers.at = { 'mybands/a0': { [id]: 'owner' }, [`bands/${id}`]: { name: 'The Band' } };
  useOnline.setState({ bands: [{ id, name: 'The Band', role: 'owner' }] });
  const all = () => s.all('nav')[0]!.children[0]!;
  const link = () => s.all('button').find((el) => el.children.length === 2 && attribute(el.children[1]!, 'children') === 'The Band');
  await vi.waitFor(() => { refresh(); expect(link()).toBeDefined(); });
  expect(s.text()).toContain('Bands');
  fire(link()!, 'onClick');
  await vi.waitFor(() => { refresh(); expect(s.find('Delete band')).toBeDefined(); });
  expect([location.hash, attribute(link()!, 'aria-current'), attribute(all(), 'aria-current'), s.find('Import')]).toEqual([`#band/${id}`, 'page', undefined, undefined]);
  button(s, 'All songs'); refresh();
  expect([location.hash, s.find('Delete band'), attribute(all(), 'aria-current'), !!s.find('Import')]).toEqual(['', undefined, 'page', true]);
  showBand(id);
  useOnline.setState({ me: null, bands: [] });
  refresh();
  expect([s.find('Delete band'), s.text().includes('Bands')]).toEqual([undefined, false]);
  showBand(null);
});

it('edits a profile, and says when a username is taken without losing what was typed', async () => {
  const { ProfileDialog, EditProfileDialog } = await import('../src/ui/online/Profile.tsx');
  const old = { id: 'a0', name: 'Anna Ray', handle: null, about: '', picture: null, songs: [{ id: 'p', name: 'Out', at, seconds: 61, copy: false }] };
  answers.of.profile = old;
  const s = show(ProfileDialog, {});
  await vi.waitFor(() => { refresh(); expect(s.find('Listen to Out')).toBeDefined(); });
  expect([s.find('Edit') !== undefined, s.find('Take down Out') !== undefined]).toEqual([true, true]);
  answers.of.profile = { ...old, id: 'b0', name: 'Ben Oh', handle: 'ben' };
  const his = show(ProfileDialog, { handle: 'ben' });
  await vi.waitFor(() => { refresh(); expect(his.text()).toContain('@ben'); });
  expect([his.find('Edit'), his.find('Take down Out')]).toEqual([undefined, undefined]);

  const form = show(EditProfileDialog, { old });
  type(form.all('input')[1]!, '@Anna_R');
  answers.of.describe = new Error('Someone else has this username. Choose another one.');
  await submit(form);
  expect(answers.asked).toContainEqual(['describe', { handle: 'anna_r', about: '' }]);
  expect([form.text().includes('Someone else has this username'), attribute(form.all('input')[1]!, 'value')]).toEqual([true, 'anna_r']);
});

it('a published song says who made it, is fetched only to be played, and offers a copy only where it is allowed', async () => {
  const { ListenDialog } = await import('../src/ui/online/Listen.tsx');
  const { PublishDialog } = await import('../src/ui/online/Publish.tsx');
  const it = { id: 'p', name: 'Out', text: 'Loud', picture: null, people: ['Ben Oh', 'Cleo'], seconds: 61, at, copy: false, mine: false, by: { name: 'Ben Oh', handle: 'ben' } };
  answers.of.listen = it;
  const s = show(ListenDialog, { id: 'p' });
  await vi.waitFor(() => { refresh(); expect(s.text()).toContain('with Cleo'); });
  expect([s.find('Open my own copy'), s.find(/^Play/) !== undefined, answers.asked.map(([what]) => what)]).toEqual([undefined, true, ['listen']]);
  answers.of.listen = { ...it, copy: true };
  const open = show(ListenDialog, { id: 'q' });
  await vi.waitFor(() => { refresh(); expect(open.find('Open my own copy')).toBeDefined(); });

  // Only the words of what is out already: no new mix is made or sent.
  answers.of.listen = { ...it, mine: true };
  answers.of.publish = { id: 'p' };
  const mine = show(PublishDialog, { online: 's', id: 'p' });
  await vi.waitFor(() => { refresh(); expect(mine.find('Save without a new mix')).toBeDefined(); });
  expect(mine.all('input').map((el) => attribute(el, 'value'))).toContain('http://studio.test/app/#listen/p');
  type(mine.all('textarea')[0]!, 'Louder');
  answers.asked = [];
  button(mine, 'Save without a new mix');
  await vi.waitFor(() => { expect(answers.asked).toContainEqual(['publish', { song: 's', name: 'Out', text: 'Louder', copy: false, asset: undefined, seconds: undefined }]); });
  expect(answers.asked.some(([what]) => what === 'reserve')).toBe(false);

  // What a copy of an imported song holds besides is said only where it matters.
  const says = () => { refresh(); return mine.text().includes('This song came from BandLab.'); };
  const allow = () => { button(mine, 'Others may open their own copy'); };
  await vi.waitFor(() => { refresh(); expect(attribute(mine.get('Others may open their own copy'), 'disabled')).toBe(false); });
  allow();
  const seen = [says()];
  const p = useStudio.getState().project;
  useStudio.getState().open({ ...p, exactMix: { assetId: 'x', delay: 0, signature: '', masterVolume: 1, untouched: p } });
  seen.push(says());
  allow();
  expect([...seen, says()]).toEqual([false, true, false]);
});

it('a link to a published song asks a stranger to sign in, and then opens', async () => {
  const { screens, watchOnline, proceed } = await import('../src/ui/online/session.ts');
  const seen: string[] = [];
  const spy = [vi.spyOn(screens, 'signIn').mockImplementation((about) => { seen.push(about); }), vi.spyOn(screens, 'listen').mockImplementation((id) => { seen.push(id); })];
  const id = crypto.randomUUID();
  const { me } = useOnline.getState();
  useOnline.setState({ me: null });
  location.hash = `#listen/${id}`;
  const off = watchOnline();
  expect(seen).toEqual(['Sign in to listen to this song.']);
  useOnline.setState({ me });
  proceed();
  expect(seen[1]).toBe(id);
  off();
  location.hash = '';
  for (const x of spy) x.mockRestore();
});

it('outlines what someone else has chosen, with their name once', () => {
  const [one, two] = [newTrack('instrument', 'One'), newTrack('instrument', 'Two')];
  let p = addTrack(addTrack(newProject('Song'), one), two);
  p = addRegion(addRegion(p, two.id, newMidiRegion(1, 2)), two.id, newMidiRegion(4, 1));
  const who = { person: 'b0', name: 'Ben', color: '#ffffff', trackId: two.id, regionIds: p.tracks[1]!.regions.map((r) => r.id), playhead: 0, playing: false, recording: false };
  const draw = (size: 'wide' | 'phone', heads: boolean, rowScale = 1) => outlines(p, { pps: 100, rowScale, automation: false, size }, [who], () => '#f2b84b', heads);
  expect(draw('wide', false)).toEqual([
    { left: 100, top: 77, width: 200, height: 72, color: '#f2b84b', name: 'Ben' }, { left: 400, top: 77, width: 100, height: 72, color: '#f2b84b', name: '' },
  ]);
  expect(draw('wide', true)).toEqual([{ left: 0, top: 77, width: 0, height: 72, color: '#f2b84b', name: 'Ben' }]);
  expect(draw('wide', true, 0.5)[0]!.name).toBe('');
  expect(draw('phone', false)).toHaveLength(3);
});

it('keeps unsent edits with the song', async () => {
  const project = newProject('Kept');
  const link = { id: project.id, song: 's', person: 'a0', name: 'Kept', role: 'owner' as const, messages: [], seen: 0 };
  const state = { project, number: 4, shown: { ...project, name: 'Changed' }, client: 'c', n: 2, sent: null, rounded: false };
  const [mine, other] = [crypto.randomUUID(), crypto.randomUUID()];
  await keep.put(link, mine, state);
  // Another tab with the same song keeps its own.
  await keep.put({ ...link, seen: 7 }, other, { ...state, shown: project });
  await keep.put({ ...link, id: 'another song' }, crypto.randomUUID(), state);
  expect((await keep.links())[0]).toEqual({ ...link, seen: 7 });
  expect((await keep.slots(project.id)).sort()).toEqual([mine, other].sort());
  expect(await keep.state(project.id, mine)).toEqual(state);
  await keep.drop(project.id, other);
  expect(await keep.slots(project.id)).toEqual([mine]);
  // Messages one by one, so two tabs can't write over each other's.
  const said = ['2', '1'].map((at) => ({ key: crypto.randomUUID(), text: `Said at ${at}`, at }));
  for (const m of said) await keep.say(project.id, m);
  await keep.say('another song', said[0]!);
  await keep.put(link, mine, state);
  expect(await keep.outbox(project.id)).toEqual([said[1], said[0]]);
  await keep.said(project.id, said[1]!.key);
  expect(await keep.outbox(project.id)).toEqual([said[0]]);
  await keep.remove(project.id);
  expect([(await keep.links()).length, await keep.slots(project.id), (await keep.slots('another song')).length]).toEqual([1, [], 1]);
  expect([await keep.outbox(project.id), (await keep.outbox('another song')).length]).toEqual([[], 1]);
});

it('a song comes back with its newest name: from the Library, or as it was before the tab was gone', async () => {
  const { watchRoom } = await import('../src/ui/online/room.ts');
  const { db } = await import('../src/ui/session.ts');
  const { sharing } = await import('../src/ui/song.ts');
  watchRoom();
  const project = newProject('Old name');
  await db.save(project);
  const link = { id: project.id, song: 's', person: 'a0', name: 'Old name', role: 'owner' as const, messages: [], seen: 0 };
  const shown = { ...project, name: 'New name' };
  await keep.put(link, crypto.randomUUID(), { project: shown, number: 1, shown, client: 'c', n: 0, sent: null, rounded: false });
  expect((await sharing.load(project.id))!.name).toBe('New name');
  await db.rename(project.id, 'Newest name');
  expect((await sharing.load(project.id))!.name).toBe('Newest name');
  await keep.remove(project.id);

  // Another tab has it, with a tempo that wasn't sent. This one begins at the server's tempo, with the loop on the same bars.
  const slot = crypto.randomUUID();
  const faster = { ...project, bpm: 240, loop: { start: 1, end: 2, enabled: true } };
  await keep.put(link, slot, { project, number: 1, shown: faster, client: 'c', n: 0, sent: null, rounded: true });
  let free = () => {};
  await new Promise<void>((held) => { void navigator.locks.request(`openlab-online-${slot}`, () => new Promise<void>((done) => { free = done; held(); })); });
  expect(await sharing.load(project.id)).toMatchObject({ bpm: 120, loop: { start: 2, end: 4, enabled: true } });
  free();
  await keep.remove(project.id);
});

it('keeps what a listener recorded in a song of their own, and says so', async () => {
  const { refused } = await import('../src/ui/online/room.ts');
  const { keepFile } = await import('../src/ui/sounds.ts');
  const { db } = await import('../src/ui/session.ts');
  const { useToasts } = await import('../src/ui/toast.ts');
  const { project } = useStudio.getState();
  const take = { id: 'take', name: 'Take', kind: 'audio' as const, ext: 'wav', duration: 1 };
  keepFile('take', new Blob(['sound']));
  refused.show('You can only listen to this song.', { ...project, assets: { take } }, true);
  await vi.waitFor(() => { expect(JSON.stringify(useToasts.getState())).toContain('You can only listen to this song, so what you added is in a song of your own'); });
  const [copy] = (await db.list()).filter((x) => x.name === 'Our song (my version)');
  expect(copy!.id).not.toBe(project.id);
  expect((await db.load(copy!.id)).assets).toEqual({ take });
  expect(await (await db.asset('take'))!.text()).toBe('sound');
});

const { AccountDialog } = await import('../src/ui/online/YourAccount.tsx');
const { ListenDialog } = await import('../src/ui/online/Listen.tsx');
const { DialogHost, closeDialog } = await import('../src/ui/dialogs/ask.tsx');
const { screens } = await import('../src/ui/online/session.ts');
const { Refused } = await import('../src/online/client.ts');

it('says before deleting an account what others lose and what isn\'t here, asks for the word and a new sign-in, and keeps the songs', async () => {
  const { db } = await import('../src/ui/session.ts');
  const { signInAgain, signOut } = await import('../src/online/auth.ts');
  const kept = newProject('Kept here');
  await db.save(kept);
  const link = { id: kept.id, song: 's1', person: 'a0', name: 'Kept here', role: 'owner' as const, messages: [], seen: 0 };
  await keep.put(link);
  await keep.put({ ...link, id: 'of-ben', person: 'b0' });
  await db.saveSound({ id: 'rain', name: 'Rain', tags: [], bpm: null, key: null, duration: 1, ext: 'wav', addedAt: 1, account: 'a0', file: new Blob(['x']) } as never);
  localStorage.setItem('openlab:own-sounds', JSON.stringify({ a0: { on: true, gone: {} }, b0: { on: true, gone: {} } }));
  answers.at = {
    'mine/a0': { s1: 'owner', s2: 'owner', s3: 'editor' }, 'songs/s1': { title: 'Kept here', owner: 'a0' }, 'songs/s2': { title: 'Only online', owner: 'a0' }, 'songs/s3': { title: 'Bens song', owner: 'b0' },
    'members/s1': { a0: { role: 'owner', name: 'Anna Ray' }, b0: { role: 'editor', name: 'Ben Oh' } }, 'members/s2': { a0: { role: 'owner', name: 'Anna Ray' } },
  };
  const host = show(DialogHost, {});
  const account = show(AccountDialog, {});
  expect(account.text()).toContain('anna@example.test');
  expect(account.text()).not.toContain('Reported songs');
  fire(account.get('Delete account'), 'onClick');
  await vi.waitFor(() => { refresh(); expect(host.text()).toContain('Kept here, with Ben Oh'); });
  expect(host.text()).toMatch(/aren't in this browser.*Only online/);
  expect(host.text()).not.toContain('Bens song');
  const button = () => host.get('Delete everything');
  type(host.all('input')[0]!, 'delete');
  expect(attribute(button(), 'disabled')).toBe(true);
  type(host.all('input')[0]!, 'DELETE');
  expect(attribute(button(), 'disabled')).toBe(false);

  answers.of.deleteAccount = new Refused('Sign in again first.', 401);
  await submit(host);
  await vi.waitFor(() => { refresh(); expect(field(host, 'password')).toBeDefined(); });
  expect([signOut, signInAgain].map((x) => vi.mocked(x).mock.calls.length)).toEqual([0, 0]);
  expect((await keep.links()).some((l) => l.id === kept.id)).toBe(true);
  type(field(host, 'password'), 'secret-1');
  let left = 2;
  Object.defineProperty(answers.of, 'deleteAccount', { get: () => ({ done: !left-- }), configurable: true });
  await submit(host);
  await vi.waitFor(() => expect(signOut).toHaveBeenCalledOnce());
  expect(signInAgain).toHaveBeenCalledWith('secret-1');
  expect(answers.asked.filter(([what]) => what === 'deleteAccount')).toHaveLength(4);
  // The song is an ordinary one now, and what belongs to another account here is left alone.
  expect((await db.list()).some((x) => x.id === kept.id)).toBe(true);
  expect((await keep.links()).map((l) => l.id)).toEqual(expect.not.arrayContaining([kept.id]));
  expect((await keep.links()).some((l) => l.id === 'of-ben')).toBe(true);
  expect((await db.sounds()).find((x) => x.id === 'rain')?.account).toBeUndefined();
  expect(JSON.parse(localStorage.getItem('openlab:own-sounds')!)).toEqual({ b0: { on: true, gone: {} } });
  await keep.remove('of-ben');
  closeDialog();
});

it('an account whose deletion broke off can only be deleted further', async () => {
  useOnline.setState({ me: { ...ANNA, name: null, email: 'anna@example.test', verified: true, invited: false, admin: false, leaving: true } });
  const s = show(AccountDialog, {});
  expect(s.text()).toContain('was interrupted');
  expect(attribute(s.get('Delete the rest'), 'disabled')).toBe(false);
  const { accountItems } = await import('../src/ui/online/Account.tsx');
  expect(accountItems().map((x) => (typeof x === 'object' && 'label' in x ? x.label : x))).toEqual(['Your account', 'line', 'Sign out']);
});

it('goes on in the same tab when deleting the account breaks off', async () => {
  useOnline.setState({ me: { ...ANNA, email: 'anna@example.test', verified: true, invited: true, admin: false } });
  answers.at = {};
  answers.of = { deleteAccount: new Refused('Something went wrong in the online studio.', 500), who: { verified: true, invited: true, admin: false, name: ANNA.name } };
  const host = show(DialogHost, {});
  fire(show(AccountDialog, {}).get('Delete account'), 'onClick');
  await vi.waitFor(() => { refresh(); expect(host.text()).not.toContain('Looking at your songs'); });
  type(host.all('input')[0]!, 'DELETE');
  answers.of.who = { verified: true, invited: false, admin: false, name: null, leaving: true };
  await submit(host);
  await vi.waitFor(() => { refresh(); expect(host.text()).toContain('was interrupted'); });
  expect(host.text()).toContain('Something went wrong');
  expect(attribute(host.get('Delete the rest'), 'disabled')).toBe(false);
  closeDialog();
});

it('allows going on when the songs can\'t be looked up because deleting has begun', async () => {
  useOnline.setState({ me: { ...ANNA, email: 'anna@example.test', verified: true, invited: true, admin: false } });
  Object.defineProperty(answers, 'at', { get() { throw new Refused('This song is private.', 403); }, configurable: true });
  answers.of = { who: { verified: true, invited: false, admin: false, name: null, leaving: true } };
  const host = show(DialogHost, {});
  fire(show(AccountDialog, {}).get('Delete account'), 'onClick');
  await vi.waitFor(() => { refresh(); expect(attribute(host.get('Delete the rest'), 'disabled')).toBe(false); });
  Object.defineProperty(answers, 'at', { value: {}, writable: true, configurable: true });
  closeDialog();
});

it('somebody else\'s published song can be reported, and whoever runs the studio decides', async () => {
  const song = { id: 'p1', name: 'Loud', text: '', picture: null, people: [], seconds: 10, at, copy: false, mine: false, by: { name: 'Ben Oh', handle: null } };
  answers.of = { listen: { ...song, mine: true } };
  const own = show(ListenDialog, { id: 'p1' });
  await vi.waitFor(() => { refresh(); expect(own.text()).toContain('Ben Oh'); });
  expect(own.find('Report')).toBeUndefined();

  answers.of = { listen: song, report: {}, reportEnd: {}, reports: [{ id: 'p1', name: 'Loud', by: 'Ben Oh', at: 7, reports: [{ reason: 'other', text: 'Not music', name: 'Cleo', at: 7 }] }] };
  const host = show(DialogHost, {});
  const page = show(ListenDialog, { id: 'p1' });
  await vi.waitFor(() => { refresh(); expect(page.find('Report')).toBeDefined(); });
  fire(page.get('Report'), 'onClick');
  await settle();
  fire(host.all('select')[0]!, 'onChange', { target: { value: 'other', blur() {}, matches: () => true } });
  await settle();
  expect(attribute(host.get('Send report'), 'disabled')).toBe(true);
  type(host.all('textarea')[0]!, ' Not music ');
  await submit(host);
  expect(answers.asked).toContainEqual(['report', { id: 'p1', reason: 'other', text: 'Not music' }]);
  closeDialog();

  useOnline.setState((s) => ({ me: { ...s.me!, admin: true, owner: true } }));
  const account = show(AccountDialog, {});
  await vi.waitFor(() => { refresh(); expect(account.text()).toMatch(/Loud.*By Ben Oh.*Something else.*Not music.*Cleo/); });
  const listen = vi.spyOn(screens, 'listen').mockImplementation(() => {});
  fire(account.get('Open Loud'), 'onClick');
  expect(listen).toHaveBeenCalledWith('p1');
  fire(account.get('Dismiss the reports of Loud'), 'onClick');
  await vi.waitFor(() => expect(answers.asked).toContainEqual(['reportEnd', { id: 'p1', at: 7 }]));
  fire(account.get('Take down Loud'), 'onClick');
  await settle();
  // Asked first.
  expect(answers.asked).not.toContainEqual(['reportEnd', { id: 'p1', down: true }]);
  fire(host.get('Take it down'), 'onClick');
  await vi.waitFor(() => expect(answers.asked).toContainEqual(['reportEnd', { id: 'p1', down: true }]));
  closeDialog();
});

it('links to privacy and terms where someone signs in, in the account and in the Library', () => {
  for (const s of [show(SignInDialog, {}), show(AccountDialog, {}), show(Home, { openFiles() {} })]) {
    expect(s.all('a').map((a) => attribute(a, 'href')).filter((x) => /privacy|terms/.test(String(x))).sort()).toEqual(['./privacy.html', './terms.html']);
  }
});

it('shows nothing of all this where no server is set up', async () => {
  vi.stubEnv('VITE_DOORMAN_URL', '');
  vi.resetModules();
  const bare = { ...await import('../src/ui/TopBar.tsx'), ...await import('../src/ui/home/Home.tsx'), ...await import('../src/ui/online/Account.tsx') };
  const bar = show(bare.TopBar, { openFiles() {} });
  const start = show(bare.Home, { openFiles() {} });
  for (const s of [bar, start]) for (const name of ['Share', 'Chat', 'Sign in', /^Account/]) expect(s.find(name)).toBeUndefined();
  expect(start.text()).toContain('Nothing is uploaded.');
  expect(bare.accountItems()).toEqual([]);
  expect(show(Home, { openFiles() {} }).find(/^Account, Anna Ray/)).toBeDefined();
});
