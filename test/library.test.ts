/** A whole library of made-up songs on its way from BandLab's tab: the exporter's queue and the studio's receiver, together. */
import { createHash } from 'node:crypto';
import { afterAll, beforeEach, expect, test, vi } from 'vitest';
import { awake, exportLibrary, exportSong, libraryPace, listSongs, tabSink } from '../exporter/core.js';
import { effectForBandlab, resolveParams } from '../src/effects/registry.ts';
import { AudioStore } from '../src/engine/audio-store.ts';
import { type BandlabExport, importBandlab } from '../src/import/bandlab/import.ts';
import { finishImport } from '../src/import/finish.ts';
import { type LibraryState, makeSong, receiveLibrary } from '../src/import/library.ts';
import { matchImported } from '../src/instruments/registry.ts';
import type { Project } from '../src/model/types.ts';
import { awaitHello, receiveBandlab } from '../src/import/receive.ts';
import { ProjectDb } from '../src/storage/db.ts';
import { FakeDb } from './fixtures/fake-db.ts';
import { madeUpAnswer, madeUpSongs } from './fixtures/made-up-bandlab.ts';
import { deps as standIns } from './fixtures/stand-ins.ts';
import { OPENLAB, twoTabs } from './fixtures/two-tabs.ts';

const deps = { ...standIns, effectForBandlab, resolveParams, matchImported };
const BANDLAB = 'https://www.bandlab.com';
const HEADERS = { Authorization: 'Bearer x', 'Accept-Language': 'en', 'X-Client-Id': 'web', 'X-Client-Version': '1' };

const SONGS = [1, 2, 3].map((n) => ({ revisionId: `made-up-${n}`, title: `Tune ${n}` }));

/** With status 0 nothing answers. */
type Reply = { status: number; headers?: Record<string, string> } | undefined;
/** A pretend BandLab that never gets on the network. Time is counted, not waited for. */
function bandlab(answer: (path: string, method: string) => Reply = () => undefined) {
  const calls: { method: string; path: string; at: number }[] = [];
  let time = 0;
  let signIns = 0;
  let isGone = false;
  const site = {
    calls, answer, time: () => time,
    api: () => calls.filter((c) => c.path.startsWith('/api/')),
    files: () => calls.filter((c) => !c.path.startsWith('/api/')).map((c) => c.path),
    signIns: () => signIns,
    /** Its page is closed: nothing in it goes on. */
    close: () => { isGone = true; },
    settings: {
      base: `${BANDLAB}/api`, now: () => time,
      getHeaders: async () => { signIns++; return HEADERS; },
      sleep: async (ms: number, signal: AbortSignal) => { signal.throwIfAborted(); time += ms; },
      fetch: (async (url: string, { method = 'GET' }: RequestInit = {}) => {
        const path = new URL(url).pathname;
        const polls = calls.filter((c) => c.path === path && c.method === 'GET').length;
        calls.push({ method, path, at: time });
        if (isGone) return new Promise(() => {});
        const odd = site.answer(path, method);
        if (odd?.status === 0) throw new TypeError('no connection');
        if (odd) return new Response(null, odd);
        return madeUpAnswer(path, method, polls);
      }) as typeof fetch,
    },
  };
  return site;
}

let fake: FakeDb;
/** The studio as a newly opened tab has it. */
const newTab = () => new ProjectDb();
beforeEach(() => {
  fake = new FakeDb();
  vi.stubGlobal('indexedDB', fake.factory());
  // Locks would outlive a tab that a test closes.
  vi.stubGlobal('navigator', undefined);
  // Another test's deleted songs.
  vi.stubGlobal('localStorage', undefined);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterAll(() => vi.unstubAllGlobals());

/** Both tabs at work. */
function transfer(site: ReturnType<typeof bandlab>, { songs = SONGS, db = newTab(), estimate = undefined as StorageEstimate | undefined, auto = undefined as boolean | undefined } = {}) {
  const t = twoTabs();
  const job = new AbortController();
  const stop = new AbortController();
  const states: LibraryState[] = [];
  const have: { songs: object; free: number | null }[] = [];
  const steps: { fraction: number; song: string; text: string }[] = [];
  const sink = tabSink(t.bandlab.self, t.openlabHandle, `${OPENLAB}/studio/`, job, undefined, () => 0);
  if (estimate) Object.assign(t.openlab.self, { navigator: { storage: { estimate: async () => estimate } } });
  const received = receiveLibrary(t.openlab.self as unknown as Window, db, deps, (s) => states.push(s), stop.signal);
  const sent = exportLibrary({ songs, sink, auto, signal: job.signal, onHave: (h) => have.push(h), onProgress: (p) => steps.push(p), ...site.settings });
  sent.catch(() => {});
  return {
    t, job, stop, states, have, steps, received, sent, last: () => states.at(-1)!,
    types: () => t.log.map(({ data }) => data.type as string),
    /** The studio's tab is gone, with everything that was going on in it. */
    closeStudio() {
      Object.assign(db, { transact: () => new Promise(() => {}) });
      t.openlab.self.closed = true;
      t.bandlab.tick();
    },
    closeBandlab() {
      site.close();
      t.bandlab.self.closed = true;
      t.openlab.tick();
    },
  };
}

const hash = async (blob: Blob | undefined) => blob && createHash('sha1').update(new Uint8Array(await blob.arrayBuffer())).digest('hex');
/** A song without what differs from one import to the next: its ids are numbered, or for a sound replaced by its bytes. */
async function shape({ exactMix, ...song }: Project, sounds: (id: string) => Promise<Blob | undefined>) {
  const names = new Map<string, string>();
  for (const id of Object.keys(song.assets)) names.set(id, `sound ${await hash(await sounds(id))}`);
  const { untouched: _, signature: __, ...mix } = exactMix!;
  const text = JSON.stringify({ ...song, mix, origin: { ...song.origin, importedAt: '' } });
  return JSON.parse(text.replace(/bandlab-made-up-\d[\w-]+|[\da-f]{8}-[\da-f]{4}-[\da-f-]{22}/g, (id) => {
    if (!names.has(id)) names.set(id, `id ${names.size}`);
    return names.get(id)!;
  })) as Project;
}
/** What the export of one song gives today. */
const alone = new Map<string, ReturnType<typeof importAlone>>();
const single = (id: string) => alone.get(id) ?? alone.set(id, importAlone(id)).get(id)!;
async function importAlone(id: string) {
  const files = new Map<string, Blob>();
  let song: BandlabExport;
  await exportSong({ revisionId: id, ...bandlab().settings, sink: {
    begin: (_, rev) => { song = { manifest: {}, revision: rev, files }; },
    file: (path, bytes) => { files.set(path, new Blob([bytes as Uint8Array<ArrayBuffer>])); },
    end: (manifest) => { song.manifest = manifest; },
  } });
  const result = await importBandlab(song!, deps);
  return shape(await finishImport(result), async (asset) => result.assets.get(asset));
}
const made = async (db: ProjectDb) => {
  const originals = new Map((await db.originals()).map((o) => [o.revisionId, o]));
  return Promise.all(SONGS.filter((s) => originals.has(s.revisionId)).map(async ({ revisionId }) => {
    const { project } = originals.get(revisionId)!;
    return project && shape(await db.load(project), (id) => db.asset(id));
  }));
};
const expectAll = async (db: ProjectDb) => {
  expect((await db.originals()).map((o) => o.done)).toEqual(['all', 'all', 'all']);
  expect((await db.list()).length).toBe(3);
  expect(await made(db)).toEqual(await Promise.all(SONGS.map((s) => single(s.revisionId))));
};

test('a library song with plain WAVs and no mix need not fit in memory decoded', async () => {
  const db = newTab();
  const revisionId = 'made-up-1';
  const revision = await madeUpAnswer('/revisions/made-up-1', 'GET', 0).blob();
  const blob = await madeUpAnswer('/made-up-1/take.wav', 'GET', 0).blob();
  await db.changeOriginal(revisionId, () => ({
    revisionId, revision, title: 'Tune', files: { 'samples/take.wav': 'take' },
    manifest: { format: 'openlab-bandlab-export', version: 2, files: { samples: { 'take-1': 'samples/take.wav' } } },
    received: '', done: 'project', due: true, project: null, madeAt: null,
  }), { id: 'take', blob });
  const load = vi.spyOn(AudioStore.prototype, 'loadProject');
  try {
    await makeSong(revisionId, db, deps);
    expect(load).not.toHaveBeenCalled();
    const song = await db.load((await db.original(revisionId))!.project!);
    expect(song.tracks[0]!.regions[0]).toMatchObject({ assetId: 'take' });
  } finally { load.mockRestore(); }
});

test('three songs come over in two rounds, slowly, and equal the import of each alone', async () => {
  const site = bandlab();
  const run = transfer(site, { estimate: { quota: 5e9, usage: 1e9 } });
  run.t.onPost((data) => {
    // Written before it is confirmed.
    if (data.type === 'got') expect([...fake.stores.get('assets')!.keys()].join()).toContain((data.path as string).replace(/[/.]/g, '-'));
  });
  expect(await run.sent).toEqual({ came: 3, stopped: null, failed: [] });
  expect(await run.received).toBeNull();
  expect(run.have).toMatchObject([{ songs: {}, free: 3.75e9 }]);

  const begins = run.t.log.flatMap(({ data }) => (data.type === 'begin' ? [`${data.part} ${data.revisionId}`] : []));
  expect(begins).toEqual(['project', 'renders'].flatMap((part) => SONGS.map((s) => `${part} ${s.revisionId}`)));
  const [first, ...more] = site.api();
  let before = first!;
  for (const c of more) { expect(c.at - before.at).toBeGreaterThanOrEqual(1200); before = c; }
  expect(site.signIns()).toBe(1);
  expect(run.steps.map((s) => s.fraction)).toEqual(run.steps.map((s) => s.fraction).toSorted((a, b) => a - b));
  expect(run.steps.at(-1)!.song).toBe('Song 3 of 3: Tune 3');
  expect(run.last().songs.map((s) => s.state)).toEqual(['ready', 'ready', 'ready']);
  expect(run.t.bandlab.isQuiet() && run.t.openlab.isQuiet()).toBe(true);
  const db = newTab();
  await expectAll(db);
  expect(JSON.stringify(run.t.log)).not.toContain('Bearer');
  // No sound is stored twice: five files each, and every asset belongs to one of them.
  expect(fake.stores.get('assets')!.size).toBe(15);

  // Again: it is all there, so nothing is asked for.
  const count = site.calls.length;
  const again = transfer(site);
  expect([await again.sent, await again.received]).toEqual([{ came: 3, stopped: null, failed: [] }, null]);
  expect(site.calls).toHaveLength(count);
});

/** Nothing that arrived is asked for again. `lost` was on its way when the tab closed. */
const expectNoRepeats = (site: ReturnType<typeof bandlab>, lost: string[] = []) => {
  const files = site.files();
  expect(files.filter((f, i) => files.indexOf(f) !== i)).toEqual(lost);
  expect(new Set(files).size).toBe(15);
};

test.each([['project', 'samples/take-2.wav', '/made-up-2/take.wav'], ['renders', 'renders/keys.wav', '/made-up-1/keys-render.wav']])(
  'goes on after the studio\'s tab closed in the middle of a file, in the round of the %s', async (_, path, lost) => {
    const site = bandlab();
    const run = transfer(site);
    run.t.onPost((data) => { if (data.type === 'file' && data.path === path) run.closeStudio(); });
    await expect(run.sent).rejects.toThrow('was closed');
    const db = newTab();
    const again = transfer(site, { db });
    expect((await again.sent).came).toBe(3);
    expect(await again.received).toBeNull();
    expectNoRepeats(site, [lost]);
    await expectAll(db);
  },
);

test('goes on after BandLab\'s page closed between two songs, and what came is a song by then', async () => {
  const site = bandlab();
  const run = transfer(site);
  run.t.onPost((data) => { if (data.type === 'saved' && data.revisionId === 'made-up-2') run.closeBandlab(); });
  expect(await run.received).toContain('was closed before everything was here');
  const db = newTab();
  expect((await db.list()).map((s) => s.name).sort()).toEqual(['Tune 1', 'Tune 2']);
  const next = bandlab();
  next.calls.push(...site.calls);
  const again = transfer(next, { db });
  await again.sent;
  await again.received;
  expect(again.have[0]!.songs).toMatchObject({ 'made-up-1': { done: 'project', files: ['mixdown.wav', 'samples/take-1.wav', 'samples/notes-1.mid'] } });
  expectNoRepeats(next);
  await expectAll(db);
});

test('goes on after both closed while a song was being made', async () => {
  const site = bandlab();
  const run = transfer(site);
  run.t.onPost((data) => { if (data.type === 'saved' && data.revisionId === 'made-up-1') { run.closeStudio(); run.closeBandlab(); } });
  const db = newTab();
  await expect.poll(async () => (await db.originals())[0]?.done).toBe('project');
  await new Promise((r) => setTimeout(r, 50));
  expect(await db.list(), 'it was too soon for the song').toEqual([]);
  const next = bandlab();
  next.calls.push(...site.calls);
  const again = transfer(next, { db });
  await again.sent;
  await again.received;
  expectNoRepeats(next);
  await expectAll(db);
});

test('stopping on either side keeps what came', async () => {
  const site = bandlab();
  const run = transfer(site);
  run.t.onPost((data) => { if (data.type === 'saved') run.stop.abort(); });
  await expect(run.sent).rejects.toThrow('stopped in OpenLabanda.Studio');
  expect(await run.received).toBe('');
  const other = transfer(site);
  other.t.onPost((data) => { if (data.type === 'saved') other.job.abort(); });
  await expect(other.sent).rejects.toThrow();
  expect(await other.received).toContain('stopped in BandLab');
  expect((await newTab().list()).map((s) => s.name).sort()).toEqual(['Tune 1', 'Tune 2']);
});

test('when BandLab asks for a long pause, the whole queue ends and keeps what came', async () => {
  const site = bandlab((path) => (path.endsWith('/made-up-2/notes.mid') ? { status: 429, headers: { 'Retry-After': '3600' } } : undefined));
  const run = transfer(site);
  expect(await run.sent).toEqual({ came: 1, stopped: expect.stringContaining('asked for a pause of 60 minutes'), failed: [] });
  expect(await run.received).toContain('asked for a pause');
  expect(site.calls.at(-1)!.path).toBe('/made-up-2/notes.mid');
  const db = newTab();
  expect((await db.list()).map((s) => s.name)).toEqual(['Tune 1']);
  expect((await db.originals()).map((o) => [o.done, Object.keys(o.files).length])).toEqual([['project', 3], ['no', 2]]);
  site.answer = () => undefined;
  await transfer(site, { db }).received;
  await expectAll(db);
});

test('short pauses count across songs, and a refused sign-in ends the queue', async () => {
  const seen = new Set<string>();
  const busy = bandlab((path) => {
    if (!path.endsWith('/take.wav') || seen.has(path)) return undefined;
    seen.add(path);
    return { status: 429, headers: { 'Retry-After': '5' } };
  });
  expect(await transfer(busy).sent).toMatchObject({ came: 2, stopped: expect.stringContaining('several times') });
  fake = new FakeDb();
  vi.stubGlobal('indexedDB', fake.factory());
  const out = bandlab((path) => (/revisions\/made-up-[23]/.test(path) ? { status: 401 } : undefined));
  expect(await transfer(out).sent).toEqual({ came: 1, stopped: expect.stringContaining('did not accept your sign-in'), failed: [] });
});

test('one song that the sign-in isn\'t good for is left out, also when it is the last', async () => {
  const one = bandlab((path) => (path.endsWith('/revisions/made-up-2') ? { status: 401 } : undefined));
  expect(await transfer(one).sent).toEqual({ came: 2, stopped: null, failed: [{ revisionId: 'made-up-2', title: 'Tune 2', reason: expect.stringContaining('did not accept your sign-in') }] });
  fake = new FakeDb();
  vi.stubGlobal('indexedDB', fake.factory());
  const alone = bandlab(() => ({ status: 401 }));
  expect(await transfer(alone, { songs: [SONGS[0]!] }).sent).toEqual({ came: 0, stopped: expect.stringContaining('Sign in to BandLab again'), failed: [] });
});

test.each([['a clip', '/take.wav'], ['a song', '/revisions/made-up-2'], ['a track', '/tracks/vox/']])('an internet that is gone for a minute at %s only takes longer', async (_, where) => {
  let from = -1;
  const site: ReturnType<typeof bandlab> = bandlab((path) => {
    if (from < 0 && site.calls.length > 6 && path.includes(where)) from = site.time();
    return from >= 0 && site.time() < from + 60_000 ? { status: 0 } : undefined;
  });
  const run = transfer(site);
  expect(await run.sent).toEqual({ came: 3, stopped: null, failed: [] });
  expect(await run.received).toBeNull();
  expect(from).toBeGreaterThan(0);
  expect(run.steps.some((s) => /There is no connection\. Trying again in \d+ seconds/.test(s.text))).toBe(true);
  await expectAll(newTab());
});

test('without internet for longer it stops, and goes on where it was', async () => {
  const site: ReturnType<typeof bandlab> = bandlab(() => (site.calls.length > 10 ? { status: 0 } : undefined));
  const run = transfer(site);
  expect(await run.sent).toMatchObject({ stopped: expect.stringContaining('Check your internet connection') });
  expect(await run.received).toContain('no connection');
  const files = site.files().length;
  expect(site.calls.length, 'few tries').toBeLessThan(30);
  site.answer = () => undefined;
  const db = newTab();
  const had = (await db.originals()).flatMap((o) => Object.keys(o.files)).length;
  await transfer(site, { db }).received;
  expect(site.files().length - files).toBe(15 - had);
  await expectAll(db);
});

test('a site that never lets the page read a file isn\'t taken for a lost connection', async () => {
  const site = bandlab((path) => (path.startsWith('/made-up-') ? { status: 0 } : undefined));
  const run = transfer(site);
  expect((await run.sent).failed.map((f) => f.title)).toEqual(expect.arrayContaining(['Tune 1', 'Tune 2', 'Tune 3']));
  expect(run.steps.some((s) => s.text.includes('no connection'))).toBe(false);
});

test('an error of BandLab\'s passes, or costs one song, or ends the queue when it stays', async () => {
  let errors = 2;
  const short = bandlab((path) => (path.endsWith('/revisions/made-up-2') && errors-- > 0 ? { status: 503 } : undefined));
  expect(await transfer(short).sent).toEqual({ came: 3, stopped: null, failed: [] });
  fake = new FakeDb();
  vi.stubGlobal('indexedDB', fake.factory());
  const one = bandlab((path) => (path.endsWith('/revisions/made-up-2') ? { status: 500 } : undefined));
  expect(await transfer(one).sent).toMatchObject({ came: 2, stopped: null, failed: [{ title: 'Tune 2', reason: expect.stringContaining('error 500') }] });
  const tracks = bandlab((path) => (path.includes('/tracks/') ? { status: 503 } : undefined));
  fake = new FakeDb();
  vi.stubGlobal('indexedDB', fake.factory());
  expect(await transfer(tracks).sent).toMatchObject({ came: 3, stopped: expect.stringContaining('untick those three'), failed: [{}, {}, {}] });
});

test('a computer that slept isn\'t taken for a tab that doesn\'t answer, or a track that takes too long', async () => {
  let time = 0;
  const clock = awake(() => time);
  for (let i = 0; i < 5; i++) { time += 60_000; clock(); }
  expect(clock(), 'a browser that slows its timers down').toBe(300_000);
  time += 8 * 3_600_000;
  expect(clock()).toBe(300_000);
  time += 1000;
  expect(clock()).toBe(301_000);

  // It falls asleep while BandLab prepares a track.
  let slept = 0;
  const site = bandlab((path) => { if (path.includes('/tracks/keys/') && !slept) slept = 8 * 3_600_000; return undefined; });
  const { now } = site.settings;
  site.settings.now = () => now() + slept;
  expect(await transfer(site).sent).toEqual({ came: 3, stopped: null, failed: [] });
});

test('a song that can\'t be read is named and left out, and three in a row end the queue', async () => {
  const site = bandlab((path) => (path.includes('/revisions/made-up-2') ? { status: 404 } : undefined));
  const run = transfer(site);
  const failed = [{ revisionId: 'made-up-2', title: 'Tune 2', reason: 'BandLab didn\'t find this project, or your account can\'t open it.' }];
  expect(await run.sent).toEqual({ came: 2, stopped: null, failed });
  expect(await run.received).toBeNull();
  expect(run.last().songs.map((s) => [s.state, s.reason])).toEqual([['ready', ''], ['failed', failed[0]!.reason], ['ready', '']]);
  expect(site.api().filter((c) => c.path.includes('made-up-2')), 'asked once').toHaveLength(1);

  const none = bandlab(() => ({ status: 403 }));
  const five = [4, 5, 6, 7, 8].map((n) => ({ revisionId: `made-up-${n}`, title: `Tune ${n}` }));
  expect(await transfer(none, { songs: five }).sent).toMatchObject({ came: 0, stopped: expect.stringContaining('Three songs in a row'), failed: [{}, {}, {}] });
  expect(none.calls).toHaveLength(3);
});

test('a part that failed is named, and only that part is tried again', async () => {
  const site = bandlab((path) => (/made-up-1\/(take\.wav|.*tracks\/keys)|made-up-1\/tracks\/keys/.test(path) ? { status: 500 } : undefined));
  const run = transfer(site);
  const { failed, came } = await run.sent;
  await run.received;
  expect([came, failed.map((f) => f.title)]).toEqual([3, ['Tune 1', 'Tune 1']]);
  expect(run.last().songs[0]).toMatchObject({ state: 'ready', reason: expect.stringMatching(/clip 'Take'.*track 'Keys'/) });
  const db = newTab();
  const [original] = await db.originals();
  expect(original!.done).toBe('no');
  expect((await db.load(original!.project!)).origin!.notes.map((n) => n.text).join()).toMatch(/clip 'Take' could not be saved.*track 'Keys' could not be saved/);
  site.answer = () => undefined;
  const files = site.files().length;
  const again = transfer(site, { db });
  await again.sent;
  await again.received;
  expect(site.files().slice(files)).toEqual(['/made-up-1/take.wav', '/made-up-1/keys-render.wav']);
  await expectAll(db);
  expect((await db.originals())[0]!.project, 'the same song').toBe(original!.project);
});

test('a full storage ends it on both sides with what to do, and it goes on when there is room', async () => {
  const site = bandlab();
  const run = transfer(site);
  run.t.onPost((data) => { if (data.type === 'file' && data.path === 'samples/take-2.wav') fake.full = true; });
  await expect(run.sent).rejects.toThrow('too little room left in this browser for more songs. Free up disk space');
  expect(await run.received).toContain('too little room left');
  expect(run.types()).toContain('full');
  fake.full = false;
  const db = newTab();
  const again = transfer(site, { db });
  await again.sent;
  expect(await again.received).toBeNull();
  await expectAll(db);
});

test('it stops before the storage is full, so there is room left for people\'s own work', async () => {
  const estimate = { quota: 100e9, usage: 99.38e9 };
  const site = bandlab();
  const db = newTab();
  const run = transfer(site, { db, estimate });
  // One song of the usual size leaves 500 MB, two don't.
  run.t.onPost((data) => { if (data.type === 'saved') estimate.usage += 50e6; });
  await expect(run.sent).rejects.toThrow('too little room');
  expect(await run.received).toMatch(/too little room left.*Up to 500 MB stay free.*What came over is kept/);
  expect((await db.originals()).map((o) => o.revisionId)).toEqual(['made-up-1']);
  // On a small device 5 % is enough.
  const small = transfer(site, { db, estimate: { quota: 1e9, usage: 0.8e9 } });
  expect(await small.sent).toMatchObject({ came: 3, stopped: null });
  await small.received;
  await expectAll(db);
});

test('a file that is far larger than usual is not stored when it would take the last room', async () => {
  const t = twoTabs();
  Object.assign(t.openlab.self, { navigator: { storage: { estimate: async () => ({ quota: 100e9, usage: 98e9 }) } } });
  const db = newTab();
  const over = receiveLibrary(t.openlab.self as unknown as Window, db, deps, () => {}, new AbortController().signal);
  const blob = Object.defineProperty(new Blob(['x']), 'size', { value: 1.6e9 });
  for (const m of [library, begin, { ...file, path: 'samples/small.wav' }, { ...file, blob }]) t.openlab.hear(t.bandlabHandle, BANDLAB, { openlab: 1, ...m });
  expect(await over).toContain('too little room left');
  expect(t.log.at(-1)!.data.type).toBe('full');
  expect((await db.originals()).map((o) => Object.keys(o.files))).toEqual([['samples/small.wav']]);
});

test('what came of a song that isn\'t one yet can be deleted, and comes over again', async () => {
  const site = bandlab((path) => (path.endsWith('/made-up-2/notes.mid') ? { status: 429, headers: { 'Retry-After': '3600' } } : undefined));
  const db = newTab();
  await transfer(site, { db }).received;
  const left = await db.songless();
  const files = [...fake.stores.get('assets')!].filter(([id]) => (id as string).includes('made-up-2'));
  expect(left.map((o) => [o.title, o.size])).toEqual([['Tune 2', files.reduce((sum, [, b]) => sum + (b as Blob).size, 0)]]);
  expect(left[0]!.size).toBeGreaterThan(10_000);
  // The first is ready by now, so it stays also when it is asked for.
  await db.dropOriginals(['made-up-1', 'made-up-2']);
  expect((await db.originals()).map((o) => o.revisionId)).toEqual(['made-up-1']);
  expect([...fake.stores.get('assets')!.keys()].map((id) => /made-up-\d/.exec(id as string)![0])).toEqual(['made-up-1', 'made-up-1', 'made-up-1']);
  site.answer = () => undefined;
  await transfer(site, { db }).received;
  await expectAll(db);
});

test('a song that broke off after its start is marked, and each reason goes to its own song', async () => {
  const t = twoTabs();
  const states: LibraryState[] = [];
  const over = receiveLibrary(t.openlab.self as unknown as Window, newTab(), deps, (s) => states.push(s), new AbortController().signal);
  const songs = [...SONGS, { revisionId: 'made-up-4', title: 'Tune 1' }, { revisionId: 'made-up-5', title: 'Old' }];
  const failed = [{ revisionId: 'made-up-1', title: 'Tune 1', reason: 'Broken.' }, { revisionId: 'made-up-4', title: 'Tune 1', reason: 'Gone.' }, { title: 'Old', reason: 'No id.' }];
  const say = (m: object) => t.openlab.hear(t.bandlabHandle, BANDLAB, { openlab: 1, ...m });
  for (const m of [{ ...library, songs }, begin, { ...begin, revisionId: 'made-up-2' }]) say(m);
  expect(states.at(-1)!.songs.map((s) => s.state)).toEqual(['failed', 'coming', 'waiting', 'waiting', 'waiting']);
  say({ type: 'library-end', stopped: null, failed });
  expect(await over).toBeNull();
  expect(states.at(-1)!.songs.map((s) => [s.state, s.reason])).toEqual([['failed', 'Broken.'], ['failed', ''], ['failed', ''], ['failed', 'Gone.'], ['failed', 'No id.']]);
});

test('round two leaves a changed, deleted or open song alone, and keeps the name of a renamed one', async () => {
  const site = bandlab();
  const db = newTab();
  const ids: string[] = [];
  let hold = Promise.resolve();
  // BandLab's first answer of round two waits until somebody has been at the songs.
  const { fetch: answer } = site.settings;
  site.settings.fetch = async (...args) => { await hold; return answer(...args); };
  const run = transfer(site, { db });
  run.t.onPost((data) => {
    if (data.type !== 'saved' || data.revisionId !== 'made-up-3' || ids.length) return;
    hold = (async () => {
      await expect.poll(async () => (await db.list()).length, { interval: 5 }).toBe(3);
      ids.push(...(await db.originals()).map((o) => o.project!));
      await new Promise((r) => setTimeout(r, 5));
      await db.save({ ...await db.load(ids[0]!), notes: 'Mine' });
      await opened(db, ids[2]!);
      await db.bin(ids[1]!);
      await db.rename(ids[2]!, 'My name');
    })();
  });
  await run.sent;
  await run.received;
  const songs = await Promise.all(ids.map((id) => db.load(id)));
  expect(songs.map((p) => p.tracks.filter((t) => t.exact).length)).toEqual([0, 0, 2]);
  expect([songs[0]!.notes, songs[2]!.name, (await db.list()).map((s) => s.name).sort()]).toEqual(['Mine', 'My name', ['My name', 'Tune 1']]);
  expect((await db.originals()).map((o) => o.done)).toEqual(['all', 'all', 'all']);

  expect((await db.originals()).map((o) => [Object.keys(o.files).length, o.due]), 'the changed one has its files, and is done').toEqual([[5, false], [5, true], [5, false]]);

  const original = (await db.originals())[2]!;
  vi.stubGlobal('navigator', { locks: { request: async (_: string, work: () => unknown) => work(), query: async () => ({ held: [{ name: `openlab-song-${ids[2]}`, clientId: 'x' }], pending: [] }) } });
  expect(await db.standing(original)).toBe('later');
  vi.stubGlobal('navigator', undefined);
  expect(await db.standing(original)).toBe('free');
  expect(await db.unmade(), 'the deleted one waits').toEqual([]);
  await db.unbin(ids[1]!);
  expect((await db.unmade()).map((o) => o.revisionId)).toEqual(['made-up-2']);
  await makeSong('made-up-2', db, deps);
  expect((await db.load(ids[1]!)).tracks.filter((t) => t.exact)).toHaveLength(2);
});

/** What the studio saves when a song was only opened: BandLab's sound, measured then. */
async function opened(db: ProjectDb, id: string) {
  const { exactMix, ...p } = await db.load(id);
  const rest = { assetId: `rest-${id}`, gain: 1, mastered: true, tracks: [] };
  const sound = { id: rest.assetId, name: 'What BandLab\'s mix adds', kind: 'audio' as const, ext: 'wav' };
  await db.save({ ...p, exactMix: { ...exactMix!, rest }, assets: { ...p.assets, [rest.assetId]: sound } }, new Map([[rest.assetId, new Blob(['rest'])]]));
}

test('only a real edit counts as one, and one that was undone doesn\'t', async () => {
  const db = newTab();
  await transfer(bandlab(), { db }).received;
  const original = (await db.originals())[0]!;
  const id = original.project!;
  const standing = async () => db.standing(original);
  await new Promise((r) => setTimeout(r, 5));
  await opened(db, id);
  expect((await db.list()).find((s) => s.id === id)!.savedAt).not.toBe(original.madeAt);
  expect(await standing(), 'opened').toBe('free');
  const before = await db.load(id);
  for (const edit of [{ tracks: before.tracks.map((t, i) => (i ? t : { ...t, volume: 0.1 })) }, { bpm: 100 }, { notes: 'Words' }, { loop: { start: 0, end: 1, enabled: true } }, { masterVolume: 0.5 }]) {
    await db.save({ ...before, ...edit });
    expect(await standing(), Object.keys(edit)[0]).toBe('edited');
  }
  await db.save(before);
  expect(await standing(), 'undone').toBe('free');
});

test('a song that was brought over by itself before stays, and the list says so', async () => {
  const db = newTab();
  const one = transfer(bandlab(), { db, songs: [SONGS[0]!] });
  await one.received;
  // As if it had come alone: nothing knows of an original.
  fake.stores.get('originals')!.clear();
  const [mine] = await db.list();
  const run = transfer(bandlab(), { db });
  await run.received;
  expect(run.last().songs.map((s) => s.reason)).toEqual([expect.stringContaining('You had this song before'), '', '']);
  expect((await db.list()).filter((s) => s.name === 'Tune 1')).toHaveLength(2);
  expect((await db.list()).some((s) => s.id === mine!.id)).toBe(true);
});

test('a second tab of the studio doesn\'t bring them over as well', async () => {
  const held = new Set<string>();
  const request = async (name: string, options: object, work?: (lock: object | null) => unknown) => {
    const run = work ?? options as () => unknown;
    if (name !== 'openlab-library') return run({});
    if (held.has(name)) return run(null);
    held.add(name);
    try { return await run({}); } finally { held.delete(name); }
  };
  vi.stubGlobal('navigator', { locks: { request, query: async () => ({ held: [], pending: [] }) } });
  const first = transfer(bandlab());
  const site = bandlab();
  const second = transfer(site);
  await expect(second.sent).rejects.toThrow('already coming over in another tab');
  expect(await second.received).toContain('already coming over in another tab');
  expect(site.calls).toHaveLength(0);
  expect(await first.sent).toEqual({ came: 3, stopped: null, failed: [] });
  expect(await first.received).toBeNull();
  await expectAll(newTab());
});

test('five hundred songs: what is there is only looked up, and files come one at a time', async () => {
  const db = newTab();
  await transfer(bandlab(), { db }).received;
  const [like] = await db.originals();
  const many = Array.from({ length: 500 }, (_, i) => ({ revisionId: `made-up-${i + 1}`, title: `Tune ${i + 1}` }));
  for (const { revisionId, title } of many.slice(3, 499)) fake.stores.get('originals')!.set(revisionId, { ...like!, revisionId, title, project: `song of ${revisionId}`, files: {} });
  const read = vi.spyOn(Blob.prototype, 'text');
  const site = bandlab();
  const run = transfer(site, { db, songs: many });
  expect(await run.sent).toMatchObject({ came: 500, failed: [] });
  await run.received;
  const texts = await Promise.all(read.mock.results.map((r) => r.value as Promise<string>));
  read.mockRestore();
  expect(texts.filter((t) => t.startsWith('{"id"')).map((t) => (JSON.parse(t) as { id: string }).id), 'BandLab\'s data, once in each round').toEqual(['made-up-500', 'made-up-500']);
  expect(new Set(site.calls.map((c) => /made-up-\d+/.exec(c.path)![0]))).toEqual(new Set(['made-up-500']));
  const files = run.t.log.map(({ data }) => data).filter((d) => d.type === 'file' || d.type === 'got');
  expect(files.map((d) => d.type)).toEqual(Array.from({ length: 5 }, () => ['file', 'got']).flat());
});

test('a newer exporter\'s unknown messages are passed over', async () => {
  const run = transfer(bandlab());
  run.t.openlab.hear(run.t.bandlabHandle, BANDLAB, { openlab: 1, type: 'something-new' });
  expect(await run.sent).toMatchObject({ came: 3 });
  expect(await run.received).toBeNull();
});

test('a song deleted for good takes its original along, but no sound that another one uses', async () => {
  const db = newTab();
  await transfer(bandlab(), { db }).received;
  const [one, two] = (await db.originals()).map((o) => o.project!);
  const sounds = () => ['made-up-1', 'made-up-2'].map((id) => [...fake.stores.get('assets')!.keys()].filter((k) => (k as string).includes(id)).length);
  const project = await db.load(one!);
  // An edit lets go of a sound. The original still needs it.
  await db.save({ ...project, assets: {} });
  await db.collect();
  expect(sounds()).toEqual([5, 5]);
  await db.duplicate(two!);
  for (const id of [one!, two!]) await db.bin(id);
  expect((await db.originals()).length, 'it can still come back').toBe(3);
  expect(Object.keys((await transferHave(db)).songs)).toHaveLength(3);
  // Choosing them brought them back.
  for (const id of [one!, two!]) { await db.bin(id); await db.delete(id); }
  expect((await db.originals()).map((o) => o.revisionId)).toEqual(['made-up-3']);
  // The copy of the second has no use for its MIDI file.
  expect(sounds()).toEqual([0, 4]);
});
async function transferHave(db: ProjectDb) {
  const run = transfer(bandlab(), { db });
  await run.received;
  return run.have[0]!;
}

test('receiving waits while more than one song is still to be made, and says it is only busy', async () => {
  const db = newTab();
  let open = () => {};
  const gate = new Promise<void>((r) => { open = r; });
  const read = db.asset.bind(db);
  db.asset = async (id) => { await gate; return read(id); };
  const run = transfer(bandlab(), { db });
  const count = (type: string) => run.types().filter((x) => x === type).length;
  await expect.poll(() => count('end')).toBe(3);
  await new Promise((r) => setTimeout(r, 50));
  expect([count('saved'), count('begin'), (await db.list()).length]).toEqual([2, 3, 0]);
  run.t.openlab.tick();
  expect(count('busy')).toBe(1);
  open();
  await run.sent;
  await run.received;
  await expectAll(db);
});

test('a song that can\'t be made is named, its original stays, and the next time tries again', async () => {
  const db = newTab();
  const save = db.saveMade.bind(db);
  db.saveMade = async (p, o) => { if (o.revisionId === 'made-up-2') throw new Error('odd notes'); return save(p, o); };
  const run = transfer(bandlab(), { db });
  await run.sent;
  await run.received;
  expect(run.last().songs[1]).toMatchObject({ state: 'failed', reason: expect.stringContaining('odd notes') });
  expect([(await db.list()).length, (await db.originals())[1]!.done]).toEqual([2, 'all']);
  const site = bandlab();
  const next = newTab();
  await transfer(site, { db: next }).received;
  expect(site.calls).toHaveLength(0);
  await expectAll(next);
});

test('a database of version 2 gets a place for kits and originals and loses nothing', async () => {
  for (const name of ['info', 'projects', 'assets', 'takes', 'pieces']) fake.createObjectStore(name);
  fake.version = 2;
  fake.stores.get('info')!.set('a', { id: 'a', name: 'Old', savedAt: 5, of: null, label: '', assets: ['x'] });
  fake.stores.get('projects')!.set('a', { id: 'a', name: 'Old', assets: {}, tracks: [] });
  fake.stores.get('assets')!.set('x', new Blob(['x']));
  fake.stores.get('takes')!.set('t', { id: 't' });
  const db = newTab();
  expect(await db.originals()).toEqual([]);
  await db.collect();
  expect([fake.version, await db.list(), await (await db.asset('x'))!.text(), fake.stores.get('takes')!.size, await db.kits()]).toEqual([5, [{ id: 'a', name: 'Old', savedAt: 5 }], 'x', 1, []]);
  await transfer(bandlab(), { db }).received;
  expect((await db.list()).length).toBe(4);
});

test('a database of version 3 with kits gets a place for originals and loses nothing', async () => {
  for (const name of ['info', 'projects', 'assets', 'takes', 'pieces', 'kits']) fake.createObjectStore(name);
  fake.version = 3;
  fake.stores.get('kits')!.set('k1', { id: 'k1', name: 'Mine', params: { mode: 'pads' }, pads: [], sounds: [] });
  const db = newTab();
  expect([await db.originals(), (await db.kits()).map((k) => k.name), fake.version]).toEqual([[], ['Mine'], 5]);
});

test('a database of the other version 3, with originals, gets a place for kits and loses nothing', async () => {
  for (const name of ['info', 'projects', 'assets', 'takes', 'pieces', 'originals']) fake.createObjectStore(name);
  fake.version = 3;
  fake.stores.get('info')!.set('a', { id: 'a', name: 'Old', savedAt: 5, of: null, label: '', assets: [] });
  const db = newTab();
  expect([(await db.list()).map((s) => s.name), await db.kits(), fake.version]).toEqual([['Old'], [], 5]);
});

const library = { type: 'library', songs: SONGS };
const begin = { type: 'begin', revisionId: 'made-up-1', part: 'project', manifest: {}, revision: {}, total: 3 };
const file = { type: 'file', path: 'samples/a.wav', blob: new Blob(['x']) };
test.each<[string, object[]]>([
  ['songs that are no list', [{ ...library, songs: {} }]], ['no songs', [{ ...library, songs: [] }]], ['a song without a title', [{ ...library, songs: [{ revisionId: 'made-up-1' }] }]],
  ['an odd id', [{ ...library, songs: [{ revisionId: '../../me', title: 'x' }] }]], ['a song twice', [{ ...library, songs: [SONGS[0]!, SONGS[0]!] }]],
  ['the list twice', [library, library]], ['a start before the list', [begin]], ['a song that isn\'t in the list', [library, { ...begin, revisionId: 'made-up-7' }]],
  ['an unknown part', [library, { ...begin, part: 'all' }]], ['a start without a project', [library, { ...begin, revision: null }]],
  ['a file before a start', [library, file]], ['an odd path', [library, begin, { ...file, path: 'samples/../a.wav' }]], ['a render in the first round', [library, begin, { ...file, path: 'renders/a.wav' }]],
  ['a clip in the second', [library, { ...begin, part: 'renders' }, file]], ['a file that is none', [library, begin, { ...file, blob: 'x' }]],
  ['an end before a start', [library, { type: 'end', problems: [], files: {} }]], ['an end without files', [library, begin, { type: 'end', problems: [], files: null }]],
  ['an end of everything before the list', [{ type: 'library-end', stopped: null, failed: [] }]], ['an odd end of everything', [library, { type: 'library-end', stopped: 5, failed: [] }]],
  ['odd failures', [library, { type: 'library-end', stopped: null, failed: ['x'] }]], ['a failure with an odd id', [library, { type: 'library-end', stopped: null, failed: [{ revisionId: 5, title: 'x', reason: 'x' }] }]],
])('OpenLabanda.Studio refuses %s', async (_, messages) => {
  const t = twoTabs();
  const over = receiveLibrary(t.openlab.self as unknown as Window, newTab(), deps, () => {}, new AbortController().signal);
  for (const m of messages) t.openlab.hear(t.bandlabHandle, BANDLAB, { openlab: 1, ...m });
  expect(await over).toMatch(/doesn't understand.*get the bookmark from it again/);
  expect(t.log.some(({ data }) => data.type === 'cancel')).toBe(true);
  expect(t.openlab.isQuiet()).toBe(true);
});

test('a file that is sent twice doesn\'t stop the library, and the last one counts', async () => {
  const t = twoTabs();
  const db = newTab();
  const stop = new AbortController();
  const over = receiveLibrary(t.openlab.self as unknown as Window, db, deps, () => {}, stop.signal);
  const again = { ...file, blob: new Blob(['second']) };
  for (const m of [library, begin, file, again, { type: 'end', problems: [], files: { samples: { a: file.path } } }]) t.openlab.hear(t.bandlabHandle, BANDLAB, { openlab: 1, ...m });
  await vi.waitFor(() => expect(t.log.map(({ data }) => data.type)).toEqual(['ready', 'have', 'got', 'got', 'saved']));
  const [original] = await db.originals();
  expect(await (await db.asset(original!.files[file.path]!))!.text()).toBe('second');
  stop.abort();
  expect(await over).toBe('');
});

test('it listens to nobody but the BandLab tab that opened it, and says when there is none', async () => {
  const t = twoTabs();
  const stop = new AbortController();
  const states: LibraryState[] = [];
  const over = receiveLibrary(t.openlab.self as unknown as Window, newTab(), deps, (s) => states.push(s), stop.signal);
  t.openlab.hear({}, BANDLAB, { openlab: 1, ...library });
  t.openlab.hear(t.bandlabHandle, 'https://evil.test', { openlab: 1, ...library });
  t.openlab.hear(t.bandlabHandle, BANDLAB, library);
  expect(states.at(-1)!.songs).toEqual([]);
  stop.abort();
  expect(await over).toBe('');
  expect(await receiveLibrary({ opener: null } as Window, newTab(), deps, () => {}, new AbortController().signal)).toContain('can\'t be reached');
});

test('a frame with BandLab\'s page in somebody\'s site is no opener, for one song or many', async () => {
  const t = twoTabs();
  const post = vi.fn();
  const win = Object.assign(t.openlab.self, { opener: { closed: false, parent: {}, postMessage: post } }) as unknown as Window;
  expect(await receiveLibrary(win, newTab(), deps, () => {}, new AbortController().signal)).toContain('can\'t be reached');
  await expect(receiveBandlab(win)).rejects.toThrow('can\'t be reached');
  expect([post.mock.calls.length, t.openlab.isQuiet()]).toEqual([0, true]);
});

test('a library is looked up, its pictures arrive, and one that somebody chose stays in round two', async () => {
  const site = bandlab();
  const { fetch: answer } = site.settings;
  const png = new Uint8Array([0x89, ...new TextEncoder().encode('PNG'), 1]);
  let pictures = 0;
  site.settings.fetch = async (...args) => {
    const url = new URL(String(args[0]));
    if (url.hostname === 'images.test') { pictures++; return new Response(png); }
    const n = /\/songs\/song-(\d)$/.exec(url.pathname)?.[1];
    if (!n) return answer(...args);
    await answer(...args);
    return Response.json({ modifiedOn: '2026-11-02T10:00:00Z', author: { name: 'Ana' }, picture: { url: `https://images.test/${n}/` }, revision: { id: `made-up-${n}` } });
  };
  const db = newTab();
  const cover = 'data:image/png;base64,AAAA';
  const mine = 'data:image/png;base64,BBBB';
  const t = twoTabs();
  const received = receiveLibrary(t.openlab.self as unknown as Window, db, { ...deps, coverFrom: async () => cover }, () => {}, new AbortController().signal);
  let hold: Promise<void> | undefined;
  const { fetch: next } = site.settings;
  site.settings.fetch = async (...args) => { await hold; return next(...args); };
  t.onPost((data) => {
    if (data.type !== 'saved' || data.revisionId !== 'made-up-2' || hold) return;
    hold = (async () => {
      await expect.poll(async () => (await db.list()).length, { interval: 5 }).toBe(2);
      await new Promise((r) => setTimeout(r, 5));
      const p = await db.load((await db.originals())[0]!.project!);
      expect([p.cover, p.origin]).toMatchObject([cover, { modifiedAt: '2026-11-02T10:00:00Z', people: ['Ana'] }]);
      await db.save({ ...p, cover: mine });
    })();
  });
  const songs = [1, 2].map((n) => ({ id: `song-${n}`, title: `Tune ${n}` }));
  const sent = await exportLibrary({ songs, sink: tabSink(t.bandlab.self, t.openlabHandle, `${OPENLAB}/`, new AbortController(), undefined, () => 0), ...site.settings });
  expect([sent, await received]).toEqual([{ came: 2, stopped: null, failed: [] }, null]);
  const made = await Promise.all((await db.originals()).map((o) => db.load(o.project!)));
  expect(made.map((p) => [p.cover, p.tracks.filter((x) => x.exact).length, 'cover' in p.exactMix!.untouched!])).toEqual([[mine, 2, false], [cover, 2, false]]);
  expect(pictures).toBe(2);
});

test('the export of a single song makes the calls it always made', async () => {
  const site = bandlab();
  await exportSong({ revisionId: 'made-up-1', ...site.settings, sink: { begin() {}, file() {}, end() {} } });
  const at = '/api/revisions/made-up-1';
  const option = 'download-options/wav-44100-16bit';
  expect(site.calls.map((c) => `${c.at} ${c.method} ${c.path}`)).toEqual([
    `0 GET ${at}`, `1200 POST ${at}/${option}`, '1200 GET /made-up-1/mix.wav', '1200 GET /made-up-1/take.wav', '1200 GET /made-up-1/notes.mid',
    `2400 POST ${at}/tracks/vox/${option}`, `5400 GET ${at}/tracks/vox/${option}`, `8400 GET ${at}/tracks/vox/${option}`, '8400 GET /made-up-1/vox-render.wav',
    `9600 POST ${at}/tracks/keys/${option}`, `12600 GET ${at}/tracks/keys/${option}`, `15600 GET ${at}/tracks/keys/${option}`, '15600 GET /made-up-1/keys-render.wav',
  ]);
});

test('an exporter that ignores the selection cannot send the whole library on recovery', async () => {
  const t = twoTabs();
  const db = newTab();
  const received = receiveLibrary(t.openlab.self as unknown as Window, db, deps, () => {}, new AbortController().signal,
    t.bandlabHandle as Window, undefined, ['song-001']);
  await vi.waitFor(() => expect(t.log[0]?.data.chosen).toEqual(['song-001']));
  t.openlab.hear(t.bandlabHandle, BANDLAB, { openlab: 1, type: 'list', songs: [{ id: 'song-002', title: 'Left out', modifiedOn: 'today' }] });
  expect(await received).toContain('understand');
  expect(t.log.at(-1)?.data.type).toBe('cancel');
});

test('a replacement that never greets the studio stops waiting', async () => {
  const t = twoTabs();
  const answer = awaitHello(t.openlab.self as unknown as Window, null, new AbortController().signal);
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 16_000);
  t.openlab.tick();
  now.mockRestore();
  expect(await answer).toBe(false);
  expect(t.openlab.isQuiet()).toBe(true);
});

test('a delayed Android popup must be a top-level BandLab window opened by this studio', async () => {
  const t = twoTabs();
  const win = t.openlab.self as unknown as Window;
  const hello = { openlab: 1, type: 'hello', quiet: true };
  const heard: Window[] = [];
  const answer = awaitHello(win, null, new AbortController().signal, (sender) => { heard.push(sender); return true; });
  t.openlab.hear(t.bandlabHandle, BANDLAB, hello);
  t.openlab.hear({ opener: win, parent: win }, BANDLAB, hello);
  Object.assign(t.bandlabHandle, { opener: win });
  t.openlab.hear(t.bandlabHandle, 'https://example.org', hello);
  expect(heard).toEqual([]);
  t.openlab.hear(t.bandlabHandle, BANDLAB, hello);
  expect(await answer).toBe(true);
  expect(heard).toEqual([t.bandlabHandle]);
});

test('only BandLab in the very tab that the studio opened gets an answer', async () => {
  const t = twoTabs();
  const stop = new AbortController();
  const answer = awaitHello(t.openlab.self as unknown as Window, t.bandlabHandle as Window, stop.signal);
  const hello = { openlab: 1, type: 'hello' };
  t.openlab.hear({}, BANDLAB, hello);
  t.openlab.hear(t.bandlabHandle, 'https://evil.test', hello);
  t.openlab.hear(t.bandlabHandle, 'https://bandlab.com', hello);
  t.openlab.hear(t.bandlabHandle, BANDLAB, { type: 'hello' });
  await new Promise((r) => setTimeout(r, 5));
  expect(t.log).toEqual([]);
  t.openlab.hear(t.bandlabHandle, BANDLAB, hello);
  expect(await answer).toBe(true);
  // `receiveLibrary` answers.
  expect(t.log).toEqual([]);
  expect(t.openlab.isQuiet()).toBe(true);
  const gone = awaitHello(t.openlab.self as unknown as Window, t.bandlabHandle as Window, stop.signal);
  t.bandlab.self.closed = true;
  t.openlab.tick();
  expect(await gone).toBe(false);
});

test('deleted songs stay away by themselves, in the bin or gone for good, until somebody chooses them', async () => {
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) });
  const db = newTab();
  await transfer(bandlab(), { db }).received;
  const [one, two] = (await db.originals()).map((o) => o.project!);
  await db.bin(one!);
  await db.bin(two!);
  await db.delete(two!);
  expect((await db.deletedAtBandlab()).sort()).toEqual(['made-up-1', 'made-up-2']);
  const site = bandlab();
  const run = transfer(site, { db: newTab(), auto: true });
  expect([await run.sent, await run.received]).toEqual([{ came: 1, stopped: null, failed: [] }, null]);
  expect([site.calls.length, run.last().songs.map((s) => s.revisionId), run.last().here]).toEqual([0, ['made-up-3'], 1]);
  expect((await db.list()).map((s) => s.name)).toEqual(['Tune 3']);

  const chosen = transfer(site, { db, auto: false });
  const before: (string | undefined)[] = [];
  chosen.t.onPost((data) => { if (data.type === 'begin' && data.part === 'project') before.push(kept.get('openlab:deleted')); });
  await chosen.sent;
  expect(await chosen.received).toBeNull();
  await expectAll(db);
  expect(before, 'remembered until it is saved').toEqual(['["made-up-2"]']);
  expect([kept.get('openlab:deleted'), await db.deletedAtBandlab()]).toEqual(['[]', []]);
});

test('an older exporter doesn\'t say who chose, so it was somebody, and deleted songs come back', async () => {
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) });
  const db = newTab();
  await transfer(bandlab(), { db }).received;
  const [one, two] = (await db.originals()).map((o) => o.project!);
  for (const id of [one!, two!]) await db.bin(id);
  await db.delete(two!);
  await transfer(bandlab(), { db }).received;
  await expectAll(db);
  expect(await db.deletedAtBandlab()).toEqual([]);
});

test('ten thousand ids of deleted songs are remembered, and the oldest go first', async () => {
  const kept = new Map([['openlab:deleted', JSON.stringify(Array.from({ length: 10_000 }, (_, i) => `old-${i}`))]]);
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) });
  const db = newTab();
  await transfer(bandlab(), { db, songs: [SONGS[0]!] }).received;
  const id = (await db.originals())[0]!.project!;
  await db.bin(id);
  await db.delete(id);
  const ids = JSON.parse(kept.get('openlab:deleted')!) as string[];
  expect([ids.length, ids[0], ids.at(-1)]).toEqual([10_000, 'old-1', 'made-up-1']);
});

test('a song deleted during the lookup, or just before its turn, doesn\'t come back by itself', async () => {
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) });
  const t = twoTabs();
  const db = newTab();
  const stop = new AbortController();
  const states: LibraryState[] = [];
  const over = receiveLibrary(t.openlab.self as unknown as Window, db, deps, (s) => states.push(s), stop.signal);
  const say = (m: object) => t.openlab.hear(t.bandlabHandle, BANDLAB, { openlab: 1, ...m });
  // By now the first has a newer version than the one that was deleted.
  kept.set('openlab:deleted', '["song-1"]');
  say({ ...library, auto: true, songs: SONGS.map((s, i) => ({ ...s, id: `song-${i + 1}` })) });
  await vi.waitFor(() => expect(t.log.at(-1)!.data).toMatchObject({ type: 'have', songs: { 'made-up-1': { done: 'deleted' } } }));
  expect(states.at(-1)!.songs.map((s) => s.revisionId)).toEqual(['made-up-2', 'made-up-3']);
  kept.set('openlab:deleted', '["song-1","song-2"]');
  for (const revisionId of ['made-up-2', 'made-up-3']) for (const m of [{ ...begin, revisionId }, file, { type: 'end', problems: [], files: {} }]) say(m);
  await vi.waitFor(() => expect(t.log.filter(({ data }) => data.type === 'saved')).toHaveLength(2));
  stop.abort();
  await over;
  expect((await db.originals()).map((o) => o.revisionId)).toEqual(['made-up-3']);
  expect([...fake.stores.get('assets')!.keys()].join()).not.toContain('made-up-2');
});

test('the studio says go only when no other tab receives, and otherwise that one does', async () => {
  let isTaken = true;
  const held: boolean[] = [];
  let isHeld = false;
  const request = async (_: string, __: object, work: (lock: object | null) => unknown) => {
    if (isTaken) return work(null);
    isHeld = true;
    try { return await work({}); } finally { isHeld = false; }
  };
  vi.stubGlobal('navigator', { locks: { request, query: async () => ({ held: [], pending: [] }) } });
  const t = twoTabs();
  t.onPost((data) => { if (data.type === 'go') held.push(isHeld); });
  const stop = new AbortController();
  const receive = () => receiveLibrary(t.openlab.self as unknown as Window, newTab(), deps, () => {}, stop.signal, t.bandlabHandle as Window);
  expect(await receive()).toContain('already coming over in another tab');
  expect(t.log.map(({ data }) => data.type)).toEqual(['taken']);
  isTaken = false;
  const over = receive();
  await vi.waitFor(() => expect(t.log.map(({ data }) => data.type)).toEqual(['taken', 'go', 'ready']));
  expect(held).toEqual([true]);
  stop.abort();
  expect(await over).toBe('');
});

test('a song whose older version was deleted is still welcome in its next one', async () => {
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) });
  const db = newTab();
  await transfer(bandlab(), { db }).received;
  for (const id of ['made-up-1', 'made-up-2']) await db.changeOriginal(id, (now) => ({ ...now!, manifest: { ...now!.manifest, song: { id: 'song-made-up' } } }));
  const [old, next] = (await db.originals()).map((o) => o.project!);
  await db.bin(old!);
  await db.delete(old!);
  expect(await db.deletedAtBandlab()).toEqual(['made-up-1']);
  await db.bin(next!);
  expect((await db.deletedAtBandlab()).sort()).toEqual(['made-up-1', 'made-up-2', 'song-made-up']);
});

// --- Songs that come over while the others are still being looked up ------------------------------

const DAY = 86_400_000;
/** When made-up song `n` last changed, as the list of BandLab says it. */
const changedAt = (n: number) => new Date(Date.UTC(2026, 10, 30) - n * DAY).toISOString();
/** A whole press of the bookmark: the list, and then the songs, as exporter/panel.js does it. */
function press(count: number, { db = newTab(), changed = 0, oldStudio = false, reply = undefined as ((path: string) => Reply) | undefined } = {}) {
  const site = bandlab(reply);
  const { fetch: answer } = site.settings;
  site.settings.fetch = async (...args) => {
    const url = new URL(String(args[0]));
    const res = await answer(...args);
    if (!/\/songs(\/|$)/.test(url.pathname) || reply?.(url.pathname)) return res;
    const text = JSON.stringify(madeUpSongs(url.pathname, url.searchParams, count));
    // A song that changed has a newer version.
    return Response.json(JSON.parse(changed ? text.replaceAll(changedAt(changed), '2026-12-24T10:00:00.000Z').replace(`"id":"made-up-${changed}"`, `"id":"made-up-9${changed}"`) : text));
  };
  const t = twoTabs();
  const job = new AbortController();
  const stop = new AbortController();
  const states: LibraryState[] = [];
  /** An older studio says nothing of a list. */
  const win = !oldStudio ? t.bandlab.self : { ...t.bandlab.self, addEventListener: (type: string, f: (e: { data: object }) => void) => (
    t.bandlab.self.addEventListener(type, (e) => f({ ...e, data: { ...e.data as object, list: undefined } }))) };
  const sink = tabSink(win, t.openlabHandle, `${OPENLAB}/studio/`, job, undefined, () => 0);
  const received = receiveLibrary(t.openlab.self as unknown as Window, db, deps, (s) => states.push(s), stop.signal);
  const net = { ...site.settings, base: `${BANDLAB}/api`, pace: libraryPace() };
  const sent = (async () => {
    const songs = [];
    for await (const page of listSongs({ userId: 'made-up-me', ...net })) songs.push(...page);
    return exportLibrary({ songs: songs.map(({ id, title, modifiedOn }) => ({ id, title, modifiedOn })), sink, auto: true, signal: job.signal, ...net });
  })();
  sent.catch(() => {});
  const data = (type: string) => t.log.map((m) => m.data).filter((d) => d.type === type);
  return { t, db, site, stop, states, received, sent, data, last: () => states.at(-1)!, lookUps: () => site.calls.filter((c) => c.path.includes('/songs/')).map((c) => c.path.split('/').at(-1)) };
}
/** As if these had come over: everything of them is here. */
async function comeBefore(db: ProjectDb, numbers: number[], more: (n: number) => object = (n) => ({ modifiedOn: changedAt(n) })) {
  await db.originals();
  for (const n of numbers) {
    fake.stores.get('originals')!.set(`made-up-${n}`, {
      revisionId: `made-up-${n}`, title: `Tune ${n}`, revision: new Blob(['{}']), manifest: { song: { id: `song-made-up-${n}` } }, files: {}, received: '2026-12-01T00:00:00.000Z',
      done: 'all', due: false, project: `song of ${n}`, madeAt: 1, ...more(n),
    });
  }
}
/** All three are here with everything, once each. */
const expectWhole = async (db: ProjectDb) => expect([(await db.originals()).map((o) => o.done), (await db.list()).length]).toEqual([['all', 'all', 'all'], 3]);
const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

test('the first of five hundred songs is sent after a handful of requests, and how many are new isn\'t claimed', async () => {
  const run = press(500);
  let at = -1;
  run.t.onPost((d) => { if (d.type === 'begin' && at < 0) { at = run.site.time(); run.stop.abort(); } });
  await expect(run.sent).rejects.toThrow('stopped');
  await run.received;
  expect(run.data('begin')[0]).toMatchObject({ revisionId: 'made-up-1', part: 'project' });
  expect(run.lookUps()).toEqual(['song-made-up-1']);
  // Five pages of the list, the song's newest version, and the song.
  expect([run.site.api().length, at]).toEqual([7, 7200]);
  const during = run.states.filter((s) => s.songs.length && !s.isEnding);
  expect(during.map((s) => s.looking?.of)).toEqual(during.map(() => 500));
  expect(during.at(-1)!.looking!.at).toBe(1);
});

test('when nothing changed only the list is asked for, also with five hundred songs', async () => {
  const db = newTab();
  await comeBefore(db, upTo(500));
  const run = press(500, { db });
  expect([await run.sent, await run.received]).toEqual([{ came: 500, stopped: null, failed: [] }, null]);
  expect(run.site.calls.map((c) => c.path)).toEqual(Array.from({ length: 5 }, () => '/api/users/made-up-me/songs'));
  expect(run.site.time()).toBeLessThan(10_000);
  expect([run.last().songs.length, run.last().here, run.last().looking, run.last().songs.every((s) => s.state === 'ready')]).toEqual([500, 500, null, true]);
});

test('one changed song among five hundred comes, and only that one is looked up', async () => {
  const db = newTab();
  await comeBefore(db, upTo(500));
  const run = press(500, { db, changed: 321 });
  expect([await run.sent, await run.received]).toEqual([{ came: 500, stopped: null, failed: [] }, null]);
  expect(run.lookUps()).toEqual(['song-made-up-321']);
  expect(run.data('begin').map((d) => [d.revisionId, d.part])).toEqual([['made-up-9321', 'project'], ['made-up-9321', 'renders']]);
  expect([run.last().here, run.last().songs.filter((s) => s.state === 'ready').length, run.last().looking]).toEqual([499, 500, null]);
  expect(await db.original('made-up-9321')).toMatchObject({ done: 'all', modifiedOn: '2026-12-24T10:00:00.000Z' });
});

test('songs that came over are known the next time, and those from before that was kept are looked up once', async () => {
  const db = newTab();
  const first = press(3, { db });
  expect([await first.sent, await first.received]).toEqual([{ came: 3, stopped: null, failed: [] }, null]);
  await expectWhole(db);
  const second = press(3, { db });
  await second.sent;
  await second.received;
  expect(second.site.calls).toHaveLength(1);
  await expectWhole(db);

  // As exporters from before left them, the second one without the song's id.
  for (const id of ['made-up-1', 'made-up-2']) await db.changeOriginal(id, (now) => ({ ...now!, modifiedOn: undefined, ...(id === 'made-up-2' && { manifest: { ...now!.manifest, song: undefined } }) }));
  const older = press(3, { db });
  await older.sent;
  await older.received;
  expect([older.lookUps(), older.data('begin').length, older.last().here]).toEqual([['song-made-up-2', 'song-made-up-1'], 0, 3]);
  const last = press(3, { db });
  await last.sent;
  await last.received;
  expect(last.site.calls).toHaveLength(1);
});

test('new songs go before those that only have to be looked up again, and one that lacks parts gets them', async () => {
  const db = newTab();
  await comeBefore(db, [1, 2, 3], () => ({}));
  await db.changeOriginal('made-up-3', (now) => ({ ...now!, done: 'project', modifiedOn: changedAt(3) }));
  const run = press(5, { db });
  expect(await run.sent).toMatchObject({ came: 5, stopped: null, failed: [] });
  await run.received;
  expect(run.lookUps()).toEqual([4, 5, 1, 2, 3].map((n) => `song-made-up-${n}`));
  expect(run.data('begin').map((d) => `${d.revisionId} ${d.part}`)).toEqual(['made-up-4 project', 'made-up-5 project', 'made-up-4 renders', 'made-up-5 renders', 'made-up-3 renders']);
  const { calls } = run.site;
  const api = calls.filter((c) => c.path.startsWith('/api/'));
  api.slice(1).forEach((c, i) => expect(c.at - api[i]!.at).toBeGreaterThanOrEqual(1200));
  const { fraction } = run.states.reduce((a, b) => { expect(b.fraction).toBeGreaterThanOrEqual(a.fraction); return b; });
  expect([fraction <= 1, run.last().here]).toEqual([true, 3]);
});

test('a song that can\'t be looked up is named while the others come, and three in a row or two refused sign-ins end it', async () => {
  const one = press(3, { reply: (path) => (path.endsWith('/song-made-up-2') ? { status: 404 } : undefined) });
  expect(await one.sent).toEqual({ came: 2, stopped: null, failed: [{ revisionId: 'song-made-up-2', title: 'Tune 2', reason: expect.stringContaining('didn\'t find this song') }] });
  await one.received;
  expect(one.last().songs.map((s) => [s.state, !!s.reason])).toEqual([['ready', false], ['failed', true], ['ready', false]]);
  fake = new FakeDb();
  vi.stubGlobal('indexedDB', fake.factory());
  const none = press(6, { reply: (path) => (path.includes('/songs/') ? { status: 404 } : undefined) });
  expect(await none.sent).toMatchObject({ came: 0, stopped: expect.stringContaining('Three songs in a row') });
  expect([none.lookUps().length, await none.received]).toEqual([3, expect.stringContaining('Three songs in a row')]);
  const out = press(6, { reply: (path) => (path.includes('/songs/') ? { status: 401 } : undefined) });
  expect(await out.sent).toEqual({ came: 0, stopped: expect.stringContaining('did not accept your sign-in'), failed: [] });
  expect(new Set(out.lookUps()).size).toBe(2);
});

test('a deleted song stays away, also when only its version is known', async () => {
  const kept = new Map([['openlab:deleted', '["made-up-2"]']]);
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) });
  const run = press(3);
  expect([await run.sent, await run.received]).toEqual([{ came: 2, stopped: null, failed: [] }, null]);
  expect([run.data('begin').some((d) => d.revisionId === 'made-up-2'), run.last().songs.map((s) => s.title)]).toEqual([false, ['Tune 1', 'Tune 3']]);
});

test('an older studio gets all songs at once when all are looked up, and hears until then that this tab is at work', async () => {
  // A second passes while the songs are looked up.
  const run: ReturnType<typeof press> = press(3, { oldStudio: true, reply: (path) => { if (path.endsWith('/song-made-up-2')) run.t.openlab.tick(); return undefined; } });
  expect([await run.sent, await run.received]).toEqual([{ came: 3, stopped: null, failed: [] }, null]);
  expect([run.data('list').length, run.data('library').length, run.data('busy').length > 0]).toEqual([0, 1, true]);
  expect(run.data('library')[0]!.songs).toHaveLength(3);
  await expectWhole(run.db);
});

const list = { type: 'list', songs: upTo(3).map((n) => ({ id: `song-made-up-${n}`, title: `Tune ${n}`, modifiedOn: changedAt(n) })) };
const seen = (n: number, revisionId = `made-up-${n}`) => ({ type: 'library', songs: [{ id: `song-made-up-${n}`, revisionId, title: 'x' }] });
test.each<[string, object[], object[]]>([
  ['a list that is none', [{ ...list, songs: 'x' }], []], ['an empty list', [{ ...list, songs: [] }], []], ['an odd id', [{ ...list, songs: [{ ...list.songs[0], id: '../me' }] }], []],
  ['a date that is no text', [{ ...list, songs: [{ ...list.songs[0], modifiedOn: 5 }] }], []], ['a song twice', [{ ...list, songs: [list.songs[0], list.songs[0]] }], []],
  ['a second list', [list, list], []], ['a version before the answer', [list, seen(1)], []], ['a song that wasn\'t listed', [list], [seen(4)]],
  ['a song that was looked up before', [list], [seen(1), seen(1, 'made-up-7')]], ['one version for two songs', [list], [seen(1), seen(2, 'made-up-1')]],
])('OpenLabanda.Studio refuses %s among songs that aren\'t looked up yet', async (_, messages, later) => {
  const t = twoTabs();
  const over = receiveLibrary(t.openlab.self as unknown as Window, newTab(), deps, () => {}, new AbortController().signal);
  for (const m of messages) t.openlab.hear(t.bandlabHandle, BANDLAB, { openlab: 1, ...m });
  if (later.length) await vi.waitFor(() => expect(t.log.some(({ data }) => data.type === 'known')).toBe(true));
  for (const m of later) t.openlab.hear(t.bandlabHandle, BANDLAB, { openlab: 1, ...m });
  expect(await over).toMatch(/doesn't understand/);
  expect(t.openlab.isQuiet()).toBe(true);
});
