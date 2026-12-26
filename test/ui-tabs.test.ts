/** The same song in two tabs of one browser: each has its own copy of the app's code, and they share the storage, the locks and the messages. */
import { AsyncLocalStorage } from 'node:async_hooks';
import { afterEach, expect, it, vi } from 'vitest';
import './dock-kit.ts';
import { indexedDb } from './online-kit.ts';
import { writeMidi } from '../src/midi/file.ts';
import { newProject } from '../src/model/ops.ts';
import type { Project } from '../src/model/types.ts';

const online = vi.hoisted(() => ({ lines: [] as { onGone(): void }[], made: async () => ({ song: 'online', there: false }) }));
vi.mock('../src/online/songs.ts', async (real) => ({ ...await real<object>(), newSong: () => online.made() }));
vi.mock('../src/online/live.ts', () => ({
  MESSAGES: 500,
  goLive: (_song: string, hooks: { start: { project: Project; shown: Project }; onGone(): void }) => {
    online.lines.push(hooks);
    return { song: { project: hooks.start.shown, waiting: 0, settled: false, kept: { ...hooks.start }, edit() {} }, people: { show() {} }, connected: false, close() {} };
  },
}));

const load = async () => ({
  song: await import('../src/ui/song.ts'), session: await import('../src/ui/session.ts'), store: await import('../src/model/store.ts'), toast: await import('../src/ui/toast.ts'),
  room: await import('../src/ui/online/room.ts'), keep: await import('../src/ui/online/keep.ts'), online: await import('../src/ui/online/state.ts'), files: await import('../src/ui/files.ts'),
});
type App = Awaited<ReturnType<typeof load>>;

const later = globalThis.setTimeout;
const { locks } = navigator;
const tabs = new AsyncLocalStorage<Tab>();
let all: Tab[] = [];
class Tab {
  app!: App;
  /** What waits for the tab to wake up. Null: it is awake. */
  private asleep: (() => void)[] | null = null;
  private readonly end = new AbortController();
  readonly noted = new Map<string, string>();
  readonly ears = new Set<{ name: string; hear(e: { data: unknown }): void }>();
  run<T>(work: (app: App) => T): T { return tabs.run(this, () => work(this.app)); }
  /** Now, or when it wakes up. */
  do(work: () => void): void { if (this.asleep) this.asleep.push(() => this.run(work)); else this.run(work); }
  sleep(): void { this.asleep = []; }
  /** Timers that are overdue run first, and only then it hears what happened to its locks: the worst order there is. */
  wake(): void { const due = this.asleep ?? []; this.asleep = null; for (const work of due) work(); }
  /** Gone, and its locks a moment later. */
  close(): void { this.asleep = []; this.ears.clear(); all = all.filter((t) => t !== this); later(() => this.end.abort(), 30); }
  readonly locks = {
    query: () => locks.query(),
    request: (name: string, ...rest: unknown[]) => {
      const work = rest.pop() as (lock: unknown) => unknown;
      const over = new Promise<void>((done) => { this.end.signal.addEventListener('abort', () => done()); });
      const job = locks.request(name, (rest[0] ?? {}) as LockOptions, (lock) => this.run(() => Promise.race([work(lock), over])));
      return new Promise((resolve, reject) => { job.then((v) => this.do(() => resolve(v)), (e: unknown) => this.do(() => reject(e))); });
    },
  };
  static async open(): Promise<Tab> {
    const tab = new Tab();
    all.push(tab);
    vi.resetModules();
    await tabs.run(tab, async () => {
      tab.app = await load();
      tab.app.room.watchRoom();
      Object.assign(tab.app.session.player, { setProject: async () => {} });
    });
    return tab;
  }
  get project(): Project { return this.app.store.useStudio.getState().project; }
  /** The song it has open, or what the Library says. */
  get shows(): string { const { screen, notice } = this.app.song.useApp.getState(); return screen === 'studio' ? this.project.id : `Library: ${notice}`; }
  get messages(): string[] { return this.app.toast.useToasts.getState().toasts.map((t) => t.text); }
  note(notes: string): void { this.run((x) => x.store.useStudio.getState().edit('Edit', (p) => ({ ...p, notes }))); }
  opens(id: string): Promise<void> { return this.run((x) => x.song.openSaved(id)); }
}
vi.stubGlobal('navigator', { onLine: true, get locks() { return tabs.getStore()?.locks ?? locks; } });
vi.stubGlobal('sessionStorage', {
  getItem: (k: string) => tabs.getStore()!.noted.get(k) ?? null, setItem: (k: string, v: string) => { tabs.getStore()!.noted.set(k, v); }, removeItem: (k: string) => { tabs.getStore()!.noted.delete(k); },
});
vi.stubGlobal('setTimeout', Object.assign((work: () => void, ms?: number) => { const tab = tabs.getStore(); return later(() => { if (tab) tab.do(work); else work(); }, ms); }, later));
vi.stubGlobal('BroadcastChannel', class {
  private readonly tab = tabs.getStore();
  constructor(private readonly name: string) {}
  addEventListener(_: string, hear: (e: { data: unknown }) => void) { this.tab?.ears.add({ name: this.name, hear }); }
  removeEventListener(_: string, hear: (e: { data: unknown }) => void) { for (const e of this.tab?.ears ?? []) if (e.hear === hear) this.tab!.ears.delete(e); }
  postMessage(data: unknown) {
    for (const t of all) if (t !== this.tab) for (const { name, hear } of t.ears) if (name === this.name) later(() => t.do(() => hear({ data: structuredClone(data) })));
  }
});
afterEach(() => { for (const t of all) t.close(); });

/** A stored song, open in a first tab, and a second tab in the Library. */
async function two(name = 'Tune'): Promise<{ id: string; a: Tab; b: Tab }> {
  vi.stubGlobal('indexedDB', indexedDb());
  const [a, b] = [await Tab.open(), await Tab.open()];
  const song = newProject(name);
  await a.run((x) => x.session.db.save(song));
  await a.opens(song.id);
  return { id: song.id, a, b };
}
const stored = (t: Tab, id: string) => t.run((x) => x.session.db.load(id));
const names = async (t: Tab) => (await t.run((x) => x.session.db.list())).map((s) => s.name).sort();
const timed = async (work: Promise<unknown>) => { const from = performance.now(); await work; return performance.now() - from; };

it('moves to the tab that opens it, with a change that wasn\'t saved yet', async () => {
  const { id, a, b } = await two();
  a.note('just now');
  await b.opens(id);
  expect([b.shows, b.project.notes, b.messages]).toEqual([id, 'just now', []]);
  await expect.poll(() => a.shows).toBe('Library: “Tune” is open in another tab now.');
  // And back again.
  b.note('more');
  await a.opens(id);
  expect([a.shows, a.project.notes]).toEqual([id, 'more']);
  await expect.poll(() => b.shows).toContain('Library: “Tune”');
  expect(await names(a)).toEqual(['Tune']);
});

it('waits as long as the other tab is still saving', async () => {
  const { id, a, b } = await two();
  const { db } = a.app.session;
  const save = db.save.bind(db);
  db.save = async (...x) => { await new Promise((r) => { later(r, 4500); }); return a.run(() => save(...x)); };
  a.note('big');
  expect(await timed(b.opens(id))).toBeGreaterThan(4000);
  expect([b.project.notes, a.shows]).toEqual(['big', 'Library: “Tune” is open in another tab now.']);
  expect([await names(b), b.app.song.useApp.getState().busy]).toEqual([['Tune'], null]);
});

it('stays where it is recorded, or can\'t be saved', async () => {
  const { id, a, b } = await two();
  a.app.session.useTransportState.setState({ recording: true });
  await expect(b.opens(id)).rejects.toThrow('This song is being recorded in another tab. Stop there first.');
  expect([a.shows, b.shows]).toEqual([id, 'Library: ']);
  a.app.session.useTransportState.setState({ recording: false });
  const { db } = a.app.session;
  const { save } = db;
  db.save = async () => { throw new Error('No room.'); };
  a.note('unsaved');
  await expect(b.opens(id)).rejects.toThrow('couldn\'t be saved in the other tab');
  expect([a.shows, a.project.notes, b.shows]).toEqual([id, 'unsaved', 'Library: ']);
  db.save = save;
  await b.opens(id);
  expect(b.project.notes).toBe('unsaved');
});

it('opens as it was saved when the other tab sleeps, which keeps its unsaved work as a copy once it wakes up', async () => {
  const { id, a, b } = await two();
  a.note('unsaved');
  a.sleep();
  const wait = await timed(b.opens(id));
  expect(wait).toBeGreaterThan(2500);
  expect(wait).toBeLessThan(6000);
  expect([b.shows, b.project.notes]).toEqual([id, newProject().notes]);
  b.note('from the second');
  await b.run((x) => x.song.saveNow());
  // Its overdue autosave comes before the news that the song is gone.
  a.wake();
  await expect.poll(() => a.shows).toBe('Library: “Tune” is open in another tab now. What wasn\'t saved in this one is in your Library as “Tune (other tab)”.');
  expect([(await stored(b, id)).notes, b.shows]).toEqual(['from the second', id]);
  const list = await a.run((x) => x.session.db.list());
  expect(list.map((s) => s.name).sort()).toEqual(['Tune', 'Tune (other tab)']);
  expect((await stored(a, list.find((s) => s.id !== id)!.id)).notes).toBe('unsaved');
  // It can be opened there again like any other.
  await a.opens(id);
  expect(a.project.notes).toBe('from the second');
});

it('leaves no copy when the tab that slept had saved everything, and keeps the work open when there is no room for one', async () => {
  const { id, a, b } = await two();
  a.sleep();
  await b.opens(id);
  a.wake();
  await expect.poll(() => a.shows).toBe('Library: “Tune” is open in another tab now.');
  expect(await names(b)).toEqual(['Tune']);

  b.note('unsaved');
  b.app.session.db.save = async () => { throw new Error('No room.'); };
  b.sleep();
  await a.opens(id);
  b.wake();
  await expect.poll(() => b.messages).toContain('No room.');
  expect([b.project.name, b.project.notes, b.project.id === id, b.app.store.useStudio.getState().dirty]).toEqual(['Tune (other tab)', 'unsaved', false, true]);
  expect((await stored(a, id)).notes).not.toBe('unsaved');
});

it('goes on recording in a copy when the song was taken meanwhile', async () => {
  const { id, a, b } = await two();
  a.app.session.useTransportState.setState({ recording: true });
  a.sleep();
  await b.opens(id);
  a.wake();
  await expect.poll(() => a.messages.join()).toContain('Your recording goes on in a copy');
  expect([a.project.name, a.app.song.useApp.getState().screen]).toEqual(['Tune (other tab)', 'studio']);
});

/** The same, online and open in both. */
async function twoOnline(): Promise<{ id: string; a: Tab; b: Tab; took: number }> {
  const { id, a, b } = await two();
  await a.run((x) => x.song.closeSong());
  const project = await stored(a, id);
  const slot = crypto.randomUUID();
  await a.run((x) => x.keep.keep.put({ id, song: 'online', person: 'anna0', name: 'Tune', role: 'owner', messages: [], seen: 0 }, slot, { project, shown: project, number: 1, client: crypto.randomUUID(), n: 0, sent: null, rounded: false }));
  await a.opens(id);
  return { id, a, b, took: await timed(b.opens(id)) };
}
const gone = (t: Tab, line: number) => t.run(() => online.lines.at(line)!.onGone());
const saves = (t: Tab, now = false) => t.run((x) => x.song.saveNow(now));

it('an online song is open in both, without a message, until it isn\'t online any more', async () => {
  const { id, a, b, took } = await twoOnline();
  expect(took).toBeLessThan(900);
  await new Promise((r) => { later(r, 200); });
  expect([a.shows, b.shows, a.messages, b.messages]).toEqual([id, id, [], []]);
  expect([a, b].map((t) => t.app.online.useOnline.getState().room?.song)).toEqual(['online', 'online']);
  // From now on two tabs would write over each other, so the first one goes on alone.
  b.note('only here');
  gone(a, -2);
  gone(b, -1);
  await expect.poll(() => b.shows).toContain('“Tune (other tab)”');
  expect(a.shows).toBe(id);
});

it('opens at once after a reload and in the same tab, and a new song nobody touched survives the move', async () => {
  const { id, a, b } = await two();
  a.close();
  expect(await timed(b.opens(id))).toBeLessThan(900);
  expect([b.shows, b.messages, b.app.song.useApp.getState().busy]).toEqual([id, [], null]);

  await b.run((x) => x.song.newSong());
  const fresh = b.project.id;
  const c = await Tab.open();
  await c.opens(fresh);
  await expect.poll(() => b.shows).toContain('Library');
  expect([c.shows, (await stored(c, fresh)).id]).toEqual([fresh, fresh]);
});

it('doesn\'t open over a song that was opened while it waited', async () => {
  const { id, a, b } = await two();
  const other = newProject('Other');
  await b.run((x) => x.session.db.save(other));
  a.sleep();
  const first = b.opens(id);
  await b.opens(other.id);
  await first;
  expect(b.shows).toBe(other.id);
});

it('doesn\'t save over a newer state when the page is left before the tab hears that it lost the song', async () => {
  const { id, a, b } = await two();
  a.note('unsaved');
  a.sleep();
  await b.opens(id);
  b.note('from the second');
  await saves(b);
  // As `beforeunload` and `visibilitychange` do.
  void saves(a, true);
  a.wake();
  await expect.poll(() => a.shows).toContain('is in your Library as “Tune (other tab)”');
  expect([(await stored(b, id)).notes, await names(b)]).toEqual(['from the second', ['Tune', 'Tune (other tab)']]);
  b.note('goes on');
  await saves(b);
  expect([b.shows, (await stored(b, id)).notes]).toEqual([id, 'goes on']);
});

it('only the tab with the lock saves a song that isn\'t online any more, whatever still waits in the other', async () => {
  const { id, a, b } = await twoOnline();
  a.note('first');
  await saves(a);
  b.note('second');
  gone(b, -1);
  await saves(b);
  await expect.poll(() => b.shows).toContain('is in your Library as “Tune (other tab)”');
  expect((await stored(a, id)).notes).toBe('first');
  gone(a, -2);
  a.note('goes on');
  await saves(a);
  expect([a.shows, (await stored(a, id)).notes, await names(a)]).toEqual([id, 'goes on', ['Tune', 'Tune (other tab)']]);
});

it('goes on in the tab with the lock when the other one was the last to save the same state of an online song', async () => {
  const { id, a, b } = await twoOnline();
  for (const t of [a, b]) { t.note('both'); await saves(t); }
  gone(a, -2);
  a.note('goes on');
  gone(b, -1);
  await saves(a);
  await expect.poll(() => b.shows).toContain('Library');
  expect([a.shows, (await stored(a, id)).notes]).toEqual([id, 'goes on']);
});

it('isn\'t handed over while it is still being put online', async () => {
  const { id, a, b } = await two();
  let answer = () => {};
  online.made = () => new Promise((resolve) => { answer = () => resolve({ song: 'online', there: false }); });
  a.run((x) => { x.online.useOnline.setState({ me: { id: 'anna0', name: 'Anna' } as never }); });
  const going = a.run((x) => x.room.putOnline());
  const opening = b.opens(id);
  await new Promise((r) => { later(r, 1500); });
  expect([a.shows, b.shows]).toEqual([id, 'Library: ']);
  answer();
  await Promise.all([going, opening]);
  expect([a, b].map((t) => [t.shows, t.app.online.useOnline.getState().room?.song])).toEqual([[id, 'online'], [id, 'online']]);
});

/** A MIDI file with one note, that takes as long to read as the test wants. */
function slowMidi(): { file: File; read(): void } {
  const bytes = writeMidi({ bpm: 120, timeSignature: [4, 4], tracks: [{ name: 'Notes', drums: false, notes: [{ pitch: 60, start: 0, duration: 1, velocity: 0.8 }] }] });
  let read = () => {};
  const file = new File([bytes], 'Notes.mid');
  file.arrayBuffer = () => new Promise((resolve) => { read = () => resolve(bytes.buffer); });
  return { file, read: () => read() };
}

it('isn\'t handed over while a file is being read into it', async () => {
  const { id, a, b } = await two();
  const { file, read } = slowMidi();
  const taking = a.run((x) => x.files.takeFiles([file], () => {}, () => {}));
  const opening = b.opens(id);
  await new Promise((r) => { later(r, 1500); });
  expect([a.shows, b.shows]).toEqual([id, 'Library: ']);
  read();
  await Promise.all([taking, opening]);
  expect([b.shows, b.project.tracks.length]).toEqual([id, 1]);
  await expect.poll(() => a.shows).toContain('Library: “Tune”');
});

it('says so when the song was taken by force while a file was read', async () => {
  const { id, a, b } = await two();
  const { file, read } = slowMidi();
  const taking = a.run((x) => x.files.takeFiles([file], () => {}, () => {}));
  a.sleep();
  await b.opens(id);
  a.wake();
  await expect.poll(() => a.shows).toContain('Library: “Tune”');
  read();
  await taking;
  expect([a.messages.join(), a.project.tracks.length]).toEqual([expect.stringContaining('Add the files again there.'), 0]);
});

it('saves a song stored without a time, and one that got another name in the Library', async () => {
  const { id, a, b } = await two();
  await a.run((x) => x.song.closeSong());
  await new Promise<void>((done) => {
    const request = indexedDB.open('openlab-studio', 5);
    request.onsuccess = () => {
      const info = request.result.transaction(['info'], 'readwrite').objectStore('info');
      const old = info.get(id);
      old.onsuccess = () => { const { savedAt: _, ...rest } = old.result as { savedAt: number }; info.put(rest, id).onsuccess = () => done(); };
    };
  });
  await a.opens(id);
  a.note('one');
  await saves(a);
  expect((await stored(a, id)).notes).toBe('one');
  await b.run((x) => x.session.db.rename(id, 'New name'));
  a.note('two');
  await saves(a);
  expect([a.shows, (await stored(a, id)).notes, (await names(a)).length, a.messages]).toEqual([id, 'two', 1, []]);
});
