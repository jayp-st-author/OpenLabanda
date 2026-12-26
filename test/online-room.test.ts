/** The open online song without a server: what it says about sounds that are missing, and messages from one song to the next. */
import { afterEach, expect, it, vi } from 'vitest';
import './dock-kit.ts';
import { indexedDb } from './online-kit.ts';
import { addRegion, addTrack, newAudioRegion, newProject, newTrack } from '../src/model/ops.ts';
import type { Project } from '../src/model/types.ts';
import type { OnlineSound } from '../src/online/sounds.ts';

const server = vi.hoisted(() => ({
  old: null as Project | null, files: [] as OnlineSound[], songs: 0, lines: [] as { onLine(up: boolean): void }[], posted: [] as string[],
  upload: async (_asset: string): Promise<void> => {}, post: async (_text: string): Promise<void> => {},
}));
vi.mock('../src/online/songs.ts', async (real) => ({ ...await real<object>(), version: async () => server.old, newSong: async () => ({ song: `song ${++server.songs}`, there: false }) }));
vi.mock('../src/online/chat.ts', async (real) => ({ ...await real<object>(), post: async (song: string, _me: unknown, text: string) => { server.posted.push(`${song}: ${text}`); await server.post(text); } }));
vi.mock('../src/online/sounds.ts', () => ({ sounds: async () => server.files, upload: async (_song: string, asset: string) => server.upload(asset), download: async () => new Blob(['sound']), room: vi.fn() }));
vi.mock('../src/online/live.ts', () => ({
  MESSAGES: 500,
  goLive: (_song: string, hooks: { start: { project: Project }; onLine(up: boolean): void }) => {
    server.lines.push(hooks);
    return { song: { project: hooks.start.project, waiting: 0, settled: true, kept: { ...hooks.start }, edit() {} }, people: { show() {} }, connected: true, close() {} };
  },
}));
vi.stubGlobal('indexedDB', indexedDb());

const { useStudio } = await import('../src/model/store.ts');
const { lineText, stuckText, useOnline } = await import('../src/ui/online/state.ts');
const { goBackOnline, putOnline, retry, say, tryAgain, watchRoom } = await import('../src/ui/online/room.ts');
const { keepFile } = await import('../src/ui/sounds.ts');
const { db } = await import('../src/ui/session.ts');
const { openProject, sharing, useApp } = await import('../src/ui/song.ts');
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
afterEach(async () => { await sharing.closing(); server.files = []; server.posted = []; server.upload = async () => {}; server.post = async () => {}; retry.first = 5000; });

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
