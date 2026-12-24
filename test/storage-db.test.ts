import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Project } from '../src/model/types.ts';
import { newAudioRegion, newProject, newTrack } from '../src/model/ops.ts';
import { ProjectDb, songLock, type TakeInfo } from '../src/storage/db.ts';

/** The little of IndexedDB that ProjectDb uses: stores with keys, and transactions that undo themselves. */
class FakeDb {
  stores = new Map<string, Map<IDBValidKey, unknown>>();
  full = false;
  version = 0;
  createObjectStore(name: string) { this.stores.set(name, new Map()); }
  close() {}
  transaction(names: string[]) {
    const before = names.map((n) => [n, new Map(this.stores.get(n))] as const);
    let open = 0;
    let over = false;
    const tx = {
      error: null as DOMException | null,
      oncomplete: null as (() => void) | null,
      onabort: null as (() => void) | null,
      abort: () => {
        if (over) throw new DOMException('over', 'InvalidStateError');
        over = true;
        for (const [n, data] of before) this.stores.set(n, data);
        setTimeout(() => tx.onabort?.());
      },
      objectStore: (name: string) => {
        const request = (work: (data: Map<IDBValidKey, unknown>) => unknown) => {
          if (over) throw new DOMException('over', 'TransactionInactiveError');
          const r = { result: undefined as unknown, onsuccess: null as (() => void) | null };
          open++;
          setTimeout(() => {
            if (over) return;
            r.result = work(this.stores.get(name)!);
            r.onsuccess?.();
            settle();
          });
          return r;
        };
        return {
          get: (k: IDBValidKey) => request((d) => structuredClone(d.get(k))),
          getAll: () => request((d) => [...d.values()].map((v) => structuredClone(v))),
          getAllKeys: () => request((d) => [...d.keys()]),
          put: (v: unknown, k: IDBValidKey) => request((d) => {
            if (!this.full) return void d.set(k, v instanceof Blob ? v : structuredClone(v));
            tx.error = new DOMException('full', 'QuotaExceededError');
            tx.abort();
          }),
          delete: (k: IDBValidKey) => request((d) => void d.delete(k)),
        };
      },
    };
    const settle = () => setTimeout(() => {
      if (--open || over) return;
      over = true;
      tx.oncomplete?.();
    });
    return tx;
  }
}

let fake: FakeDb;
let db: ProjectDb;
const persist = vi.fn(async () => true);
beforeEach(() => {
  fake = new FakeDb();
  persist.mockClear();
  vi.stubGlobal('navigator', { storage: { persist } });
  vi.stubGlobal('indexedDB', {
    open: (_: string, version: number) => {
      const r = { result: fake, onupgradeneeded: null as ((e: { oldVersion: number }) => void) | null, onsuccess: null as (() => void) | null };
      setTimeout(() => {
        if (fake.version < version) r.onupgradeneeded?.({ oldVersion: fake.version });
        fake.version = version;
        r.onsuccess?.();
      });
      return r;
    },
  });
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
