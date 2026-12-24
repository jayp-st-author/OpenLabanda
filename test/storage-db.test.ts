import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Project } from '../src/model/types.ts';
import { newProject } from '../src/model/ops.ts';
import { ProjectDb, songLock } from '../src/storage/db.ts';

/** The little of IndexedDB that ProjectDb uses: stores with keys, and transactions that undo themselves. */
class FakeDb {
  stores = new Map<string, Map<IDBValidKey, unknown>>();
  full = false;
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
    open: () => {
      const r = { result: fake, onupgradeneeded: null as (() => void) | null, onsuccess: null as (() => void) | null };
      setTimeout(() => { r.onupgradeneeded?.(); r.onsuccess?.(); });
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
  await db.delete(a.id);
  expect(stored()).toEqual(['x']);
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
    // The tabs that have it open and the ones waiting in line for it. The name is agreed with the interface.
    for ([others, waiting] of [[[`openlab-song-${a.id}`], []], [[], [`openlab-song-${a.id}`]]] as [string[], string[]][]) {
      await expect(db.delete(a.id)).rejects.toThrow('This song is open in another tab. Close it there, then delete it.');
      expect([(await db.list()).length, stored()]).toEqual([1, ['x']]);
    }
    [others, waiting] = [[], []];
    await db.delete(a.id);
    expect(stored()).toEqual([]);
  });
});

test('a song whose audio is gone is not saved over the last good one', async () => {
  const a = song('A', 'x');
  await db.save(a, files('x'));
  const lost = { ...a, name: 'Later', assets: song('', 'x', 'kick', 'snare', 'new').assets };
  await expect(db.save(lost, files('new'))).rejects.toThrow('"kick", "snare"');
  expect([(await db.load(a.id)).name, stored()]).toEqual(['A', ['x']]);
});

test('a full disk is explained and leaves the last save alone', async () => {
  const a = song('A', 'x');
  await db.save(a, files('x'));
  fake.full = true;
  await expect(db.save({ ...a, name: 'Bigger' }, files('z'))).rejects.toThrow('no room left');
  fake.full = false;
  expect([(await db.load(a.id)).name, stored()]).toEqual(['A', ['x']]);
});
