import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Project } from '../src/model/types.ts';
import { newAudioRegion, newProject, newTrack, soundSignature } from '../src/model/ops.ts';
import { ProjectDb, songLock, versionOf, type MyKit, type MySound, type TakeInfo } from '../src/storage/db.ts';
import { FakeDb, openFake } from './fake-db.ts';

let fake: FakeDb;
let db: ProjectDb;
const persist = vi.fn(async () => true);
beforeEach(() => {
  fake = new FakeDb();
  persist.mockClear();
  vi.stubGlobal('navigator', { storage: { persist } });
  vi.stubGlobal('indexedDB', openFake(fake));
  db = new ProjectDb();
});
afterAll(() => vi.unstubAllGlobals());

const song = (name: string, ...ids: string[]): Project => ({
  ...newProject(name), assets: Object.fromEntries(ids.map((id) => [id, { id, name: id, kind: 'audio' as const, ext: 'wav' }])),
});
const files = (...ids: string[]) => new Map(ids.map((id) => [id, new Blob([id])]));
const stored = () => [...fake.stores.get('assets')!.keys()].sort();

test('saves, lists, renames, loads', async () => {
  const [a, b] = [song('A', 'x'), song('B')];
  await db.save(a, files('x'));
  await new Promise((r) => setTimeout(r, 5));
  await db.save(b);
  expect(persist).toHaveBeenCalledTimes(1);
  expect((await db.list()).map((p) => p.name)).toEqual(['B', 'A']);
  await db.rename(a.id, 'Neu');
  expect(await db.load(a.id)).toEqual({ ...a, name: 'Neu' });
  expect(await (await db.asset('x'))!.text()).toBe('x');
  expect(await db.asset('nope')).toBeUndefined();
  await expect(db.load('nope')).rejects.toThrow('no longer stored');
});

test('keeps the fade-out of a song, also in a copy, and adds none to others', async () => {
  const [faded, plain] = [{ ...song('A'), fadeOut: 8 }, song('B')];
  await db.save(faded);
  await db.save(plain);
  expect((await db.load(faded.id)).fadeOut).toBe(8);
  expect((await db.load((await db.duplicate(faded.id)).id)).fadeOut).toBe(8);
  expect(JSON.stringify(await db.load(plain.id))).toBe(JSON.stringify(plain));
});

test('copies share audio, which goes with the last user', async () => {
  const a = song('A', 'x', 'y');
  await db.save(a, files('x', 'y'));
  const copy = await db.duplicate(a.id);
  expect([copy.name, copy.id === a.id]).toEqual(['A copy', false]);
  await db.save({ ...copy, assets: { x: copy.assets.x! } });
  await db.bin(a.id);
  await db.delete(a.id);
  expect(stored()).toEqual(['x']);
  await db.bin(copy.id);
  await db.delete(copy.id);
  expect([stored(), await db.list()]).toEqual([[], []]);
});

test('every copy gets a name of its own', async () => {
  const a = song('A');
  await db.save(a);
  const copies = [await db.duplicate(a.id), await db.duplicate(a.id)];
  copies.push(await db.duplicate(copies[0]!.id));
  expect(copies.map((c) => c.name)).toEqual(['A copy', 'A copy 2', 'A copy 3']);
});

test('versions keep their audio and can be restored, twice', async () => {
  const a = song('A', 'x');
  await db.save(a, files('x'));
  const v = await db.snapshot(a.id, 'First');
  const later = { ...a, name: 'Later', assets: song('', 'y').assets };
  await db.save(later, files('y'));
  await db.collect();
  expect(stored()).toEqual(['x', 'y']);
  expect(await db.restore(v.id)).toEqual(a);
  expect(await db.load(a.id)).toEqual(a);
  const versions = await db.versions(a.id);
  expect(versions.map((x) => x.label).sort()).toEqual(['Before going back to "First"', 'First']);
  expect(await db.restore(versions.find((x) => x.label !== 'First')!.id)).toEqual(later);
  expect((await db.list()).length).toBe(1);
  await db.bin(a.id);
  await db.delete(a.id);
  expect(fake.stores.get('projects')!.size + fake.stores.get('info')!.size + stored().length).toBe(0);
});

describe('with other tabs', () => {
  let others: string[];
  let waiting: string[];
  beforeEach(() => {
    others = [];
    waiting = [];
    const mine = [songLock('mine')];
    const entry = (clientId: string) => (name: string) => ({ name, clientId, mode: 'exclusive' as const });
    vi.stubGlobal('navigator', {
      storage: { persist },
      locks: {
        request: async (name: string, work: () => unknown) => {
          mine.push(name);
          try { return await work(); } finally { mine.pop(); }
        },
        query: async () => ({ held: [...mine.map(entry('me')), ...others.map(entry('other'))], pending: waiting.map(entry('third')) }),
      },
    });
  });

  test('audio stays while another tab may still undo its way back to it', async () => {
    const [a, b] = [song('A', 'x'), song('B', 'y')];
    await db.save(a, files('x'));
    await db.save(b, files('y'));
    await db.save({ ...a, assets: {} });
    others = [songLock(a.id)];
    await db.collect();
    await db.bin(b.id);
    await db.delete(b.id);
    expect([stored(), (await db.list()).length]).toEqual([['x', 'y'], 1]);
    [others, waiting] = [[], [songLock(a.id)]];
    await db.collect();
    expect(stored()).toEqual(['x', 'y']);
    waiting = [];
    await db.collect();
    expect(stored()).toEqual([]);
  });

  test('a song open in another tab can\'t be deleted', async () => {
    const a = song('A', 'x');
    await db.save(a, files('x'));
    await db.bin(a.id);
    // The tabs that have it open and the ones waiting in line for it. The name is agreed with the interface.
    for ([others, waiting] of [[[`openlab-song-${a.id}`], []], [[], [`openlab-song-${a.id}`]]] as [string[], string[]][]) {
      await expect(db.delete(a.id)).rejects.toThrow('This song is open in another tab. Close it there, then delete it.');
      expect([(await db.deleted()).songs.length, stored()]).toEqual([1, ['x']]);
    }
    [others, waiting] = [[], []];
    await db.delete(a.id);
    expect(stored()).toEqual([]);
  });
});

test('a song whose audio is partly gone is saved as it is, and the save says what is missing', async () => {
  const a = song('A', 'x', 'kick', 'unused', 'new');
  a.tracks = [{ ...newTrack('audio', 'T'), regions: ['x', 'kick', 'new'].map((id) => newAudioRegion(id, 0, 1, id)) }];
  expect((await db.save(a, files('x', 'new'))).map((x) => x.name)).toEqual(['kick']);
  expect([await db.load(a.id), stored()]).toEqual([a, ['new', 'x']]);
  // Without its clips, nobody misses the sound.
  expect(await db.save({ ...a, tracks: [] })).toEqual([]);
});

describe('recordings', () => {
  const info: TakeInfo = { projectId: 'song', trackId: 't', trackName: 'Vocals', latency: 0.01, from: 4 };
  const written = () => [...fake.stores.get('pieces')!.keys()];
  /** The next start of the studio: nothing in memory, and the locks of the old tab are gone. */
  const restart = () => new ProjectDb();
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });

  test('what was written survives a crash, in order, and can be given up', async () => {
    const copy = db.copyTake(info);
    for (let i = 0; i < 12; i++) copy.write([{ frame: i, data: [new Float32Array([i])] }]);
    copy.note({ began: 12.5 });
    await expect.poll(() => written().length).toBe(12);
    // Still being recorded, as far as this tab knows.
    expect(await db.lostTakes()).toEqual([]);
    const next = restart();
    const [take, ...more] = await next.lostTakes('song');
    expect(take).toMatchObject({ ...info, id: copy.id, began: 12.5, startedAt: expect.closeTo(Date.now(), -4) });
    expect([more, await next.lostTakes('other')]).toEqual([[], []]);
    expect((await next.takePieces<{ frame: number }[]>(take!.id)).flat().map((b) => b.frame)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    await next.dropTake(take!.id);
    expect([await next.lostTakes(), written()]).toEqual([[], []]);
  });

  test('the copy goes once the song has been saved with the recording, not before', async () => {
    const copies = [db.copyTake(info), db.copyTake(info), db.copyTake(info)];
    copies.forEach((c) => c.write([{}]));
    await db.save(song('Other'), files('x'));
    await expect.poll(() => written().length).toBe(3);
    // Cut into takes, its assets carry its id inside theirs; as a take of an earlier recording, at the end.
    const ids = [copies[0]!.id, `take-${copies[1]!.id}-1`, `take-${crypto.randomUUID()}-2-${copies[2]!.id}`];
    await db.save({ ...song('A'), id: info.projectId }, files(...ids));
    expect(await restart().lostTakes()).toHaveLength(3);
    await db.save({ ...song('A', ...ids), id: info.projectId });
    await expect.poll(written).toEqual([]);
    expect(fake.stores.get('takes')!.size).toBe(0);
  });

  test('one that was given up, or never got any sound, is not offered', async () => {
    const [a] = [db.copyTake(info), db.copyTake(info)];
    a!.write([{}]);
    a!.drop();
    a!.write([{}]);
    await expect.poll(() => fake.stores.get('takes')?.size).toBe(1);
    expect(await restart().lostTakes()).toEqual([]);
    expect([fake.stores.get('takes')!.size, written()]).toEqual([0, []]);
  });

  test('they go with their song, and sweeping leaves the others', async () => {
    const a = song('A');
    await db.save(a);
    db.copyTake({ ...info, projectId: a.id }).write([{}]);
    db.copyTake(info).write([{}]);
    await expect.poll(() => written().length).toBe(2);
    const next = restart();
    await next.collect();
    expect((await next.lostTakes()).length).toBe(2);
    await next.bin(a.id);
    await next.delete(a.id);
    expect((await next.lostTakes()).map((t) => t.projectId)).toEqual(['song']);
  });

  test('another tab that is still recording keeps its own', async () => {
    const copy = db.copyTake(info);
    copy.write([{}]);
    await expect.poll(() => written().length).toBe(1);
    const held = [{ name: `openlab-take-${copy.id}`, clientId: 'other' }];
    vi.stubGlobal('navigator', { locks: { request: async (_: string, work: () => unknown) => work(), query: async () => ({ held, pending: [] }) } });
    expect(await restart().lostTakes()).toEqual([]);
    held.pop();
    expect((await restart().lostTakes()).length).toBe(1);
  });

  test('a storage that fails never reaches the recording', async () => {
    await db.list();
    fake.full = true;
    const copy = db.copyTake(info);
    for (let i = 0; i < 3; i++) copy.write([{}]);
    await expect.poll(() => vi.mocked(console.warn).mock.calls.length).toBe(1);
    expect(written()).toEqual([]);
  });

  test('a storage from before there were any gets a place for them', async () => {
    for (const name of ['info', 'projects', 'assets']) fake.createObjectStore(name);
    fake.version = 1;
    fake.stores.get('assets')!.set('x', new Blob(['x']));
    expect(await db.lostTakes()).toEqual([]);
    expect(stored()).toEqual(['x']);
  });
});

test('a full disk is explained and leaves the last save alone', async () => {
  const a = song('A', 'x');
  await db.save(a, files('x'));
  fake.full = true;
  await expect(db.save({ ...a, name: 'Bigger' }, files('z'))).rejects.toThrow('no room left');
  fake.full = false;
  expect([(await db.load(a.id)).name, stored()]).toEqual(['A', ['x']]);
});

describe('sampler kits', () => {
  const kit = (id: string, name: string): MyKit => ({
    id, name, params: { mode: 'pads' }, sounds: [{ asset: { id: 'k', name: 'Kick', kind: 'audio', ext: 'wav' }, file: new Blob([`sound of ${name}`]) }],
    pads: [{ pitch: 36, name: 'Kick', assetId: 'k', gain: 1, pan: 0, tune: 0, offset: 0, length: 0, chokeGroup: 0, oneShot: true, reversed: true }],
  });
  const names = async () => (await db.kits()).map((k) => k.name);
  test('are kept with their sounds, by name, and renamed and deleted', async () => {
    await db.saveKit(kit('1', 'Zinc'));
    await db.saveKit(kit('2', 'Attic'));
    expect(await names()).toEqual(['Attic', 'Zinc']);
    const [attic] = await new ProjectDb().kits();
    const { sounds, ...rest } = kit('2', 'Attic');
    expect(attic).toMatchObject(rest);
    expect([attic!.sounds[0]!.asset, await attic!.sounds[0]!.file.text()]).toEqual([sounds[0]!.asset, 'sound of Attic']);
    await db.renameKit('1', 'Aardvark');
    expect(await names()).toEqual(['Aardvark', 'Attic']);
    await db.deleteKit('2');
    expect(await names()).toEqual(['Aardvark']);
    await expect(db.renameKit('2', 'Gone')).rejects.toThrow('no longer stored');
    expect(await names()).toEqual(['Aardvark']);
  });
  test('stay when songs are deleted and unused audio is tidied up', async () => {
    const a = song('A', 'x');
    await db.save(a, files('x'));
    await db.saveKit(kit('1', 'Zinc'));
    await db.bin(a.id);
    await db.delete(a.id);
    await db.collect();
    expect([stored(), await names()]).toEqual([[], ['Zinc']]);
  });
  test('one that finds no room is not saved, and costs no other kit or song', async () => {
    const a = song('A', 'x');
    await db.save(a, files('x'));
    await db.saveKit(kit('1', 'Zinc'));
    fake.full = true;
    await expect(db.saveKit(kit('2', 'Attic'))).rejects.toThrow('no room left for this kit, so it was not saved');
    await expect(db.renameKit('1', 'Other')).rejects.toThrow('no room left');
    fake.full = false;
    expect([await names(), (await db.load(a.id)).name]).toEqual([['Zinc'], 'A']);
  });
  test('a storage from before there were kits gets a place for them and keeps its songs and recordings', async () => {
    for (const name of ['info', 'projects', 'assets', 'takes', 'pieces']) fake.createObjectStore(name);
    fake.version = 2;
    fake.stores.get('assets')!.set('x', new Blob(['x']));
    fake.stores.get('takes')!.set('t', 1);
    await db.saveKit(kit('1', 'Zinc'));
    expect([await names(), stored(), fake.stores.get('takes')!.size]).toEqual([['Zinc'], ['x'], 1]);
  });
});

describe('the user\'s own sounds', () => {
  const own = (id: string, addedAt: number): MySound => ({ id, name: `Sound ${id}`, tags: ['rain'], bpm: 90, key: 'Am', duration: 2, ext: 'wav', addedAt, file: new Blob([id]) });
  const ids = async () => (await new ProjectDb().sounds()).map((x) => x.id);
  test('are there after a reload, the newest first, and stay when songs are tidied up', async () => {
    await db.saveSound(own('1', 1));
    await db.saveSound(own('2', 2));
    await db.saveSound({ ...own('1', 1), name: 'Tin roof', bpm: null });
    await db.collect();
    const [, first] = await new ProjectDb().sounds();
    expect([await ids(), first!.name, first!.bpm, await first!.file.text()]).toEqual([['2', '1'], 'Tin roof', null, '1']);
    await db.deleteSound('2');
    expect(await ids()).toEqual(['1']);
  });
  test('one that finds no room is not saved, and costs no other', async () => {
    await db.saveSound(own('1', 1));
    fake.full = true;
    await expect(db.saveSound(own('2', 2))).rejects.toThrow('no room left for “Sound 2”, so it was not saved');
    fake.full = false;
    expect(await ids()).toEqual(['1']);
  });
  test('a storage from before there were any gets a place for them and keeps the rest', async () => {
    for (const name of ['info', 'projects', 'assets', 'takes', 'pieces', 'kits', 'originals']) fake.createObjectStore(name);
    fake.version = 4;
    fake.stores.get('assets')!.set('x', new Blob(['x']));
    await db.saveSound(own('1', 1));
    expect([await ids(), stored(), fake.version]).toEqual([['1'], ['x'], 5]);
  });
});

test('a deleted song comes back with its versions, and goes for good with what only it uses', async () => {
  const [a, b] = [song('A', 'x', 'both'), song('B', 'both')];
  await db.save(a, files('x', 'both'));
  await db.snapshot(a.id, 'First');
  await db.save(b);
  await db.bin(a.id);
  expect((await db.list()).map((s) => s.name)).toEqual(['B']);
  const bin = await db.deleted();
  expect([bin.songs.map((s) => s.name), bin.size]).toEqual([['A'], 1]);
  // Closing a song tidies up, but not what can still come back.
  await db.collect();
  await db.expireDeleted(60_000);
  expect(stored()).toEqual(['both', 'x']);

  await db.unbin(a.id);
  expect([(await db.list()).length, (await db.versions(a.id)).length, (await db.deleted()).songs]).toEqual([2, 1, []]);

  await db.bin(a.id);
  await db.emptyDeleted(new Set(['x']));
  expect([(await db.deleted()).songs, await db.versions(a.id), stored()]).toEqual([[], [], ['both', 'x']]);
  await db.collect();
  expect(stored()).toEqual(['both']);
  await expect(db.unbin(a.id)).rejects.toThrow('no longer stored');
});

test('what one tab restored, another tab that still lists it can\'t delete, and it hears about it', async () => {
  const a = song('A', 'x');
  const other = new ProjectDb();
  let heard = 0;
  const stop = db.watch(() => { heard++; });
  await db.save(a, files('x'));
  await db.bin(a.id);
  expect(heard).toBe(0);
  await other.unbin(a.id);
  await expect.poll(() => heard).toBe(1);
  await expect(db.delete(a.id)).rejects.toThrow('brought back');
  expect([(await db.list()).length, stored()]).toEqual([1, ['x']]);
  stop();
});

test('a clock that is wrong once deletes nothing for good', async () => {
  const day = 86_400_000;
  const start = Date.now();
  const clock = vi.spyOn(Date, 'now');
  const opens = async (days: number) => { clock.mockReturnValue(start + days * day); await new ProjectDb().expireDeleted(30 * day); return (await db.deleted()).songs.length; };
  try {
    const a = song('A', 'x');
    await db.save(a, files('x'));
    await db.bin(a.id);
    // Years ahead, right again, and then really over.
    expect(await opens(2000)).toBe(1);
    expect(await opens(1)).toBe(1);
    expect(await opens(31)).toBe(1);
    expect(await opens(31.9)).toBe(1);
    // Restoring starts it anew.
    await db.unbin(a.id);
    clock.mockReturnValue(start);
    await db.bin(a.id);
    expect(await opens(33)).toBe(1);
    expect(await opens(34.1)).toBe(0);
    expect(stored()).toEqual([]);
  } finally { clock.mockRestore(); }
});

describe('what the Library shows', () => {
  const imported = (change: Partial<Project> = {}): Project => {
    const t = { ...newTrack('audio', 'Voice', '#112233'), regions: [newAudioRegion('x', 0, 2, 'x'), newAudioRegion('x', 6, 2, 'x')] };
    const p: Project = {
      ...song('Import', 'x', 'mix'), tracks: [t], bpm: 90, key: 'Am', cover: 'data:image/png;base64,AA==',
      origin: { app: 'bandlab', revisionId: 'r', importedAt: '2026-05-01T00:00:00Z', mixdownAssetId: 'mix', notes: [], modifiedAt: '2025-03-04T05:06:07Z', people: ['Anna', 'Ben'] },
    };
    return { ...p, exactMix: { assetId: 'mix', delay: 0, signature: soundSignature(p), masterVolume: 1, untouched: p }, ...change };
  };

  test('comes with every save, and versions have none of it', async () => {
    const p = imported();
    await db.save(p, files('x', 'mix'));
    await db.snapshot(p.id, 'One');
    const [info] = await db.list();
    expect(info!.about).toEqual({
      length: 8, bpm: 90, key: 'Am', people: ['Anna', 'Ben'], isImport: true, cover: p.cover, cameAt: Date.parse('2025-03-04T05:06:07Z'), lines: [{ color: '#112233', clips: [[0, 25], [75, 100]] }],
    });
    expect([...fake.stores.get('info')!.values()].filter((i) => (i as { about?: object }).about)).toHaveLength(1);
    // Something audible changed, so BandLab's date no longer counts.
    await new Promise((r) => setTimeout(r, 5));
    await db.save({ ...p, bpm: 91 });
    const [later] = await db.list();
    expect(later!.about!.cameAt).toBeUndefined();
    expect([later!.createdAt, later!.savedAt > info!.savedAt]).toEqual([info!.createdAt, true]);
  });

  test('a picture is no change of the song', async () => {
    const p = imported();
    await db.save(p, files('x', 'mix'));
    const [before] = await db.list();
    await db.setCover(p.id, undefined);
    const [after] = await db.list();
    expect([after!.savedAt, after!.about!.cameAt, after!.about!.cover, 'cover' in await db.load(p.id)]).toEqual([before!.savedAt, before!.about!.cameAt, undefined, false]);
    await db.setCover(p.id, 'data:image/png;base64,BB==');
    expect([(await db.list())[0]!.about!.cover, (await db.load(p.id)).cover]).toEqual(['data:image/png;base64,BB==', 'data:image/png;base64,BB==']);
  });

  test('a song made without a finished mix keeps BandLab\'s date until somebody changes it, not just its picture', async () => {
    const { exactMix: _, ...p } = imported();
    await db.changeOriginal('r', () => ({ revisionId: 'r', title: 'x', revision: new Blob(['{}']), manifest: {}, files: {}, received: 'x', done: 'project', due: true, project: null, madeAt: null }));
    await db.saveMade(p, (await db.original('r'))!);
    const date = async () => (await db.list())[0]!.about!.cameAt;
    const theirs = Date.parse('2025-03-04T05:06:07Z');
    expect(await date()).toBe(theirs);
    await db.setCover(p.id, undefined);
    expect(await date()).toBe(theirs);
    await db.save({ ...p, bpm: 91 });
    expect(await date()).toBeUndefined();
    await db.setCover(p.id, p.cover);
    expect(await date()).toBeUndefined();
  });

  test('a picture given here stays when the song is made anew from what BandLab had', async () => {
    const p = imported();
    const made = async () => db.saveMade(p, (await db.original('r'))!);
    await db.changeOriginal('r', () => ({ revisionId: 'r', title: 'x', revision: new Blob(['{}']), manifest: {}, files: {}, received: 'x', done: 'project', due: true, project: null, madeAt: null }));
    await made();
    await db.setCover(p.id, 'data:image/png;base64,BB==');
    await made();
    expect((await db.load(p.id)).cover).toBe('data:image/png;base64,BB==');
  });

  test('is filled in for old songs, one at a time, and they keep their date', async () => {
    const [a, b, broken] = [imported(), song('B'), song('C')];
    for (const p of [a, b, broken]) await db.save(p);
    await db.snapshot(b.id, 'First');
    const infos = fake.stores.get('info')! as Map<string, Record<string, unknown>>;
    for (const [id, { about: _, createdAt: __, ...old }] of infos) infos.set(id, { ...old, savedAt: old.of ? 500 : Date.parse('2026-06-01') });
    fake.stores.get('projects')!.set(broken.id, { name: 'C' });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let told = 0;
    await db.fillAbout(() => { told++; });
    const list = new Map((await db.list()).map((i) => [i.name, i]));
    expect([told, list.size, new Set([...list.values()].map((i) => i.savedAt))]).toEqual([3, 3, new Set([Date.parse('2026-06-01')])]);
    expect(list.get('Import')).toMatchObject({ createdAt: Date.parse('2026-05-01'), about: { length: 8, isImport: true } });
    expect(list.get('B')).toMatchObject({ createdAt: 500, about: { length: 0, lines: [] } });
    expect(list.get('C')!.about).toBeUndefined();
    vi.mocked(console.error).mockRestore();
  });
});

test('drops a new song only if it was saved once and has no versions', async () => {
  const [fresh, again, versioned, full] = [song('A'), song('B'), song('C'), song('D', 'x')];
  for (const p of [fresh, again, versioned]) await db.save(p);
  await db.save(full, files('x'));
  await new Promise((r) => setTimeout(r, 5));
  await db.save(again);
  await db.snapshot(versioned.id, 'One');
  for (const p of [fresh, again, versioned, full]) await db.dropNew(p.id);
  expect((await db.list()).map((s) => s.name).sort()).toEqual(['B', 'C', 'D']);
  await db.dropNew('unknown');
});

test('every saved state has a time of its own, however fast they come', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
  const states = [1, 2, 3].map((n): Project => ({ ...newProject(), id: 'quick', name: `State ${n}` }));
  for (const p of states) await db.save(p);
  expect(new Set(states.map(versionOf)).size).toBe(3);
  clock.mockRestore();
});
