/** A whole library of made-up songs on its way from BandLab's tab: the exporter's queue and the studio's receiver, together. */
import { createHash } from 'node:crypto';
import { afterAll, beforeEach, expect, test, vi } from 'vitest';
import { exportLibrary, exportSong, tabSink } from '../exporter/core.js';
import { effectForBandlab, resolveParams } from '../src/effects/registry.ts';
import { type BandlabExport, importBandlab } from '../src/import/bandlab/import.ts';
import { finishImport } from '../src/import/finish.ts';
import { type LibraryState, receiveLibrary } from '../src/import/library.ts';
import { matchImported } from '../src/instruments/registry.ts';
import type { Project } from '../src/model/types.ts';
import { ProjectDb } from '../src/storage/db.ts';
import { FakeDb } from './fixtures/fake-db.ts';
import { midiFile, wavFile } from './fixtures/make-song.ts';
import { deps as standIns } from './fixtures/stand-ins.ts';
import { OPENLAB, twoTabs } from './fixtures/two-tabs.ts';

const deps = { ...standIns, effectForBandlab, resolveParams, matchImported };
const BANDLAB = 'https://www.bandlab.com';
const HEADERS = { Authorization: 'Bearer x', 'Accept-Language': 'en', 'X-Client-Id': 'web', 'X-Client-Version': '1' };
const sound = (pitch: number) => wavFile([Float32Array.from({ length: 22050 }, (_, i) => Math.sin((i * pitch) / 100) * 0.3 * Math.sin(i / 3000) ** 2)]);

const SONGS = [1, 2, 3].map((n) => ({ revisionId: `made-up-${n}`, title: `Tune ${n}` }));
const revision = (id: string) => {
  const n = Number(id.at(-1));
  return {
    id, song: { name: `Tune ${n}` }, metronome: { bpm: 90 + n, signature: { notesCount: 4, noteValue: 4 } }, volume: 0.9, key: 'C# minor',
    mastering: { preset: 'cdMaster', intensity: 60 }, mixdown: { id: `mix-${n}`, file: `https://cdn.test/${id}/mix.wav` },
    samples: [{ id: `take-${n}`, name: 'Take', audioUrlWav: `https://cdn.test/${id}/take.wav` }, { id: `notes-${n}`, name: 'Notes', isMidi: true, midiUrl: `https://cdn.test/${id}/notes.mid` }],
    auxChannels: [{ id: 'aux1', preset: 'sharedReverb', returnLevel: 0.8 }],
    tracks: [
      { id: 'vox', name: 'Vox', type: 'voice', volume: 0.7, pan: -0.2 * n, auxSends: [{ id: 'aux1', sendLevel: 0.3 }], effects: [{ slug: 'compressor', params: { threshold: -20, ratio: 3 } }],
        regions: [{ sampleId: `take-${n}`, startPosition: 0, endPosition: 0.4, fadeIn: 0.02 }, { sampleId: `take-${n}`, startPosition: 0.5, endPosition: 0.9, gain: 0.8 }] },
      { id: 'keys', name: 'Keys', type: 'piano', volume: 0.6, regions: [{ sampleId: `notes-${n}`, startPosition: 0, endPosition: 0.6 }] },
    ],
  };
};

type Reply = { status: number; headers?: Record<string, string> } | undefined;
/** A pretend BandLab that never gets on the network. Time is counted, not waited for. */
function bandlab(answer: (path: string, method: string) => Reply = () => undefined) {
  const calls: { method: string; path: string; at: number }[] = [];
  let time = 0;
  let signIns = 0;
  let isGone = false;
  const site = {
    calls, answer,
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
        if (odd) return new Response(null, odd);
        const id = /made-up-\d/.exec(path)![0];
        const track = /tracks\/(\w+)/.exec(path)?.[1];
        if (track) return Response.json(method === 'GET' && polls % 2 ? { url: `https://cdn.test/${id}/${track}-render.wav` } : {});
        if (path.includes('download-options')) return new Response(null, { status: 404 });
        if (path.startsWith('/api/')) return Response.json(revision(id));
        const n = Number(id.at(-1));
        return new Response((path.endsWith('.mid') ? midiFile([{ beat: 0, beats: 0.5, pitch: 60 + n, velocity: 0.8 }], 90 + n) : sound(n + path.length)) as BodyInit);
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
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterAll(() => vi.unstubAllGlobals());

/** Both tabs at work. `skipped` weren't ticked. */
function transfer(site: ReturnType<typeof bandlab>, { songs = SONGS, skipped = [] as string[], db = newTab(), estimate = undefined as StorageEstimate | undefined } = {}) {
  const t = twoTabs();
  const job = new AbortController();
  const stop = new AbortController();
  const states: LibraryState[] = [];
  const have: { songs: object; free: number | null }[] = [];
  const steps: { fraction: number; song: string; text: string }[] = [];
  const sink = tabSink(t.bandlab.self, t.openlabHandle, `${OPENLAB}/studio/`, job, undefined, () => 0);
  if (estimate) Object.assign(t.openlab.self, { navigator: { storage: { estimate: async () => estimate } } });
  const received = receiveLibrary(t.openlab.self as unknown as Window, db, deps, (s) => states.push(s), stop.signal);
  const sent = exportLibrary({ songs, skipped, sink, signal: job.signal, onHave: (h) => have.push(h), onProgress: (p) => steps.push(p), ...site.settings });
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

test('three songs come over in two rounds, slowly, and equal the import of each alone', async () => {
  const site = bandlab();
  const run = transfer(site, { estimate: { quota: 5e9, usage: 1e9 }, skipped: ['made-up-9'] });
  run.t.onPost((data) => {
    // Written before it is confirmed.
    if (data.type === 'got') expect([...fake.stores.get('assets')!.keys()].join()).toContain((data.path as string).replace(/[/.]/g, '-'));
  });
  expect(await run.sent).toEqual({ came: 3, stopped: null, failed: [] });
  expect(await run.received).toBeNull();
  expect(run.have).toMatchObject([{ songs: {}, free: 4e9 }]);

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
  await expect(run.sent).rejects.toThrow('stopped in OpenLabanda');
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
  const out = bandlab((path) => (path.endsWith('/revisions/made-up-2') ? { status: 401 } : undefined));
  expect(await transfer(out).sent).toEqual({ came: 1, stopped: expect.stringContaining('did not accept your sign-in'), failed: [] });
});

test('a song that can\'t be read is named and left out, and three in a row end the queue', async () => {
  const site = bandlab((path) => (path.includes('/revisions/made-up-2') ? { status: 404 } : undefined));
  const run = transfer(site);
  const failed = [{ title: 'Tune 2', reason: 'BandLab didn\'t find this project, or your account can\'t open it.' }];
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
  await expect(run.sent).rejects.toThrow('no room left for songs in this browser. Free up disk space');
  expect(await run.received).toContain('no room left');
  expect(run.types()).toContain('full');
  fake.full = false;
  const db = newTab();
  const again = transfer(site, { db });
  await again.sent;
  expect(await again.received).toBeNull();
  await expectAll(db);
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

  const original = (await db.originals())[2]!;
  vi.stubGlobal('navigator', { locks: { request: async (_: string, work: () => unknown) => work(), query: async () => ({ held: [{ name: `openlab-song-${ids[2]}`, clientId: 'x' }], pending: [] }) } });
  try { expect(await db.isUntouched(original)).toBe(false); } finally { vi.stubGlobal('navigator', undefined); }
  expect(await db.isUntouched(original)).toBe(true);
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
  for (const id of [one!, two!]) await db.delete(id);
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

test('a database of version 2 gets a place for originals and loses nothing', async () => {
  for (const name of ['info', 'projects', 'assets', 'takes', 'pieces']) fake.createObjectStore(name);
  fake.version = 2;
  fake.stores.get('info')!.set('a', { id: 'a', name: 'Old', savedAt: 5, of: null, label: '', assets: ['x'] });
  fake.stores.get('projects')!.set('a', { id: 'a', name: 'Old', assets: {}, tracks: [] });
  fake.stores.get('assets')!.set('x', new Blob(['x']));
  fake.stores.get('takes')!.set('t', { id: 't' });
  const db = newTab();
  expect(await db.originals()).toEqual([]);
  await db.collect();
  expect([fake.version, await db.list(), await (await db.asset('x'))!.text(), fake.stores.get('takes')!.size]).toEqual([3, [{ id: 'a', name: 'Old', savedAt: 5 }], 'x', 1]);
  await transfer(bandlab(), { db }).received;
  expect((await db.list()).length).toBe(4);
});

const library = { type: 'library', songs: SONGS, skipped: [] };
const begin = { type: 'begin', revisionId: 'made-up-1', part: 'project', manifest: {}, revision: {}, total: 3 };
const file = { type: 'file', path: 'samples/a.wav', blob: new Blob(['x']) };
test.each<[string, object[]]>([
  ['songs that are no list', [{ ...library, songs: {} }]], ['no songs', [{ ...library, songs: [] }]], ['a song without a title', [{ ...library, songs: [{ revisionId: 'made-up-1' }] }]],
  ['an odd id', [{ ...library, songs: [{ revisionId: '../../me', title: 'x' }] }]], ['a song twice', [{ ...library, songs: [SONGS[0]!, SONGS[0]!] }]], ['odd skipped ones', [{ ...library, skipped: [5] }]],
  ['the list twice', [library, library]], ['a start before the list', [begin]], ['a song that isn\'t in the list', [library, { ...begin, revisionId: 'made-up-7' }]],
  ['an unknown part', [library, { ...begin, part: 'all' }]], ['a start without a project', [library, { ...begin, revision: null }]],
  ['a file before a start', [library, file]], ['an odd path', [library, begin, { ...file, path: 'samples/../a.wav' }]], ['a render in the first round', [library, begin, { ...file, path: 'renders/a.wav' }]],
  ['a clip in the second', [library, { ...begin, part: 'renders' }, file]], ['a file that is none', [library, begin, { ...file, blob: 'x' }]], ['a file twice', [library, begin, file, file]],
  ['an end before a start', [library, { type: 'end', problems: [], files: {} }]], ['an end without files', [library, begin, { type: 'end', problems: [], files: null }]],
  ['an end of everything before the list', [{ type: 'library-end', stopped: null, failed: [] }]], ['an odd end of everything', [library, { type: 'library-end', stopped: 5, failed: [] }]],
  ['odd failures', [library, { type: 'library-end', stopped: null, failed: ['x'] }]],
])('OpenLabanda refuses %s', async (_, messages) => {
  const t = twoTabs();
  const over = receiveLibrary(t.openlab.self as unknown as Window, newTab(), deps, () => {}, new AbortController().signal);
  for (const m of messages) t.openlab.hear(t.bandlabHandle, BANDLAB, { openlab: 1, ...m });
  expect(await over).toContain('doesn\'t understand');
  expect(t.log.some(({ data }) => data.type === 'cancel')).toBe(true);
  expect(t.openlab.isQuiet()).toBe(true);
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
