/** The online screens without a server: signing in, sharing, chat, and what the top bar says. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { attribute, closeAll, fire, press, refresh, settle, show, type Shown, Stand } from './dock-kit.ts';
import { indexedDb } from './online-kit.ts';
import { addRegion, addTrack, newMidiRegion, newProject, newTrack } from '../src/model/ops.ts';
import type { Room } from '../src/ui/online/state.ts';

const auth = vi.hoisted(() => ({ signIn: vi.fn(async (..._: unknown[]) => {}), register: vi.fn(async () => ({ session: null })), emailLink: vi.fn(async (..._: unknown[]) => {}) }));
const answers = vi.hoisted(() => ({ asked: [] as [string, unknown][], of: {} as Record<string, unknown>, rows: [] as unknown[] }));
vi.mock('../src/online/auth.ts', () => ({ ...auth, google: vi.fn(), forgotPassword: vi.fn(), newPassword: vi.fn(), signOut: vi.fn(), watchPerson: vi.fn(async () => () => {}) }));
vi.mock('../src/online/client.ts', () => {
  const query = (): object => new Proxy({}, {
    get: (_, key) => (key === 'then' ? (done: (v: unknown) => void) => done({ data: answers.rows, error: null }) : key === 'maybeSingle' ? async () => ({ data: answers.rows[0] ?? null, error: null }) : query),
  });
  return { rpc: async (name: string, args: unknown) => { answers.asked.push([name, args]); return answers.of[name] ?? []; }, client: async () => ({ from: query }), checked: (r: { data: unknown }) => r.data };
});
vi.stubEnv('VITE_SUPABASE_URL', 'http://studio.test');
vi.stubEnv('VITE_SUPABASE_KEY', 'key');
vi.stubGlobal('indexedDB', indexedDb());
vi.stubGlobal('location', new URL('http://studio.test/app/'));
Object.assign(Stand.prototype, { showModal() {}, close() {} });

const { useStudio } = await import('../src/model/store.ts');
const { useOnline, lineText, unread, colorsOf } = await import('../src/ui/online/state.ts');
const { SignInDialog } = await import('../src/ui/online/SignIn.tsx');
const { EditProfileDialog } = await import('../src/ui/online/Profile.tsx');
const { ShareDialog } = await import('../src/ui/online/ShareDialog.tsx');
const { ChatPanel, openChat } = await import('../src/ui/online/Chat.tsx');
const { useNotes } = await import('../src/ui/notes.ts');
const { TopBar } = await import('../src/ui/TopBar.tsx');
const { StartScreen } = await import('../src/ui/StartScreen.tsx');
const { transport, useView } = await import('../src/ui/session.ts');
const { outlines } = await import('../src/ui/online/Others.tsx');
const { keep } = await import('../src/ui/online/keep.ts');

const ANNA = { id: 'a0', handle: 'anna', name: 'Anna Ray', picture: null };
const BEN = { id: 'b0', handle: 'ben', name: 'Ben Oh', picture: null };
const at = '2026-01-02T10:00:00Z';
const online = (change: Partial<Room> = {}): Room => ({
  song: 's', role: 'owner', line: 'online', waiting: 0, people: [{ ...ANNA, role: 'owner', in_band: false }, { ...BEN, role: 'listener', in_band: false }],
  others: new Map(), messages: [], outbox: [], seen: 0, names: {}, upload: null, starting: false, problem: '', ...change,
});
const type = (el: Stand, value: string) => { el.value = value; fire(el, 'onChange'); };
const field = (s: Shown, kind: string) => s.all('input').find((el) => attribute(el, 'type') === kind)!;
const submit = async (s: Shown) => { fire(s.all('form')[0]!, 'onSubmit'); await settle(); await settle(); };

beforeEach(() => {
  answers.asked = [];
  answers.of = {};
  answers.rows = [];
  useStudio.getState().open(newProject('Our song'));
  useOnline.setState({ me: { ...ANNA, email: 'anna@example.test', invited: true, profile: { ...ANNA, bio: '', admin: false } }, room: null, chat: false, songs: [], invites: [] });
});
afterEach(() => { closeAll(); vi.clearAllMocks(); vi.useRealTimers(); });

it('signs in, and says in plain words why it didn\'t work', async () => {
  auth.signIn.mockRejectedValueOnce(new Error('Invalid login credentials'));
  const s = show(SignInDialog, {});
  expect(s.find('Continue with Google')).toBeUndefined();
  type(field(s, 'email'), ' anna@example.test ');
  type(field(s, 'password'), 'secret-1');
  await submit(s);
  expect(auth.signIn).toHaveBeenCalledWith('anna@example.test', 'secret-1');
  expect(s.text()).toContain('That email and password don\'t belong together.');
  fire(s.get('Email me a link'), 'onClick');
  expect([field(s, 'password'), s.text().includes('belong together')]).toEqual([undefined, false]);
  await submit(s);
  expect(auth.emailLink).toHaveBeenCalledWith('anna@example.test');
  expect(s.text()).toContain('A link is on its way to anna@example.test');
});

it('says while typing whether a handle is free', async () => {
  vi.useFakeTimers();
  useOnline.setState((s) => ({ me: { ...s.me!, profile: null } }));
  const s = show(EditProfileDialog, { first: true });
  const [name, handle] = s.all('input');
  type(name!, 'Anna');
  answers.of.find_profile = [BEN];
  type(handle!, '@Ben');
  expect(handle!.fiber.props.value).toBe('ben');
  await vi.advanceTimersByTimeAsync(400);
  refresh();
  expect(s.text()).toContain('Someone else has this one.');
  expect(attribute(s.get('Go on'), 'disabled')).toBe(true);
  answers.of.find_profile = [];
  type(handle!, 'anna_r');
  await vi.advanceTimersByTimeAsync(400);
  refresh();
  expect(s.text()).toContain('This one is free.');
  expect(attribute(s.get('Go on'), 'disabled')).toBe(false);
  type(handle!, 'a');
  expect(s.text()).toContain('Use 2 to 32 small letters');
});

it('explains putting a song online, and lets only the owner invite and change roles', async () => {
  answers.of.room = { used: 800_000_000, mine: 250_000_000, total: 1_000_000_000, most: 300_000_000 };
  const s = show(ShareDialog, {});
  await vi.waitFor(() => { refresh(); expect(s.text()).toContain('You have 50 MB left online.'); });
  expect(s.text()).toContain('Only people you invite can open it, and it keeps a copy on this computer.');

  answers.of.invite = 'c0de';
  useOnline.setState({ room: online() });
  refresh();
  fire(s.get('What Ben Oh may do'), 'onChange', { target: { value: 'editor', blur() {}, matches: () => true } });
  await settle();
  expect(answers.asked).toContainEqual(['set_role', { s: 's', who: 'b0', access: 'editor' }]);
  type(s.all('input').find((el) => attribute(el, 'autoComplete') === 'off')!, 'new@example.test');
  await submit(s);
  expect(answers.asked).toContainEqual(['invite', { s: 's', b: null, access: 'editor', handle: null, mail: 'new@example.test' }]);
  await vi.waitFor(() => { refresh(); expect(s.all('input').map((el) => attribute(el, 'value'))).toContain('http://studio.test/app/#invite=c0de'); });

  useOnline.setState({ room: online({ role: 'listener' }) });
  refresh();
  expect([s.find('Invite'), s.find('Publish'), s.find('Remove Ben Oh'), s.find('Stop sharing')]).toEqual([undefined, undefined, undefined, undefined]);
  expect(s.find('Leave song')).toBeDefined();
});

it('shows messages, goes to a time in them, and marks what still waits', () => {
  const seek = vi.spyOn(transport, 'seek').mockImplementation(() => {});
  const message = { at, key: null as unknown as string };
  useOnline.setState({
    room: online({
      messages: [{ ...message, id: 1, author: 'b0', kind: 'joined', text: 'joined' }, { ...message, id: 2, author: 'b0', kind: 'text', text: 'Louder at 1:23, not 12:345' }, { ...message, id: 3, author: 'a0', kind: 'text', text: 'Done' }],
      outbox: [{ key: 'k', text: 'On the train', at }],
    }),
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
  expect(lineText(online({ line: 'reconnecting', waiting: 2 }))).toBe('Reconnecting');
  expect(lineText(online({ line: 'offline', waiting: 3 }))).toBe('Offline: 3 changes waiting');
  expect(lineText(online({ line: 'offline', waiting: 1 }))).toBe('Offline: 1 change waiting');
  expect(lineText(online({ upload: { done: 1, total: 4 } }))).toBe('Sending sounds, 25 %');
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

it('outlines what someone else has chosen, with their name once', () => {
  const [one, two] = [newTrack('instrument', 'One'), newTrack('instrument', 'Two')];
  let p = addTrack(addTrack(newProject('Song'), one), two);
  p = addRegion(addRegion(p, two.id, newMidiRegion(1, 2)), two.id, newMidiRegion(4, 1));
  const who = { person: 'b0', name: 'Ben', color: '#ffffff', trackId: two.id, regionIds: p.tracks[1]!.regions.map((r) => r.id), playhead: 0, playing: false, recording: false };
  const draw = (size: 'wide' | 'phone', heads: boolean) => outlines(p, { pps: 100, rowScale: 1, automation: false, size }, [who], () => '#f2b84b', heads);
  expect(draw('wide', false)).toEqual([
    { left: 100, top: 72, width: 200, height: 72, color: '#f2b84b', name: 'Ben' }, { left: 400, top: 72, width: 100, height: 72, color: '#f2b84b', name: '' },
  ]);
  expect(draw('wide', true)).toEqual([{ left: 0, top: 72, width: 0, height: 72, color: '#f2b84b', name: 'Ben' }]);
  expect(draw('phone', false)).toHaveLength(3);
});

it('keeps unsent edits with the song', async () => {
  const project = newProject('Kept');
  const link = { id: project.id, song: 's', person: 'a0', name: 'Kept', role: 'owner' as const, messages: [], outbox: [{ key: 'k', text: 'Hi', at }], seen: 0 };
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
  await keep.remove(project.id);
  expect([(await keep.links()).length, await keep.slots(project.id), (await keep.slots('another song')).length]).toEqual([1, [], 1]);
});

it('a song comes back with its newest name: from the start screen, or as it was before the tab was gone', async () => {
  const { watchRoom } = await import('../src/ui/online/room.ts');
  const { db } = await import('../src/ui/session.ts');
  const { sharing } = await import('../src/ui/song.ts');
  watchRoom();
  const project = newProject('Old name');
  await db.save(project);
  const link = { id: project.id, song: 's', person: 'a0', name: 'Old name', role: 'owner' as const, messages: [], outbox: [], seen: 0 };
  const shown = { ...project, name: 'New name' };
  await keep.put(link, crypto.randomUUID(), { project: shown, number: 1, shown, client: 'c', n: 0, sent: null, rounded: false });
  expect((await sharing.load(project.id))!.name).toBe('New name');
  await db.rename(project.id, 'Newest name');
  expect((await sharing.load(project.id))!.name).toBe('Newest name');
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

it('shows nothing of all this where no server is set up', async () => {
  vi.stubEnv('VITE_SUPABASE_URL', '');
  vi.resetModules();
  const bare = { ...await import('../src/ui/TopBar.tsx'), ...await import('../src/ui/StartScreen.tsx'), ...await import('../src/ui/online/Account.tsx') };
  const bar = show(bare.TopBar, { openFiles() {} });
  const start = show(bare.StartScreen, { openFiles() {} });
  for (const s of [bar, start]) for (const name of ['Share', 'Chat', 'Sign in', /^Account/]) expect(s.find(name)).toBeUndefined();
  expect(start.text()).toContain('Nothing is uploaded.');
  expect(bare.accountItems()).toEqual([]);
  expect(show(StartScreen, { openFiles() {} }).find(/^Account, Anna Ray/)).toBeDefined();
});
