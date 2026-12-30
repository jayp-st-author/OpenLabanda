/** The open online song without a server: what it says about sounds that are missing, and messages from one song to the next. */
import { afterEach, expect, it, vi } from 'vitest';
import './dock-kit.ts';
import { indexedDb } from './online-kit.ts';
import { addRegion, addTrack, newAudioRegion, newProject, newTrack } from '../src/model/ops.ts';
import type { Project } from '../src/model/types.ts';
import type { OnlineSound } from '../src/online/sounds.ts';

const server = vi.hoisted(() => ({
  old: null as Project | null, sent: null as Project | null, files: [] as OnlineSound[], songs: 0, lines: [] as { onLine(up: boolean): void; onChange(change: (p: Project) => Project): void }[], posted: [] as string[], connected: true,
  upload: async (_asset: string): Promise<void> => {}, post: async (_text: string): Promise<void> => {},
  list: async (): Promise<OnlineSound[]> => server.files, download: async () => new Blob(['sound']),
}));
vi.mock('../src/online/songs.ts', async (real) => ({ ...await real<object>(), version: async () => server.old, newSong: async (p: Project) => ((server.sent = p), { song: `song ${++server.songs}`, there: false }) }));
vi.mock('../src/online/chat.ts', async (real) => ({ ...await real<object>(), post: async (song: string, _me: unknown, text: string) => { server.posted.push(`${song}: ${text}`); await server.post(text); } }));
vi.mock('../src/online/sounds.ts', () => ({ sounds: () => server.list(), upload: async (_song: string, asset: string) => server.upload(asset), download: () => server.download(), room: vi.fn() }));
vi.mock('../src/online/live.ts', () => ({
  MESSAGES: 500,
  goLive: (_song: string, hooks: { start: { project: Project; shown: Project }; onLine(up: boolean): void; onChange(change: (p: Project) => Project): void }) => {
    server.lines.push(hooks);
    let { shown } = hooks.start;
    return { song: { get project() { return shown; }, waiting: 0, settled: true, get kept() { return { ...hooks.start, shown }; }, edit(p: Project) { shown = p; } }, people: { show() {} }, get connected() { return server.connected; }, close() {} };
  },
}));
vi.stubGlobal('indexedDB', indexedDb());

const { useStudio } = await import('../src/model/store.ts');
const { lineText, stuckText, useOnline } = await import('../src/ui/online/state.ts');
const { goBackOnline, putOnline, retry, say, tryAgain, watchRoom } = await import('../src/ui/online/room.ts');
const { keepFile } = await import('../src/ui/sounds.ts');
const { db } = await import('../src/ui/session.ts');
const { Refused } = await import('../src/online/client.ts');
const { keep } = await import('../src/ui/online/keep.ts');
const { duplicateSong, openProject, openSaved, saveNow, sharing, useApp } = await import('../src/ui/song.ts');
watchRoom();

const room = () => useOnline.getState().room!;
const line = () => lineText(useOnline.getState().room);
/** A clip with a sound of its own. */
const clip = (name: string, start = 0) => (p: Project): Project => {
  const next = { ...p, assets: { ...p.assets, [name]: { id: name, name, kind: 'audio' as const, ext: 'wav', duration: 1 } } };
  return addRegion(next, p.tracks[0]!.id, newAudioRegion(name, start, 1, name));
};
async function online(name: string): Promise<void> {
  useOnline.setState({ me: { id: 'a0', email: 'anna@example.test', name: 'Anna', verified: true, invited: true, admin: false } });
  useStudio.getState().open(addTrack(newProject(name), newTrack('audio', 'Voice')));
  await putOnline();
  server.lines.at(-1)!.onLine(true);
}
const edit = (change: (p: Project) => Project) => useStudio.getState().edit('Edit', change);
afterEach(async () => { await sharing.closing(); server.files = []; server.posted = []; server.upload = async () => {}; server.post = async () => {}; retry.first = 5000; server.connected = true; useApp.setState({ screen: 'start' }); });

it('names a sound that nobody has online, or not all of it, and gets it by itself once it is there', async () => {
  retry.first = 20;
  await online('Missing');
  await expect.poll(line).toBe('Online');
  // As from a saved version: clips whose sounds the server doesn't know, or that someone never finished sending.
  server.files = [{ asset: 'half', bytes: 5, ready: false }];
  edit((p) => clip('half', 2)(clip('ghost')(p)));
  await expect.poll(line).toBe('Sounds missing');
  expect(room().stuck.map((x) => [x.name, x.way]).sort()).toEqual([['ghost', 'get'], ['half', 'get']]);
  expect(stuckText(room().stuck)).toContain('couldn\'t be fetched, so they stay silent here.');
  // Pressing it while nothing has changed doesn't make it look as if all were well.
  tryAgain();
  await expect.poll(() => room().stuck.length).toBe(2);
  server.files = [{ asset: 'half', bytes: 5, ready: true }];
  await expect.poll(() => room().stuck.map((x) => x.name)).toEqual(['ghost']);
  expect(await (await db.asset('half'))!.text()).toBe('sound');
  // The clip goes, and with it what is missing. A take that no clip plays isn't missed.
  edit((p) => ({ ...p, tracks: p.tracks.map((t) => ({ ...t, regions: [] })), notes: 'x', assets: { ...p.assets } }));
  await expect.poll(line).toBe('Online');
});

it('never says "Online" between the first time a sound isn\'t taken and the next', async () => {
  retry.first = 60_000;
  await online('Not sent');
  await expect.poll(line).toBe('Online');
  for (const [name, why] of [['take', 'The sound wasn\'t taken (503).'], ['other', 'Someone else is sending this sound.']] as const) {
    const upload = vi.fn(async () => { throw new Error(why); });
    server.upload = upload;
    keepFile(name, new Blob(['sound']));
    edit(clip(name));
    await vi.waitFor(() => { expect(upload).toHaveBeenCalled(); });
    await expect.poll(() => room().upload).toBeNull();
    expect([line(), room().stuck.at(-1)]).toEqual(['Sounds not sent', { id: name, name, way: 'send', over: false }]);
  }
  server.upload = async () => {};
  tryAgain();
  await expect.poll(line).toBe('Online');
});

it('a message that hangs in one song doesn\'t hold back those of the next', async () => {
  let arrive = () => {};
  server.post = (text) => (text === 'First' ? new Promise((done) => { arrive = done; }) : Promise.resolve());
  await online('One');
  say('First');
  await expect.poll(() => server.posted.length).toBe(1);
  await sharing.closing();
  await online('Two');
  const two = room().song;
  say('Second');
  await expect.poll(() => server.posted).toContain(`${two}: Second`);
  await expect.poll(() => room().outbox).toEqual([]);
  // The old answer comes in the end and changes nothing here.
  arrive();
  say('Third');
  await expect.poll(() => server.posted.at(-1)).toBe(`${two}: Third`);
  await expect.poll(() => room().outbox).toEqual([]);
});

it('saves what is changed while the unsent edits are being kept, before another song opens', async () => {
  await online('Old');
  const { id } = useStudio.getState().project;
  useApp.setState({ screen: 'studio' });
  edit((p) => ({ ...p, notes: 'early' }));
  let saved = '';
  vi.spyOn(db, 'save').mockImplementation(async (p) => {
    if (p.id !== id) return [];
    // Comes when the song is saved, and the room is still writing to this browser.
    if (!saved) setTimeout(() => edit((now) => ({ ...now, notes: 'late' })));
    saved = p.notes;
    return [];
  });
  await openProject(newProject('New'));
  expect([useStudio.getState().project.name, saved, useOnline.getState().room]).toEqual(['New', 'late', null]);
  useApp.setState({ screen: 'start' });
  vi.restoreAllMocks();
});

it('going back to a version with another tempo leaves the playback loop on its bars', async () => {
  await online('Tempo');
  server.old = { ...useStudio.getState().project, bpm: 60 };
  edit((p) => ({ ...p, loop: { start: 2, end: 4, enabled: true } }));
  await goBackOnline('v');
  expect(useStudio.getState().project).toMatchObject({ bpm: 60, loop: { start: 4, end: 8, enabled: true } });
});

// --- Whose sounds are sent ---------------------------------------------------------------------

/** What someone else did, as it comes from the server. */
const others = (change: (p: Project) => Project) => server.lines.at(-1)!.onChange(change);
const bare = (p: Project): Project => ({ ...p, tracks: p.tracks.map((t) => ({ ...t, regions: [] })) });
const isOnline = (name: string) => server.files.some((f) => f.asset === name);
/** Whatever is sent is there from then on. Gives the names in the order they came. */
function sending(): string[] {
  const sent: string[] = [];
  server.upload = async (asset) => { sent.push(asset); server.files = [...server.files, { asset, bytes: 5, ready: true }]; };
  return sent;
}
/** A song of this browser, saved with its sounds, and online. */
async function shared(name: string, change: (p: Project) => Project, files: string[]): Promise<string> {
  useOnline.setState({ me: { id: 'a0', email: 'anna@example.test', name: 'Anna', verified: true, invited: true, admin: false } });
  const p = change(addTrack(newProject(name), newTrack('audio', 'Voice')));
  await openProject(p, new Map(files.map((id) => [id, new Blob([id])])));
  return p.id;
}
const up = async () => { await putOnline(); server.lines.at(-1)!.onLine(true); };
/** As after a reload. */
const again = async (id: string) => { await sharing.flush(); await sharing.closing(); await openSaved(id); };
/** Long enough for a sound to be sent that shouldn't be. */
const quiet = () => new Promise((done) => { setTimeout(done, 150); });

it('a sound whose clip was deleted before stays private, also when someone else names it, and undo still shares it', async () => {
  const sent = sending();
  await shared('Private', clip('voice'), ['voice', 'secret', 'other']);
  edit(clip('secret', 2));
  edit(clip('other', 4));
  edit((p) => ({ ...p, tracks: p.tracks.map((t) => ({ ...t, regions: t.regions.filter((r) => r.name === 'voice') })) }));
  await up();
  expect(Object.keys(server.sent!.assets)).toEqual(['voice']);
  expect(Object.keys(useStudio.getState().project.assets)).toEqual(['voice']);
  await expect.poll(() => sent).toEqual(['voice']);
  others(clip('secret', 6));
  others((p) => ({ ...p, assets: { ...p.assets, other: { id: 'other', name: 'other', kind: 'audio', ext: 'wav', takeAt: 0 } } }));
  await quiet();
  expect(sent).toEqual(['voice']);
  // It plays here, so nothing is said to be missing.
  expect([line(), await (await db.asset('secret'))!.text()]).toEqual(['Online', 'secret']);

  await sharing.closing();
  server.files = [];
  const later = sending();
  await shared('Undone', (p) => clip('late', 2)(clip('early')(p)), ['early', 'late']);
  edit((p) => ({ ...p, tracks: p.tracks.map((t) => ({ ...t, regions: t.regions.slice(0, 1) })) }));
  await up();
  await expect.poll(() => later).toEqual(['early']);
  useStudio.getState().undo();
  expect(Object.keys(useStudio.getState().project.assets).sort()).toEqual(['early', 'late']);
  await expect.poll(() => later).toEqual(['early', 'late']);
});

it('what only others brought is never sent, not after deleting, undo, or opening the song again, and own sounds are', async () => {
  const sent = sending();
  const id = await shared('Guessed', clip('voice'), ['voice', 'guessed', 'hidden', 'own']);
  await up();
  await expect.poll(() => sent).toEqual(['voice']);
  others(clip('guessed', 2));
  edit(bare);
  useStudio.getState().undo();
  // A clip put on a track that was just deleted here comes back only with undo.
  edit((p) => ({ ...p, tracks: [] }));
  others((p) => (p.tracks.length ? clip('hidden', 3)(p) : p));
  useStudio.getState().undo();
  expect(useStudio.getState().project.tracks[0]!.regions.map((r) => r.name).sort()).toEqual(['guessed', 'hidden', 'voice']);
  await quiet();
  expect(sent).toEqual(['voice']);
  await again(id);
  server.lines.at(-1)!.onLine(true);
  edit(clip('own', 4));
  await expect.poll(() => sent).toEqual(['voice', 'own']);
  // Taken away and brought back: undo and redo send it again.
  server.files = server.files.filter((f) => f.asset !== 'own');
  useStudio.getState().undo();
  useStudio.getState().redo();
  await expect.poll(() => sent).toEqual(['voice', 'own', 'own']);
  await quiet();
  expect([isOnline('guessed'), isOnline('hidden'), line()]).toEqual([false, false, 'Online']);
  // A copy is a song of one's own.
  await duplicateSong();
  expect(room()).toBeNull();
  server.files = [];
  await up();
  await expect.poll(() => [...sent.slice(3)].sort()).toEqual(['guessed', 'hidden', 'own', 'voice']);
});

it('a version that someone saved brings none of this browser\'s sounds along', async () => {
  const sent = sending();
  await shared('Version', clip('voice'), ['voice', 'planted']);
  await up();
  await expect.poll(() => sent).toEqual(['voice']);
  server.old = clip('planted', 2)(useStudio.getState().project);
  await goBackOnline('v');
  expect(useStudio.getState().project.assets).toHaveProperty('planted');
  await quiet();
  expect(sent).toEqual(['voice']);
});

it('a recording made offline is sent after a reload, and so is what replaces a sound', async () => {
  const sent = sending();
  const id = await shared('Offline', clip('voice'), ['voice', 'cleaned', 'frozen']);
  server.connected = false;
  await putOnline();
  keepFile('take', new Blob(['take']));
  edit(clip('take', 2));
  await saveNow();
  await again(id);
  expect(sent).toEqual([]);
  server.connected = true;
  server.lines.at(-1)!.onLine(true);
  await expect.poll(() => [...sent].sort()).toEqual(['take', 'voice']);
  edit((p) => ({
    ...p, assets: { ...p.assets, cleaned: { id: 'cleaned', name: 'cleaned', kind: 'audio', ext: 'wav', cleaned: { assetId: 'voice', at: 0 } }, frozen: { id: 'frozen', name: 'frozen', kind: 'audio', ext: 'wav' } },
    tracks: p.tracks.map((t) => ({ ...t, playback: 'exact', exact: { assetId: 'frozen', before: null, of: '' }, regions: t.regions.map((r) => (r.type === 'audio' && r.assetId === 'voice' ? { ...r, assetId: 'cleaned' } : r)) })),
  }));
  await expect.poll(() => [...sent].sort()).toEqual(['cleaned', 'frozen', 'take', 'voice']);
});

it('a song from before that was kept starts with what it plays, and two tabs add to the same list', async () => {
  const sent = sending();
  const id = await shared('Before', clip('voice'), ['voice', 'spare']);
  await up();
  await expect.poll(() => sent).toEqual(['voice']);
  await sharing.flush();
  await sharing.closing();
  const [link] = (await keep.links()).filter((l) => l.id === id);
  await keep.remove(id);
  const { project } = useStudio.getState();
  const listed = { ...project, assets: { ...project.assets, spare: { id: 'spare', name: 'spare', kind: 'audio' as const, ext: 'wav' } } };
  await keep.put({ ...link!, brought: undefined }, crypto.randomUUID(), { project: listed, shown: listed, number: 0, client: 'c', n: 0, sent: null, rounded: false });
  server.files = [];
  await openSaved(id);
  server.lines.at(-1)!.onLine(true);
  await expect.poll(() => sent).toEqual(['voice', 'voice']);
  others(clip('spare', 3));
  await quiet();
  expect(sent).toEqual(['voice', 'voice']);

  await sharing.flush();
  await keep.put({ ...link!, brought: new Map([['spare', false], ['mine', true]]) });
  await keep.put({ ...link!, brought: new Map([['voice', false], ['mine', false]]) });
  expect((await keep.links()).find((l) => l.id === id)!.brought).toEqual(new Map([['voice', true], ['spare', false], ['mine', true]]));
});

it('a joined song has what others brought before it opens, and opens without it when there is no connection', async () => {
  const id = await shared('Joined', clip('voice'), ['voice']);
  await up();
  await sharing.flush();
  await sharing.closing();
  const link = (await keep.links()).find((l) => l.id === id)!;
  const before: boolean[] = [];
  const { list, download } = server;
  server.download = () => { before.push(!useOnline.getState().room); return download(); };
  const reopen = async (name: string) => {
    const p = clip(name, 2)(useStudio.getState().project);
    await keep.remove(id);
    await keep.put({ ...link, joined: 'mira0' }, crypto.randomUUID(), { project: p, shown: p, number: 0, client: 'c', n: 0, sent: null, rounded: false });
    server.files = [{ asset: name, bytes: 5, ready: true }];
    await openSaved(id);
  };
  try {
    await reopen('theirs');
    expect([before, room().song, useApp.getState().busy]).toEqual([[true], link.song, null]);
    await expect.poll(async () => (await db.asset('theirs'))?.text()).toBe('sound');
    await sharing.closing();
    server.list = async () => { throw new Error('offline'); };
    await reopen('later');
    expect([before.filter(Boolean).length, room().song, useApp.getState().busy]).toEqual([1, link.song, null]);
  } finally { Object.assign(server, { list, download }); }
});

it('too much that broke off is said once and tried again later, not given up', async () => {
  const upload = vi.fn(async () => { throw new Refused('You have begun to send 3 GB.', 429); });
  server.upload = upload;
  await shared('Much', (p) => clip('three', 2)(clip('two', 1)(clip('one')(p))), ['one', 'two', 'three']);
  await up();
  await expect.poll(() => room().problem).toBe('You have begun to send 3 GB.');
  await quiet();
  expect([upload.mock.calls.length, room().stuck]).toEqual([2, []]);
  const sent = sending();
  tryAgain();
  await expect.poll(() => [...sent].sort()).toEqual(['one', 'three', 'two']);
});
