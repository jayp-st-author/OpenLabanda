import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 as nodeCrc32 } from 'node:zlib';
import { unzipSync } from 'fflate';
import { afterEach, expect, test, vi } from 'vitest';
import { bundle } from '../exporter/bundle.mjs';
import { crc32, createTimers, createZip, exportSong, libraryPace, listSongs, revisionIdFrom, signIn, tabSink, userIdFrom, watchHeaders, withoutSecrets, zipSink } from '../exporter/core.js';
import { openPanel } from '../exporter/panel.js';
import { importBandlab } from '../src/import/bandlab/import.ts';
import { setTempo } from '../src/model/ops.ts';
import { readBundle, writeBundle } from '../src/storage/bundle.ts';
import { receiveLibrary } from '../src/import/library.ts';
import { awaitHello, BANDLAB, receiveBandlab } from '../src/import/receive.ts';
import { ProjectDb } from '../src/storage/db.ts';
import { FakeDb } from './fixtures/fake-db.ts';
import { midiFile, wavFile } from './fixtures/make-song.ts';
import { deps } from './fixtures/stand-ins.ts';
import { OPENLAB, twoTabs } from './fixtures/two-tabs.ts';

const SECRET = 'Bearer eyJhbGciOi.c2VjcmV0.signature-part';
const HEADERS = { Authorization: SECRET, 'Accept-Language': 'en-GB', 'X-Client-Id': 'BandLab-Web', 'X-Client-Version': '10.1.2' };
const wav = wavFile([Float32Array.from({ length: 4410 }, (_, i) => Math.sin(i / 10) / 2)]);
const m4a = Uint8Array.from([0, 0, 0, 24, ...new TextEncoder().encode('ftypM4A '), 1, 2, 3]);
const mid = midiFile([{ beat: 0, beats: 1, pitch: 60, velocity: 1 }], 90);

interface Call { method: string; path: string; headers: IncomingHttpHeaders; at: number }
type Answer = { status?: number; json?: unknown; body?: Uint8Array; headers?: Record<string, string> } | undefined;

let cleanUp: (() => void)[] = [];
afterEach(() => { for (const f of cleanUp) f(); cleanUp = []; });

/** A pretend BandLab. Time is counted, not waited for. `answer` may override any reply. */
async function mock(answer: (call: Call, nth: number) => Answer = () => undefined) {
  const calls: Call[] = [];
  let time = 0;
  let open = 0;
  let overlapped = false;
  let url = '';
  const revision = () => ({
    id: 'rev-000001', song: { name: 'Tune: "7/8"' }, metronome: { bpm: 90, signature: { notesCount: 4, noteValue: 4 } }, accessToken: 'secret-1',
    mixdown: { id: 'mix-1', status: 'Ready', file: `${url}/cdn/mix.wav?X-Amz-Signature=secret-2` }, mastering: { drySampleId: 'dry' },
    samples: [
      { id: 's-audio', name: 'Take', status: 'Ready', isMidi: false, audioUrlWav: `${url}/cdn/a.wav?sig=secret-3` }, { id: 's-static', name: 'Static', status: 'Ready', isMidi: false },
      { id: 's-midi', name: 'Notes', status: 'Ready', isMidi: true }, { id: 'nothing', status: 'Empty' }, { id: 'dry', name: 'Dry mix', status: 'Ready' },
    ],
    tracks: [
      { id: 't1', name: 'Vox', type: 'voice', regions: [{ sampleId: 's-audio', startPosition: 0, endPosition: 0.1 }, { sampleId: 's-static', startPosition: 1, endPosition: 2 }] },
      { id: 't2', name: 'Keys', type: 'piano', regions: [{ sampleId: 's-midi', startPosition: 0, endPosition: 1 }] },
      { id: 't3', name: 'Empty one', type: 'voice', regions: [] },
    ],
  });
  const server = createServer(async (req, res) => {
    overlapped ||= ++open > 1;
    const call: Call = { method: req.method!, path: req.url!, headers: req.headers, at: time };
    const nth = calls.filter((c) => c.path === call.path && c.method === call.method).length;
    calls.push(call);
    const { pathname } = new URL(req.url!, url);
    const reply = answer(call, nth) ?? (
      pathname === '/api/v1.3/revisions/rev-000001' ? { json: revision() }
        : pathname === '/api/v1.3/revisions/rev-000001/download-options/wav-44100-16bit' ? { status: 404 }
        : pathname.includes('/download-options/') ? { json: call.method === 'GET' && nth > 0 ? { url: `${url}/cdn/render.wav?token=secret-4` } : { status: 'Processing' } }
          : pathname.endsWith('.mid') ? { body: mid } : pathname.endsWith('.m4a') ? { body: m4a } : pathname.startsWith('/cdn/') ? { body: wav } : { status: 404 });
    // Hold the connection briefly, so requests sent side by side would be seen.
    await new Promise((r) => setTimeout(r, 2));
    open--;
    res.writeHead(reply.status ?? 200, reply.headers);
    res.end(reply.json ? JSON.stringify(reply.json) : reply.body ?? 'no');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanUp.push(() => { server.closeAllConnections(); server.close(); });
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const parts: Uint8Array<ArrayBuffer>[] = [];
  const settings = {
    base: `${url}/api/v1.3`, staticBase: url, now: () => time,
    sleep: async (ms: number, signal: AbortSignal) => { signal.throwIfAborted(); time += ms; },
  };
  return {
    url, calls, settings, isPaced: () => !overlapped,
    api: () => calls.filter((c) => c.path.startsWith('/api/')),
    zip: () => new Blob(parts),
    run: (more = {}) => exportSong({ revisionId: 'rev-000001', sink: zipSink((b) => parts.push(b as Uint8Array<ArrayBuffer>)), getHeaders: async () => HEADERS, ...settings, ...more }),
    async read() {
      const files = unzipSync(new Uint8Array(await new Blob(parts).arrayBuffer()));
      const json = (name: string) => JSON.parse(new TextDecoder().decode(files[name]));
      return { files, manifest: json('manifest.json'), revision: json('revision.json') };
    },
  };
}

test.each([
  ['https://www.bandlab.com/studio?id=abc-123_x', 'abc-123_x'], ['https://www.bandlab.com/mix-editor?x=1&id=abc-123', 'abc-123'],
  ['bandlab.com/studio?id=abc-123', 'abc-123'], ['https://bandlab.com/revision/abc-123/', 'abc-123'], ['https://www.bandlab.com/revision/abc-123?a=b', 'abc-123'],
  ['https://www.bandlab.com/track/song-99?revId=abc-123', 'abc-123'], ['https://www.bandlab.com/track/song-99', null], ['https://www.bandlab.com/studio', null],
  ['https://example.com/studio?id=abc-123', null], ['https://www.bandlab.com/studio?id=../../me', null], ['', null],
])('project id in %s', (link, id) => expect(revisionIdFrom(link)).toBe(id));

test('saves a whole song, slowly, one request at a time, and OpenLabanda.Studio opens it', async () => {
  const site = await mock();
  const steps: number[] = [];
  const { problems } = await site.run({ onProgress: (p: { done: number; total: number }) => steps.push(p.done / p.total) });
  expect(problems).toEqual([]);
  const { files, manifest } = await site.read();
  expect(manifest).toMatchObject({
    format: 'openlab-bandlab-export', version: 2, revisionId: 'rev-000001', title: 'Tune: "7/8"', problems: [],
    files: { samples: { 's-audio': 'samples/s-audio.wav', 's-static': 'samples/s-static.m4a', 's-midi': 'samples/s-midi.mid' }, renders: { t1: 'renders/t1.wav', t2: 'renders/t2.wav' }, mixdown: 'mixdown.wav' },
  });
  expect(files['renders/t1.wav']).toEqual(wav);
  expect(files['samples/s-midi.mid']).toEqual(mid);

  const api = site.api();
  expect(api.map((c) => c.method)).toEqual(['GET', 'POST', 'POST', 'GET', 'GET', 'POST', 'GET', 'GET']);
  expect(api[1]!.path).toBe('/api/v1.3/revisions/rev-000001/download-options/wav-44100-16bit');
  expect(api[2]!.path).toBe('/api/v1.3/revisions/rev-000001/tracks/t1/download-options/wav-44100-16bit');
  for (const c of api) expect(c.headers).toMatchObject({ 'x-client-id': 'BandLab-Web', 'accept-language': 'en-GB', 'x-client-version': '10.1.2', authorization: SECRET });
  api.slice(1).forEach((c, i) => expect(c.at - api[i]!.at).toBeGreaterThanOrEqual(1200));
  expect(api[3]!.at - api[2]!.at).toBe(3000);
  expect(site.isPaced()).toBe(true);
  expect(steps).toEqual([...steps].sort((a, b) => a - b));

  const { project } = await importBandlab(site.zip(), deps);
  expect(project.tracks.map((t) => [t.name, t.playback, t.regions.length])).toEqual([['Vox', 'editable', 2], ['Keys', 'exact', 1], ['Empty one', 'editable', 0]]);
});

test('pad sounds and spare patterns survive an export and a project save without adding clips', async () => {
  const layer = { sampleId: 'pad', pitch: 40, startTime: 0.02, endTime: 0.08, pan: -0.4, volume: 0.5, pitchShift: -12, launchMode: 1 };
  const region = { sampleId: 'notes', startPosition: 0, endPosition: 1 };
  const site = await mock(({ path }) => path.endsWith('?edit=true') ? { json: {
    id: 'rev-000001', metronome: { bpm: 90 }, samples: [{ id: 'notes', isMidi: true }, { id: 'extra', isMidi: true }],
    samplerKits: { samples: [{ id: 'pad', file: `${site.url}/cdn/pad.wav` }, { id: 'unused', file: `${site.url}/cdn/unused.wav` }] },
    tracks: [
      { id: 't1', type: 'sampler', samplerKit: { kit: { layers: [layer, { ...layer, pitch: 60, launchMode: 0 }] } }, regions: [region] },
      { id: 't2', type: 'drum-machine', patterns: [{ sampleId: 'notes' }, { sampleId: 'extra' }], regions: [region] },
    ],
  } } : undefined);
  expect((await site.run()).problems).toEqual([]);
  expect(site.calls.filter((c) => c.path === '/cdn/pad.wav')).toHaveLength(1);
  expect(site.calls.some((c) => c.path.includes('unused'))).toBe(false);
  const { project, assets } = await importBandlab(site.zip(), deps);
  const saved = await readBundle(await writeBundle(project, async (id) => assets.get(id)));
  const [sampler, drums] = saved.project.tracks;
  expect(sampler!.instrument).toMatchObject({ id: 'sampler', pads: [
    { pitch: 40, gain: 0.5, pan: -0.4, tune: -12, offset: 0.02, length: 0.06, oneShot: false }, { pitch: 60, oneShot: true },
  ] });
  const pads = sampler!.instrument!.pads!;
  expect(pads[0]!.assetId).toBe(pads[1]!.assetId);
  expect(new Uint8Array(await saved.assets.get(pads[0]!.assetId)!.arrayBuffer())).toEqual(wav);
  expect(drums!.regions).toHaveLength(1);
  expect(drums!.sparePatterns).toMatchObject([{ name: 'BandLab pattern 2', duration: 8 / 3, notes: [{ pitch: 60 }] }]);
  expect(setTempo(saved.project, 180).tracks[1]!.sparePatterns![0]!.duration).toBe(4 / 3);
  expect(saved.project.origin!.notes.filter((n) => n.level === 'missing')).toEqual([]);
});

test('takes the lossless mix when BandLab has one, and its compressed file when that goes wrong', async () => {
  const mixPath = '/revisions/rev-000001/download-options/';
  const mixCalls = (site: Awaited<ReturnType<typeof mock>>) => site.calls.filter((c) => c.path.includes(mixPath));
  const lossless = await mock((c, nth) => (c.path.includes(mixPath) ? { json: c.method === 'GET' && nth > 0 ? { url: `${lossless.url}/cdn/lossless.wav` } : {} } : undefined));
  expect((await lossless.run()).problems).toEqual([]);
  expect(lossless.calls.some((c) => c.path === '/cdn/lossless.wav')).toBe(true);
  expect(lossless.calls.some((c) => c.path.startsWith('/cdn/mix.wav'))).toBe(false);

  // Each kind of refusal costs one call and no question to the user.
  for (const status of [400, 401, 403, 429]) {
    const site = await mock((c) => (c.path.includes(mixPath) ? { status } : undefined));
    let asked = 0;
    const { problems } = await site.run({ getHeaders: async () => { asked++; return HEADERS; } });
    expect(problems).toEqual([]);
    expect([mixCalls(site).length, asked]).toEqual([1, 1]);
    expect((await site.read()).manifest.files.mixdown).toBe('mixdown.wav');
  }
  // One that never gets ready is given up after two minutes.
  const never = await mock((c) => (c.path.includes(mixPath) ? { json: {} } : undefined));
  expect((await never.run()).problems).toEqual([]);
  expect(mixCalls(never).at(-1)!.at - mixCalls(never)[0]!.at).toBeLessThanOrEqual(120_000);
});

/** Enough of a page for `watchHeaders`: its own fetch and XMLHttpRequest. */
function page() {
  const sent: string[] = [];
  class Request {
    open(_method: string, url: string) { sent.push(url); }
    setRequestHeader(_name: string, _value: string) {}
  }
  const win = { location: new URL('https://www.bandlab.com/studio?id=rev-000001'), fetch: async (url: string, _init?: unknown) => { sent.push(url); return 'reply'; }, XMLHttpRequest: Request };
  /** A call the way BandLab's page makes it. */
  const call = (url = '/api/v1.3/me', headers: Record<string, string> = HEADERS) => {
    const xhr = new win.XMLHttpRequest();
    xhr.open('GET', url);
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
  };
  return { win, sent, call, original: { fetch: win.fetch, open: Request.prototype.open, set: Request.prototype.setRequestHeader } };
}

test('after a 401 it asks for new headers, uses them for the API only, and never writes them down', async () => {
  const site = await mock((c) => (c.path.startsWith('/api/') && c.headers.authorization !== SECRET ? { status: 401 } : undefined));
  const { win, call } = page();
  const said: string[] = [];
  const { problems } = await site.run({
    onProgress: (p: { text: string }) => said.push(p.text),
    getHeaders: (signal: AbortSignal, again: boolean) => {
      if (!again) return Promise.resolve({ ...HEADERS, Authorization: 'Bearer run-out' });
      const headers = watchHeaders(win, signal);
      call();
      return headers;
    },
  });
  expect(problems).toEqual([]);
  expect(site.api()[0]!.headers.authorization).toBe('Bearer run-out');
  expect(site.api().slice(1).every((c) => c.headers.authorization === SECRET)).toBe(true);
  const rest = site.calls.filter((c) => !c.path.startsWith('/api/'));
  expect(rest.some((c) => c.headers.authorization || c.headers['x-client-version'])).toBe(false);
  expect(said).toContain('Checking your BandLab sign-in again');
  expect(said.join()).not.toMatch(/click/i);
  const { files } = await site.read();
  const everything = Object.values(files).map((f) => Buffer.from(f).toString('latin1')).join('') + said.join();
  for (const secret of ['Bearer', 'c2VjcmV0', '10.1.2', 'secret-', 'X-Amz-Signature', 'sig=']) expect(everything).not.toContain(secret);
});

test('watching the page: only complete calls to its own API, passed on unchanged, and everything is put back', async () => {
  const { win, sent, call, original } = page();
  const isRestored = () => win.fetch === original.fetch && win.XMLHttpRequest.prototype.open === original.open && win.XMLHttpRequest.prototype.setRequestHeader === original.set;
  const headers = watchHeaders(win, new AbortController().signal);
  expect(await win.fetch('https://ads.example.com/api/x', { headers: { ...HEADERS, Authorization: 'wrong' } })).toBe('reply');
  call('https://static.bandlab.com/api/x', { ...HEADERS, Authorization: 'wrong' });
  const { 'X-Client-Version': _, ...incomplete } = HEADERS;
  call('/api/v1.3/public', { ...incomplete, Authorization: 'wrong' });
  expect(isRestored()).toBe(false);
  call('/api/v1.3/me', { ...HEADERS, 'X-Other': 'not copied' });
  expect(await headers).toEqual(HEADERS);
  expect(sent).toEqual(['https://ads.example.com/api/x', 'https://static.bandlab.com/api/x', '/api/v1.3/public', '/api/v1.3/me']);
  expect(isRestored()).toBe(true);

  const byFetch = watchHeaders(win, new AbortController().signal);
  await win.fetch('/api/v1.3/me', { headers: HEADERS });
  expect(await byFetch).toEqual(HEADERS);

  const stop = new AbortController();
  const stopped = watchHeaders(win, stop.signal);
  stop.abort();
  await expect(stopped).rejects.toThrow();
  expect(isRestored()).toBe(true);
});

test('waits when BandLab asks for fewer requests', async () => {
  const site = await mock((c, nth) => (c.path.includes('/tracks/t1/') && c.method === 'POST' && nth === 0 ? { status: 429, headers: { 'Retry-After': '20' } } : undefined));
  expect((await site.run()).problems).toEqual([]);
  const posts = site.api().filter((c) => c.method === 'POST' && c.path.includes('/tracks/t1/'));
  expect(posts[1]!.at - posts[0]!.at).toBeGreaterThanOrEqual(20_000);
});

test('stops when it keeps being asked, and keeps what it has', async () => {
  const site = await mock((c) => (c.path.includes('/tracks/') ? { status: 429 } : undefined));
  const { problems } = await site.run();
  expect(problems).toEqual([expect.stringContaining('asked for fewer requests')]);
  expect(site.api()).toHaveLength(5);
  const { project } = await importBandlab(site.zip(), deps);
  expect(project.tracks[0]).toMatchObject({ playback: 'editable', regions: [{}, {}] });
});

test('a failing track, a lost request, a slow track and a missing clip don\'t stop the rest', async () => {
  const slow = await mock((c, nth) => {
    if (c.path.includes('/tracks/t1/')) return { json: {} };
    if (c.path.includes('/tracks/t2/') && c.method === 'GET' && nth === 0) return { status: 500 };
    return c.path.includes('s-static') ? { status: 403 } : undefined;
  });
  expect((await slow.run()).problems).toEqual([
    'The clip \'Static\' could not be saved: BandLab answered with error 403.', 'The track \'Vox\' could not be saved: BandLab did not finish it within 10 minutes.',
  ]);
  const t2 = slow.api().filter((c) => c.path.includes('/t2/')).map((c) => c.method);
  expect(t2).toEqual(['POST', 'GET', 'POST', 'GET']);
  const t1 = slow.api().filter((c) => c.path.includes('/t1/'));
  expect(t1.at(-1)!.at - t1[0]!.at).toBeLessThanOrEqual(600_000);
  expect((await slow.read()).manifest.files.renders).toEqual({ t2: 'renders/t2.wav' });

  const failing = await mock((c) => (c.path.includes('/tracks/t1/') ? { status: 500 } : undefined));
  expect((await failing.run()).problems).toEqual(['The track \'Vox\' could not be saved: BandLab answered with error 500.']);
  expect(failing.api().filter((c) => c.path.includes('/t1/'))).toHaveLength(3);
});

test.each([
  ['GET', 403, ['POST', 'GET']], ['GET', 404, ['POST', 'GET']], ['GET', 500, ['POST', 'GET', 'POST', 'GET', 'POST', 'GET']],
  ['POST', 403, ['POST']], ['POST', 404, ['POST']],
])('a track whose %s always fails with %i is given up soon', async (method, status, calls) => {
  const site = await mock((c) => (c.path.includes('/tracks/t1/') && c.method === method ? { status } : undefined));
  expect((await site.run()).problems).toEqual([`The track 'Vox' could not be saved: BandLab answered with error ${status}.`]);
  expect(site.api().filter((c) => c.path.includes('/t1/')).map((c) => c.method)).toEqual(calls);
  expect((await site.read()).manifest.files.renders).toEqual({ t2: 'renders/t2.wav' });
});

test('after three failed tracks in a row it stops asking, and says so once', async () => {
  const song = (refused: number[]) => mock((c) => {
    if (c.path.includes('/revisions/rev-000001?')) {
      return { json: { id: 'rev-000001', tracks: Array.from({ length: 8 }, (_, i) => ({ id: `n${i}`, name: `N${i}`, regions: [{ startPosition: 0, endPosition: 1 }] })) } };
    }
    return refused.some((i) => c.path.includes(`/tracks/n${i}/`)) ? { status: 403 } : undefined;
  });
  const asked = (site: Awaited<ReturnType<typeof mock>>) => new Set(site.api().flatMap((c) => /tracks\/(n\d)/.exec(c.path)?.[1] ?? [])).size;
  const all = await song([0, 1, 2, 3, 4, 5, 6, 7]);
  const { problems } = await all.run();
  expect(problems).toHaveLength(4);
  expect(problems[3]).toBe('Three tracks in a row could not be saved, so the export did not ask for the other 5.');
  expect(asked(all)).toBe(3);
  const some = await song([0, 1, 3, 4, 6, 7]);
  expect((await some.run()).problems).toHaveLength(6);
  expect(asked(some)).toBe(8);
  const last = await song([5, 6, 7]);
  expect((await last.run()).problems).toHaveLength(3);
});

test.each([['seconds', () => '3600'], ['a date', () => new Date(3_600_000).toUTCString()]])('stops when BandLab asks for a long pause, given as %s', async (_, after) => {
  const busy = { status: 429, headers: { 'Retry-After': after() } };
  const site = await mock((c) => (c.path.includes('/tracks/') ? busy : undefined));
  const { problems } = await site.run();
  expect(problems).toEqual([expect.stringMatching(/asked for a pause of (59|60) minutes, so the export stopped there/)]);
  expect(site.api().filter((c) => c.path.includes('/tracks/'))).toHaveLength(1);
  await expect((await mock(() => busy)).run()).rejects.toThrow('asked for a pause of');
});

test('cancel ends it at once, also while waiting', async () => {
  const stop = new AbortController();
  const site = await mock((c) => { if (c.path.includes('/tracks/')) stop.abort(); return undefined; });
  await expect(site.run({ signal: stop.signal })).rejects.toThrow();
  const { length } = site.calls;
  await new Promise((r) => setTimeout(r, 30));
  expect(site.calls).toHaveLength(length);
  expect(site.calls.at(-1)!.method).toBe('POST');

  const later = new AbortController();
  const real = await mock();
  setTimeout(() => later.abort(), 150);
  await expect(real.run({ signal: later.signal, sleep: undefined, now: undefined })).rejects.toThrow();
});

test('a request without an answer ends after its time limit, by the clock', async () => {
  let time = 0;
  const silent = (_: string, { signal }: RequestInit) => new Promise((_resolve, reject) => { signal!.addEventListener('abort', () => reject(signal!.reason)); });
  const checks = new Set<() => void>();
  const run = (await mock()).run({ fetch: silent, now: () => time, every: (f: () => void) => { checks.add(f); return () => checks.delete(f); } });
  const ended = vi.fn();
  run.catch(ended);
  for (time of [0, 59_999, 60_000]) {
    await new Promise((r) => setTimeout(r));
    expect(ended).not.toHaveBeenCalled();
    for (const f of [...checks]) f();
  }
  await expect(run).rejects.toThrow('there was no answer');
  expect(checks.size).toBe(0);
});

test('a project that can\'t be opened says why', async () => {
  await expect((await mock(() => ({ status: 404 }))).run()).rejects.toThrow('didn\'t find this project');
  await expect((await mock(() => ({ status: 401 }))).run()).rejects.toThrow('did not accept your sign-in');
  await expect((await mock(() => ({ body: wav }))).run()).rejects.toThrow('could not be read');
});

test('removes what could grant access and leaves the music alone', () => {
  const kept = { key: 'C#m', metronome: { signature: { notesCount: 6 } }, author: 'me', lyrics: 'Is it you? token = love', link: 'https://x.test/a.wav', none: null, on: true };
  expect(withoutSecrets(kept)).toEqual(kept);
  expect(withoutSecrets({
    refreshToken: 1, Authorization: 1, deep: [{ sessionId: 1, url: 'https://x.test/a.wav?Expires=1&Signature=q', text: 'see https://x.test/b?sig=abc and eyJhbGciOi.abc.def' }],
  })).toEqual({ deep: [{ url: 'https://x.test/a.wav', text: 'see https://x.test/b and ' }] });
});

test('the ZIP has true checksums, and works beyond 4 GB', async () => {
  const sample = Uint8Array.from({ length: 5000 }, (_, i) => (i * 7919) >>> 3);
  expect(crc32(sample)).toBe(nodeCrc32(sample));
  // Pretend 5 GB came before, and let Python see zeros there.
  const before = 5 * 2 ** 30;
  const parts: Uint8Array[] = [];
  const zip = createZip((b) => parts.push(b), before);
  await zip.add('samples/é 夜.wav', sample);
  await zip.add('b.txt', new TextEncoder().encode('hello'));
  await zip.finish();
  const dir = mkdtempSync(join(tmpdir(), 'openlabanda-zip-'));
  cleanUp.push(() => rmSync(dir, { recursive: true }));
  writeFileSync(join(dir, 'tail.bin'), Buffer.concat(parts));
  writeFileSync(join(dir, 'check.py'), `
import io, json, sys, zipfile
BEFORE = ${before}
class Tail(io.RawIOBase):
    def __init__(self, data): self.data, self.at = data, 0
    def readable(self): return True
    def seekable(self): return True
    def tell(self): return self.at
    def seek(self, n, whence=0):
        self.at = n + (0, self.at, BEFORE + len(self.data))[whence]
        return self.at
    def readinto(self, b):
        assert self.at >= BEFORE, 'read before the first file'
        got = self.data[self.at - BEFORE:self.at - BEFORE + len(b)]
        b[:len(got)] = got
        self.at += len(got)
        return len(got)
z = zipfile.ZipFile(Tail(open(sys.argv[1], 'rb').read()))
print(json.dumps([z.testzip(), z.namelist(), [i.header_offset >= BEFORE for i in z.infolist()], z.read('b.txt').decode()]))
`);
  const python = process.platform === 'win32' ? 'python' : 'python3';
  const { stdout, stderr } = spawnSync(python, ['-I', join(dir, 'check.py'), join(dir, 'tail.bin')], { encoding: 'utf8' });
  expect(stderr).toBe('');
  expect(JSON.parse(stdout)).toEqual([null, ['samples/é 夜.wav', 'b.txt'], [true, true], 'hello']);
});

test('the one-file version is up to date, and the extension asks for little', () => {
  const read = (name: string) => readFileSync(new URL(`../exporter/${name}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  expect(read('openlabanda-exporter.js') === bundle(), 'run: node exporter/bundle.mjs').toBe(true);
  expect(() => new Function(bundle())).not.toThrow();
  expect(bundle()).not.toMatch(/document\.cookie|localStorage|sessionStorage|indexedDB|console\.|innerHTML/);
  const manifest = JSON.parse(read('manifest.json'));
  expect(manifest.permissions).toEqual(['activeTab', 'scripting']);
  expect(manifest.host_permissions).toBeUndefined();
  expect(manifest.content_scripts).toEqual([{ matches: ['https://www.bandlab.com/*'], js: ['quiet.js', 'openlabanda-exporter.js'], world: 'MAIN' }]);
});

const tabs = () => {
  const t = twoTabs();
  return { ...t, receive: (onProgress?: (f: number, t: string) => void) => receiveBandlab(t.openlab.self as unknown as Window, onProgress) };
};

test('sends a song straight to OpenLabanda.Studio\'s tab, one file at a time', async () => {
  const site = await mock();
  const t = tabs();
  const stop = new AbortController();
  const steps: number[] = [];
  const sent = site.run({ sink: tabSink(t.bandlab.self, t.openlabHandle, `${OPENLAB}/studio/`, stop), signal: stop.signal });
  const received = await t.receive((f) => steps.push(f));
  expect((await sent).problems).toEqual([]);

  const order = t.log.map(({ data }) => `${data.type} ${data.path ?? ''}`.trim());
  const paths = ['mixdown.wav', 'samples/s-audio.wav', 'samples/s-static.m4a', 'samples/s-midi.mid', 'renders/t1.wav', 'renders/t2.wav'];
  expect(order).toEqual(['ready', 'begin', ...paths.flatMap((p) => [`file ${p}`, `got ${p}`]), 'end']);
  expect(steps.at(-1)).toBe(1);
  expect(t.bandlab.isQuiet() && t.openlab.isQuiet()).toBe(true);
  expect(JSON.stringify(t.log)).not.toMatch(/Bearer|c2VjcmV0|secret-/);

  // The same song as through a file.
  await site.run();
  const [direct, file] = [await importBandlab(received, deps), await importBandlab(site.zip(), deps)];
  const shape = ({ project }: typeof direct) => [project.name, project.origin!.revisionId, project.origin!.notes.map((n) => n.text), project.tracks.map((x) => [x.name, x.playback, x.regions.length]), Object.values(project.assets).map((a) => [a.name, a.ext, a.duration])];
  expect(shape(direct)).toEqual(shape(file));
  expect(direct.assets.size).toBe(file.assets.size);
});

test('OpenLabanda.Studio listens to nobody but the BandLab tab that opened it', async () => {
  const t = tabs();
  const song = t.receive();
  const begin = { openlab: 1, type: 'begin', manifest: {}, revision: { id: 'evil' } };
  t.openlab.hear({}, 'https://www.bandlab.com', begin);
  t.openlab.hear(t.bandlabHandle, 'https://evil.test', begin);
  t.openlab.hear(t.bandlabHandle, 'https://www.bandlab.com', { ...begin, openlab: undefined });
  t.openlab.hear(t.bandlabHandle, 'https://www.bandlab.com', 'text');
  t.openlab.hear(t.bandlabHandle, 'https://www.bandlab.com', { ...begin, revision: { id: 'good' } });
  t.openlab.hear(t.bandlabHandle, 'https://www.bandlab.com', { openlab: 1, type: 'end', problems: ['a', 5], files: {} });
  expect(await song).toMatchObject({ revision: { id: 'good' }, manifest: { problems: ['a'] } });
});

test.each<[string, unknown]>([
  ['a file before the start', { type: 'file', path: 'mixdown.wav', blob: new Blob(['x']) }], ['an end before the start', { type: 'end', problems: [], files: {} }],
  ['a start without a song', { type: 'begin', manifest: {}, revision: null }],
])('OpenLabanda.Studio refuses %s', async (_, message) => {
  const t = tabs();
  const song = t.receive();
  t.openlab.hear(t.bandlabHandle, 'https://www.bandlab.com', { openlab: 1, ...message as object });
  await expect(song).rejects.toThrow('doesn\'t understand');
  expect(t.log.at(-1)!.data.type).toBe('cancel');
  expect(t.openlab.isQuiet()).toBe(true);
});

test.each(['../x.wav', 'samples/../x.wav', '/mixdown.wav', 'samples/a', 'other/a.wav', 5])('OpenLabanda.Studio refuses the path %s', async (path) => {
  const t = tabs();
  const song = t.receive();
  t.openlab.hear(t.bandlabHandle, 'https://www.bandlab.com', { openlab: 1, type: 'begin', manifest: {}, revision: {} });
  t.openlab.hear(t.bandlabHandle, 'https://www.bandlab.com', { openlab: 1, type: 'file', path, blob: new Blob(['x']) });
  await expect(song).rejects.toThrow('doesn\'t understand');
});

test('either tab notices when the other is gone', async () => {
  await expect(receiveBandlab({ opener: null } as Window)).rejects.toThrow('can\'t be reached');
  const gone = tabs();
  const song = gone.receive();
  gone.bandlab.self.closed = true;
  gone.openlab.tick();
  await expect(song).rejects.toThrow('was closed');

  const sender = (change: (t: ReturnType<typeof tabs>) => void) => {
    const t = tabs();
    const stop = new AbortController();
    let time = 0;
    const sink = tabSink(t.bandlab.self, t.openlabHandle, OPENLAB, stop, undefined, () => time);
    const begun = Promise.resolve(sink.begin({}, {}, 1)).then(() => sink.file('mixdown.wav', wav));
    const handle = { ...t, wait: (ms: number) => { time += ms; t.bandlab.tick(); } };
    change(handle);
    return { begun, stop, t: handle };
  };
  const closed = sender((t) => { t.openlab.self.closed = true; t.bandlab.tick(); });
  await expect(closed.begun).rejects.toThrow('was closed');
  expect(closed.t.bandlab.isQuiet()).toBe(true);
  const silent = sender((t) => (t as unknown as { wait(ms: number): void }).wait(120_001));
  await expect(silent.begun).rejects.toThrow('doesn\'t answer');

  const hears = (t: ReturnType<typeof tabs>, type: string) => t.bandlab.hear(t.openlabHandle, OPENLAB, { openlab: 1, type });
  const reloaded = sender((t) => hears(t, 'ready'));
  await new Promise((r) => setTimeout(r));
  hears(reloaded.t, 'ready');
  await expect(reloaded.begun).rejects.toThrow('was reloaded');
  const refused = sender((t) => hears(t, 'cancel'));
  await expect(refused.begun).rejects.toThrow('stopped in OpenLabanda.Studio');
  const fooled = sender((t) => { t.bandlab.hear(t.openlabHandle, 'https://evil.test', { openlab: 1, type: 'cancel' }); t.bandlab.hear({}, OPENLAB, { openlab: 1, type: 'cancel' }); });
  expect(fooled.stop.signal.aborted).toBe(false);

  // Leaving or cancelling on one side ends the other.
  const left = tabs();
  void left.receive().catch(() => {});
  left.openlab.leave();
  expect(left.log.at(-1)!.data.type).toBe('cancel');
  const both = tabs();
  const stop = new AbortController();
  tabSink(both.bandlab.self, both.openlabHandle, OPENLAB, stop);
  const waiting = both.receive();
  stop.abort();
  await expect(waiting).rejects.toThrow('cancelled in BandLab');
});

test('a tab that was still loading at a cancel hears of it when it is ready', { timeout: 2000 }, async () => {
  const t = tabs();
  const stop = new AbortController();
  const closed = new AbortController();
  const begun = Promise.resolve(tabSink(t.bandlab.self, t.openlabHandle, OPENLAB, stop, closed.signal).begin({}, {}, 1));
  stop.abort();
  await expect(begun).rejects.toThrow();
  await new Promise((r) => setTimeout(r));
  await expect(t.receive()).rejects.toThrow('cancelled in BandLab');
  await expect(t.receive(), 'and again after a reload').rejects.toThrow('cancelled in BandLab');
  closed.abort();
  expect(t.bandlab.isQuiet()).toBe(true);

  const gone = tabs();
  const cancelled = new AbortController();
  tabSink(gone.bandlab.self, gone.openlabHandle, OPENLAB, cancelled);
  cancelled.abort();
  gone.openlab.self.closed = true;
  gone.bandlab.tick();
  expect(gone.bandlab.isQuiet()).toBe(true);
});

test('OpenLabanda.Studio says it is ready again until the song starts, which is not taken for a reload', async () => {
  const t = tabs();
  const song = t.receive();
  await new Promise((r) => setTimeout(r)); // the first one is lost: nobody listens in BandLab's tab yet
  const stop = new AbortController();
  const sink = tabSink(t.bandlab.self, t.openlabHandle, OPENLAB, stop);
  const begun = sink.begin({}, { id: 'r' }, 1);
  t.openlab.tick();
  await begun;
  t.bandlab.hear(t.openlabHandle, OPENLAB, { openlab: 1, type: 'ready', again: true }); // was on its way when the song started
  await new Promise((r) => setTimeout(r));
  expect(stop.signal.aborted).toBe(false);
  const asked = () => t.log.filter(({ data }) => data.type === 'ready').length;
  expect(asked()).toBe(2);
  t.openlab.tick();
  expect(asked(), 'quiet once it has started').toBe(2);
  await sink.file('mixdown.wav', wav);
  await sink.end({ problems: [], files: {} });
  expect((await song).files.size).toBe(1);
});

test('OpenLabanda.Studio stops waiting after 90 seconds without a song, and says what to do', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(0);
  try {
    const t = tabs();
    const song = t.receive();
    const ended = vi.fn();
    song.catch(ended);
    clock.mockReturnValue(89_000);
    t.openlab.tick();
    await new Promise((r) => setTimeout(r));
    expect(ended).not.toHaveBeenCalled();
    clock.mockReturnValue(90_000);
    t.openlab.tick();
    await expect(song).rejects.toThrow(/Go back to it and start the export again.*as a file/);
    expect(t.log.at(-1)!.data.type).toBe('cancel');
    expect(t.openlab.isQuiet()).toBe(true);

    // Once it has started, a slow song may take as long as it needs.
    const slow = tabs();
    const long = slow.receive();
    slow.openlab.hear(slow.bandlabHandle, 'https://www.bandlab.com', { openlab: 1, type: 'begin', manifest: {}, revision: {} });
    clock.mockReturnValue(9_000_000);
    slow.openlab.tick();
    slow.openlab.hear(slow.bandlabHandle, 'https://www.bandlab.com', { openlab: 1, type: 'end', problems: [], files: {} });
    await long;
  } finally {
    clock.mockRestore();
  }
});

/** The few parts of a browser's page that the panel uses. */
class Element {
  id = ''; textContent = ''; value = ''; src = ''; style = ''; tabIndex = 0; hidden = false; children: Element[] = []; attributes: Record<string, string> = {};
  listeners: Record<string, ((e: unknown) => unknown)[]> = {};
  constructor(public tag: string) {}
  append(...children: Element[]) { this.children.push(...children); }
  prepend(...children: Element[]) { this.children = [...children, ...this.children.filter((c) => !children.includes(c))]; }
  replaceChildren(...children: Element[]) { this.children = children; }
  setAttribute(name: string, value: string) { this.attributes[name] = value; }
  attachShadow() { const root = new Element('shadow'); this.children.push(root); return root; }
  addEventListener(type: string, f: (e: unknown) => unknown) { (this.listeners[type] ??= []).push(f); }
  focus() {}
  remove() { this.tag = 'removed'; }
  click() { return Promise.all((this.listeners.click ?? []).map((f) => f({}))); }
  all(): Element[] { return [this, ...this.children.flatMap((c) => c.all())]; }
}

/** A hidden frame: empty at first, then, after `load`, BandLab's studio with its own fetch and XMLHttpRequest. */
class Frame extends Element {
  contentWindow: object = { location: { href: 'about:blank' }, document: {} };
  load() {
    const inside = page();
    this.contentWindow = Object.assign(inside.win, { document: {} });
    return inside;
  }
}

/** BandLab's page around `signIn`. Its timers fire on `tick`, its clock moves with `at`. */
function studioPage(more: { refused?: string } = {}) {
  const main = page();
  const body = new Element('body');
  const checks = new Set<() => void>();
  const stop = new AbortController();
  let time = 0;
  const headers = signIn({ ...main.win, document: { body, createElement: (tag: string) => new Frame(tag) } }, 'rev-000001', stop.signal, {
    now: () => time, every: (f: () => void) => { checks.add(f); return () => checks.delete(f); }, ...more,
  });
  headers.catch(() => {});
  const frame = body.children[0] as Frame;
  return { main, body, frame, headers, stop, at: (ms: number) => { time = ms; }, tick: () => { for (const f of [...checks]) f(); }, isGone: () => frame.tag === 'removed' && !checks.size };
}
const isRestored = ({ win, original }: ReturnType<typeof page>) => win.XMLHttpRequest.prototype.open === original.open && win.XMLHttpRequest.prototype.setRequestHeader === original.set;

test('sees the sign-in in a hidden frame of the same project, then removes the frame', async () => {
  const p = studioPage();
  expect(p.body.children).toHaveLength(1);
  expect(p.frame).toMatchObject({ tag: 'iframe', src: '/studio?id=rev-000001', tabIndex: -1, attributes: { 'aria-hidden': 'true' } });
  expect(p.frame.style).toMatch(/visibility: ?hidden/);
  p.tick(); // still about:blank
  const inside = p.frame.load();
  p.tick();
  expect(p.isGone()).toBe(false);
  inside.call('/api/v1.3/me');
  expect(await p.headers).toEqual(HEADERS);
  expect(p.isGone()).toBe(true);
  expect(inside.sent, 'only its own call').toEqual(['/api/v1.3/me']);
  expect(p.main.sent).toEqual([]);
  expect(isRestored(inside) && isRestored(p.main)).toBe(true);
});

test('takes the page\'s own call when that comes first', async () => {
  const p = studioPage();
  const inside = p.frame.load();
  p.tick();
  p.main.call();
  expect(await p.headers).toEqual(HEADERS);
  expect(p.isGone() && isRestored(inside) && isRestored(p.main)).toBe(true);
});

test('follows the frame to its next page, and skips a sign-in that was just refused', async () => {
  const p = studioPage({ refused: SECRET });
  const first = p.frame.load();
  p.tick();
  first.call();
  const second = p.frame.load();
  p.tick();
  second.call('/api/v1.3/me', { ...HEADERS, Authorization: 'Bearer newer' });
  expect(await p.headers).toEqual({ ...HEADERS, Authorization: 'Bearer newer' });
});

test('gives up after 20 seconds by the clock, or on cancel, and leaves nothing behind', async () => {
  const silent = studioPage();
  const inside = silent.frame.load();
  for (let i = 0; i < 9000; i++) silent.tick(); // many ticks are not much time
  expect(silent.isGone()).toBe(false);
  silent.at(20_000);
  silent.tick();
  await expect(silent.headers).rejects.toThrow(/doesn't seem to be signed in on this page.*press the button again/);
  expect(silent.isGone() && isRestored(inside) && isRestored(silent.main)).toBe(true);

  const cancelled = studioPage();
  cancelled.stop.abort();
  await expect(cancelled.headers).rejects.toThrow('aborted');
  expect(cancelled.isGone() && isRestored(cancelled.main)).toBe(true);

  // Sent to another site to sign in: the browser then refuses any look inside.
  const elsewhere = studioPage();
  elsewhere.frame.contentWindow = { get location() { throw new Error('SecurityError'); } };
  elsewhere.tick();
  elsewhere.at(20_000);
  elsewhere.tick();
  await expect(elsewhere.headers).rejects.toThrow('signed in');
  expect(elsewhere.isGone()).toBe(true);
});

test('a sign-in lost halfway keeps what was saved', async () => {
  const site = await mock((c) => (c.path.includes('/tracks/t2/') ? { status: 401 } : undefined));
  const { problems } = await site.run({ getHeaders: async (_: AbortSignal, again: boolean) => { if (again) throw new Error('not signed in'); return HEADERS; } });
  expect(problems).toEqual([expect.stringContaining('did not accept your sign-in')]);
  expect((await site.read()).manifest.files.renders).toEqual({ t1: 'renders/t1.wav' });
});

/** Runs a worker's code from its Blob, with time a hundred times faster. */
function workers(fails = false) {
  const made: { isOver: boolean; onmessage?: (e: { data: unknown }) => void; onerror?: () => void }[] = [];
  const blobs: Blob[] = [];
  const revoked: string[] = [];
  class Worker {
    isOver = false; onmessage?: (e: { data: unknown }) => void; onerror?: () => void;
    timers = new Set<NodeJS.Timeout>();
    code: Promise<(e: { data: unknown }) => void>;
    constructor(url: string) {
      if (fails) throw new Error('not allowed here');
      made.push(this);
      this.code = blobs[Number(url)]!.text().then((text) => new Function('postMessage', 'setInterval', 'clearInterval', `let onmessage; ${text}; return onmessage;`)(
        (data: unknown) => { if (!this.isOver) this.onmessage?.({ data }); },
        (f: () => void, ms: number, ...args: []) => { const t = setInterval(f, ms / 100, ...args); this.timers.add(t); return t; }, clearInterval,
      ));
    }
    postMessage(data: unknown) { void this.code.then((f) => { if (!this.isOver) f({ data: structuredClone(data) }); }); }
    terminate() { this.isOver = true; for (const t of this.timers) clearInterval(t); }
  }
  const URL = { createObjectURL: (b: Blob) => String(blobs.push(b) - 1), revokeObjectURL: (url: string) => { revoked.push(url); } };
  return { made, revoked, blobs, win: { Worker, URL } };
}

test('timers run in a worker, and on the page only when there can be none', async () => {
  const slow = { asked: 0, left: 0 };
  const pageTimers = { setInterval: (f: () => void) => { slow.asked++; slow.left++; return setInterval(f, 1); }, clearInterval: (t: NodeJS.Timeout) => { slow.left--; clearInterval(t); } };
  const ticks = (every: (f: () => void, ms: number) => () => void) => new Promise<void>((resolve) => { let n = 0; const stop = every(() => { if (++n === 3) { stop(); resolve(); } }, 100); });

  const w = workers();
  const good = createTimers({ ...pageTimers, ...w.win });
  await Promise.all([ticks(good.every), ticks(good.every)]);
  expect(slow.asked).toBe(0);
  // What still runs at the end goes on, on the page.
  const last = ticks(good.every);
  good.end();
  await last;
  expect([w.made.length, w.made[0]!.isOver, w.revoked.length, slow.asked, slow.left]).toEqual([1, true, 1, 1, 0]);

  await ticks(createTimers({ ...pageTimers, ...workers(true).win }).every);
  const late = workers();
  const broken = createTimers({ ...pageTimers, ...late.win });
  const waiting = ticks(broken.every);
  late.made[0]!.onerror!();
  await waiting;
  await ticks(broken.every);
  expect([slow.asked, slow.left]).toEqual([4, 0]);
});

async function panel(site: Awaited<ReturnType<typeof mock>>, more: object | ((t: ReturnType<typeof tabs>) => object) = {}, isSignedIn = true) {
  const frames: Frame[] = [];
  // BandLab's studio makes its calls while it loads.
  const body = Object.assign(new Element('body'), { append(this: Element, child: Element) {
    this.children.push(child);
    if (!(child instanceof Frame)) return;
    const inside = child.load();
    const calling = setInterval(() => {
      if (child.tag === 'removed') return clearInterval(calling);
      t.bandlab.tick();
      if (isSignedIn) inside.call();
    }, 2);
    cleanUp.push(() => clearInterval(calling));
  } });
  const links: Element[] = [];
  let blob: Blob | undefined;
  const t = tabs();
  const { win, call } = page();
  const watched = win.XMLHttpRequest.prototype.open;
  const opened: string[] = [];
  const bandlabPage = {
    ...t.bandlab.self, ...win, setTimeout: () => 0,
    open: (address: string) => { opened.push(address); return t.openlabHandle; },
    CSSStyleSheet: class { replaceSync() {} }, URL: { createObjectURL: (b: Blob) => { blob = b; return 'blob:x'; }, revokeObjectURL() {} },
    document: { body, getElementById: (id: string) => body.children.find((e) => e.id === id && e.tag !== 'removed') ?? null, createElement: (tag: string) => {
      const e = tag === 'iframe' ? new Frame(tag) : new Element(tag);
      if (tag === 'a') links.push(e);
      if (e instanceof Frame) frames.push(e);
      return e;
    } },
    ...(typeof more === 'function' ? more(t) : more),
  };
  const press = () => openPanel(bandlabPage, { ...site.settings, openlab: `${OPENLAB}/studio/` });
  press();
  const find = (text: string) => body.all().find((e) => e.textContent === text)!;
  return { ...t, body, press, saved: () => links.filter((e) => 'download' in e), find, call, opened, frames, isUntouched: () => win.XMLHttpRequest.prototype.open === watched, blob: () => blob, status: () => body.all().find((e) => e.attributes.role === 'status')!.textContent };
}

test('the panel explains, waits for a click, then sends the song to OpenLabanda.Studio', async () => {
  const site = await mock();
  const p = await panel(site);
  const words = p.body.all().map((e) => e.textContent).join(' ');
  for (const part of ['one of your own BandLab projects', 'changes nothing', 'Your sign-in is used only for BandLab', 'terms restrict automated tools', 'your decision', 'What it does']) expect(words).toContain(part);
  expect([site.calls.length, p.frames.length, p.isUntouched()], 'nothing before the click').toEqual([0, 0, true]);
  const clicks = [p.find('Export this song').click(), p.find('Export this song').click()];
  expect(p.opened).toEqual([`${OPENLAB}/studio/#receive`]);
  const song = await p.receive();
  await Promise.all(clicks);
  expect(p.status()).toContain('is in OpenLabanda.Studio');
  expect(p.saved()).toHaveLength(0);
  expect((await importBandlab(song, deps)).project.tracks).toHaveLength(3);
});

const ME = 'user-000001';
const addresses = (...names: string[]) => ({ getEntriesByType: () => names.map((name) => ({ name })) });
const LIBRARY = { location: new URL('https://www.bandlab.com/library/projects/recent'), performance: addresses(`https://www.bandlab.com/api/v1.3/users/${ME}/songs?limit=30`) };
const idOf = (n: number) => String(n).padStart(6, '0');
const pathOf = (c: Call) => new URL(c.path, 'http://x');
/** BandLab's answers about a library with these songs, 30 at a time. */
const songsOf = (songs: Record<string, unknown>[], other: (call: Call, nth: number) => Answer = () => undefined) => (call: Call, nth: number): Answer => {
  const given = other(call, nth);
  if (given) return given;
  const { pathname, searchParams } = pathOf(call);
  const one = Number(/\/songs\/song-(\d+)$/.exec(pathname)?.[1]);
  const full = (i: number) => ({ id: `song-${idOf(i + 1)}`, author: { id: ME, name: 'Me' }, collaborators: null, canEdit: true, ...songs[i] });
  if (one) return { json: { ...full(one - 1), revision: { id: `rev-${idOf(one)}` } } };
  if (!pathname.endsWith(`/users/${ME}/songs`)) return undefined;
  const from = Number(searchParams.get('after') ?? 0);
  const data = songs.slice(from, from + 30).map((_, i) => full(from + i));
  return { json: { data, paging: { cursors: { after: from + 30 < songs.length ? String(from + 30) : null }, limit: 30 } } };
};
/** The panel on the Library page of somebody with these songs, of which the pretend BandLab can export the first. */
async function libraryPanel(given: (string | Record<string, unknown>)[], other?: (call: Call, nth: number) => Answer) {
  const titles = given.map((g) => (typeof g === 'string' ? { name: g } : g));
  const site = await mock(songsOf(titles, other));
  const p = await panel(site, LIBRARY);
  const all = () => p.body.all() as (Element & { checked?: boolean; disabled?: boolean; type?: string })[];
  const main = () => p.body.all().find((e) => /^Bring .*over$/.test(e.textContent)) as Element & { disabled?: boolean };
  await expect.poll(() => main().disabled).toBe(false);
  const boxes = () => all().filter((e) => e.type === 'checkbox');
  const words = () => all().filter((e) => !e.hidden).map((e) => e.textContent).join(' ');
  const rows = () => all().find((e) => e.attributes['aria-label'] === 'Your songs')!.children;
  /** Somebody chooses or types something. */
  const set = (id: string, value: string) => { const e = all().find((x) => x.id === id)!; e.value = value; for (const f of [...e.listeners.input ?? [], ...e.listeners.change ?? []]) f({}); };
  return { ...p, site, boxes, words, all, main, rows, set };
}
const listed = async (site: Awaited<ReturnType<typeof mock>>) => {
  const pages = [];
  for await (const page of listSongs({ userId: ME, getHeaders: async () => HEADERS, pace: libraryPace(), ...site.settings })) pages.push(page);
  return pages;
};

test('reads the list of a library to its end, slowly, one page at a time', async () => {
  const site = await mock(songsOf(Array.from({ length: 65 }, (_, i) => ({ name: `Tune ${i}` }))));
  const pages = await listed(site);
  expect(pages.map((x) => x.length)).toEqual([30, 30, 5]);
  expect(new Set(pages.flat().map((x) => x.id)).size).toBe(65);
  expect(site.calls.map((c) => c.path)).toEqual(['limit=100', 'after=30&limit=100', 'after=60&limit=100'].map((q) => `/api/v1.3/users/${ME}/songs?${q}`));
  expect(site.calls.map((c) => c.at)).toEqual([0, 1200, 2400]);
  expect(site.calls.every((c) => c.headers.authorization === SECRET)).toBe(true);
  // When BandLab refuses pages larger than its own, those do.
  const strict = await mock((c, n) => (c.path.includes('limit=100') ? { status: 400 } : songsOf([{ name: 'One' }])(c, n)));
  expect((await listed(strict)).flat().map((x) => x.title)).toEqual(['One']);
  expect(strict.calls.map((c) => [c.path.split('?')[1], c.at])).toEqual([['limit=100', 0], ['limit=30', 1200]]);
  // Also from a later page on.
  const later = await mock((c, n) => (/after=.*limit=100/.test(c.path) ? { status: 400 } : songsOf(Array.from({ length: 45 }, (_, i) => ({ name: `Tune ${i}` })))(c, n)));
  expect((await listed(later)).flat()).toHaveLength(45);
  // Exactly one page, and nothing says that there is no other.
  const full = Array.from({ length: 30 }, (_, i) => ({ id: `song-${idOf(i)}`, name: 'x' }));
  const even = await mock((c) => ({ json: { data: c.path.includes('after') ? [] : full, paging: { cursors: { after: 'next' }, limit: 30 } } }));
  expect((await listed(even)).map((x) => x.length)).toEqual([30, 0]);
});

test('a list that goes round in circles ends, and one that can\'t be read says so', async () => {
  const full = Array.from({ length: 30 }, (_, i) => ({ id: `song-${idOf(i)}`, name: 'x' }));
  const round = await mock((c) => ({ json: { data: full, paging: { cursors: { after: c.path.includes('after=a') ? 'b' : 'a' }, limit: 30 } } }));
  await listed(round);
  expect(round.calls).toHaveLength(3);
  await expect(listed(await mock(() => ({ status: 403 })))).rejects.toThrow('BandLab answered with error 403. Try again later.');
  await expect(listed(await mock(() => ({ json: { odd: 1 } })))).rejects.toThrow('could not be read');
});

test('says who is on a song, and leaves out other people\'s songs that can\'t be edited', async () => {
  const other = { id: 'user-000002', name: 'Ana' };
  const [songs] = await listed(await mock(songsOf([
    { name: 'Mine', modifiedOn: '2026-11-02T10:00:00Z' }, { name: 'Ours', collaborators: [{ id: ME, name: 'Me' }, other, { id: 'user-000003', username: 'bo' }, null] },
    { name: 'Theirs', author: other, collaborators: [{ id: ME, name: 'Me' }] }, { name: 'Theirs, shared', author: other, isCollaborator: true, canEdit: false }, { name: 'Closed', author: other, canEdit: false }, { name: 'Mine, but closed', canEdit: false },
  ])));
  expect(songs!.map((x) => [x.title, x.isMine, x.others])).toEqual([['Mine', true, []], ['Ours', true, ['Ana', 'bo']], ['Theirs', false, ['Ana']], ['Theirs, shared', false, ['Ana']], ['Mine, but closed', true, []]]);
  expect(songs![0]!.modifiedOn).toBe('2026-11-02T10:00:00Z');
});

test('learns whose library it is from the addresses that stand for oneself', () => {
  const at = (path: string) => `https://www.bandlab.com/api/v1.3/users/${path}`;
  // The browser may have forgotten one's own list, and a list alone can be anybody's.
  expect(userIdFrom([at('other-0001/followers'), at('person-001/membership-plan'), at('other-0001/songs?limit=30')])).toBe('person-001');
  expect(userIdFrom([at('other-0001/followers'), at('library-01/songs?limit=30')])).toBe('library-01');
  // Somebody else's list was open before or after.
  expect(userIdFrom([at('person-001/songs?limit=30'), at('person-001/conversations/count'), at('other-0001/songs?limit=30')])).toBe('person-001');
  expect(userIdFrom([at('person-001/conversations/count')])).toBe('person-001');
  expect(userIdFrom([at('other-0001'), at('other-0001/songsters'), 'https://evil.test/api/v1.3/users/person-001/songs?'])).toBeNull();
});

test('without the person\'s id it says what to do, and asks BandLab for nothing', async () => {
  const site = await mock();
  const p = await panel(site, { ...LIBRARY, performance: addresses() });
  expect(p.status()).toMatch(/Open your Library on BandLab, reload that page, then press the button again/);
  expect([site.calls.length, p.frames.length]).toEqual([0, 0]);
});

test('the sign-in for the list comes from the Library page, because no project is known yet', async () => {
  const p = await libraryPanel(['One']);
  expect(p.frames.map((f) => f.src)).toEqual(['/library/projects/recent']);
  expect(p.isUntouched()).toBe(true);
});

test('elsewhere than in the Library the panel stays with one song', async () => {
  const site = await mock();
  for (const path of ['/studio?id=rev-000001', '/track/post-0001', '/songs/song-000001', '/explore']) {
    const p = await panel(site, { ...LIBRARY, location: new URL(path, 'https://www.bandlab.com') });
    expect(p.find('Export this song').hidden, path).toBe(false);
  }
  expect(site.calls).toHaveLength(0);
});

test('lists the songs of a library, all ticked, and says how much room they need', async () => {
  const p = await libraryPanel(Array.from({ length: 21 }, (_, i) => (i % 2 ? `Waltz ${i}` : `March ${i}`)));
  expect(p.words()).toContain('Bring your songs to OpenLabanda.Studio');
  expect(p.words()).toContain('terms restrict automated tools');
  expect(p.words()).toContain('They need about 2.3 GB of space to play, and about 5.3 GB in total');
  expect(p.main().textContent).toBe('Bring 21 songs over');
  expect(p.boxes().every((b) => b.checked)).toBe(true);
  // With a word in the filter, the two buttons mean the songs that are shown.
  p.set('find', ' waltz');
  await p.find('Untick all').click();
  expect(p.boxes().filter((b) => b.checked)).toHaveLength(11);
  expect(p.main().textContent).toBe('Bring 11 songs over');
  p.set('find', '');
  await p.find('Untick all').click();
  expect(p.main().disabled).toBe(true);
  expect(p.words()).toContain('Choose the songs to bring over.');
  await p.find('Tick all').click();
  expect(p.main().disabled).toBe(false);
  expect(p.opened).toEqual([]);

  const few = await libraryPanel(['One']);
  expect(few.all().find((e) => e.id === 'find')!.hidden).toBe(true);
  expect(few.main().textContent).toBe('Bring 1 song over');
});

test('shows when and with whom, and brings over only the kind that was chosen', async () => {
  const ana = { id: 'user-000002', name: 'Ana' };
  const p = await libraryPanel([{ name: 'Alone', modifiedOn: '2026-11-02T10:00:00Z' }, { name: 'Together', collaborators: [ana] }, { name: 'Hers', author: ana }]);
  const dim = p.rows().map((r) => r.all().find((e) => e.tag === 'small')?.textContent);
  expect(dim).toEqual([new Date('2026-11-02T10:00:00Z').toLocaleDateString(undefined, { dateStyle: 'medium' }), 'with Ana', 'with Ana']);
  const shown = () => p.rows().map((r) => !r.hidden);
  p.set('whose', 'mine');
  expect([shown(), p.main().textContent]).toEqual([[true, true, false], 'Bring 2 songs over']);
  p.set('whose', 'shared');
  expect([shown(), p.main().textContent]).toEqual([[false, true, true], 'Bring 2 songs over']);
  p.set('whose', 'all');
  expect([shown(), p.main().textContent]).toEqual([[true, true, true], 'Bring 3 songs over']);
});

test('what was listed can come over also when the rest of the list can\'t be read', async () => {
  const p = await libraryPanel(Array.from({ length: 40 }, (_, i) => `Tune ${i}`), (c) => (c.path.includes('after=') ? { status: 403 } : undefined));
  expect(p.status()).toBe('The list of your songs could not be read to its end. BandLab answered with error 403. Try again later.');
  expect(p.main().textContent).toBe('Bring 30 songs over');
});

test('five hundred songs, also with long names or none, are listed and sent with a name', async () => {
  const titles = Array.from({ length: 500 }, (_, i) => (i === 3 ? 'Endless'.repeat(60) : i === 7 ? '  ' : `Tune ${i}`));
  const p = await libraryPanel(titles);
  expect(p.main().textContent).toBe('Bring 500 songs over');
  const names = p.all().filter((e) => e.tag === 'span' && 'title' in e);
  expect([names.length, names[7]!.textContent, names[3]!.textContent, (names[3] as Element & { title: string }).title]).toEqual([500, 'Untitled song', titles[3], titles[3]]);
  void p.main().click();
  p.openlab.self.opener = p.bandlabHandle;
  p.bandlab.hear(p.openlabHandle, OPENLAB, { openlab: 1, type: 'ready' });
  expect(p.opened, 'during the click itself').toHaveLength(1);
  await expect.poll(() => p.log.find(({ data }) => data.type === 'library')?.data.songs as { title: string }[] | undefined).toHaveLength(500);
  expect((p.log.find(({ data }) => data.type === 'library')!.data.songs as { title: string }[])[7]!.title).toBe('Untitled song');
  await p.find('Stop').click();
});

test('brings a library over, shows where it is, and says what is missing', async () => {
  vi.stubGlobal('indexedDB', new FakeDb().factory());
  try {
    const db = new ProjectDb();
    const estimate = async () => ({ quota: 600e6, usage: 300e6 });
    const receive = (p: Awaited<ReturnType<typeof libraryPanel>>) => receiveLibrary(Object.assign(p.openlab.self, { navigator: { storage: { estimate } } }) as unknown as Window, db, deps, () => {}, new AbortController().signal);
    const p = await libraryPanel([{ name: 'Tune', modifiedOn: '2026-11-02T10:00:00Z' }, 'Gone', 'Unticked']);
    p.boxes()[2]!.checked = false;
    const seen = new Set<string>();
    const watch = setInterval(() => seen.add(p.words()), 1);
    cleanUp.push(() => clearInterval(watch));
    const sending = p.main().click();
    expect(p.opened).toEqual([`${OPENLAB}/studio/#receive-library`]);
    expect(await receive(p)).toBeNull();
    await sending;
    const during = [...seen].join(' ');
    for (const part of ['Looking up 1 of 2', 'Looking up 2 of 2', 'Song 1 of 2: Tune', 'Track 1 of 2: \'Vox\'', 'Stop', 'Everything that came over is kept', 'about 0.3 GB free', 'may be too little, because about 0.5 GB']) expect(during).toContain(part);
    expect(p.log.find(({ data }) => data.type === 'list')!.data).toMatchObject({ songs: [{ id: 'song-000001', title: 'Tune' }, { title: 'Gone' }] });
    expect(p.status()).toBe('1 of 2 songs are in OpenLabanda.Studio. Something is missing. The songs at the top of the list say what. The button tries that again.');
    const row = p.boxes()[0]!;
    expect(p.rows().map((r) => r.all().filter((e) => !e.hidden && !e.children.length).map((e) => e.textContent).filter(Boolean).join(': ')))
      .toEqual([expect.stringMatching(/^Gone: BandLab didn't find this project/), expect.stringMatching(/^Tune: .*Already there$/), 'Unticked']);
    const about = p.all().find((e) => e.children.some((c) => c.children.some((x) => x.textContent.includes('terms restrict'))))!;
    expect([row.checked, about.hidden]).toEqual([true, true]);
    expect(p.main().hidden).toBe(false);
    expect([p.frames.length, p.isUntouched()], 'signed in once').toEqual([1, true]);

    // The second time it learns that the first is there, and stopping leaves everything ready to go on.
    const again = await libraryPanel([{ name: 'Tune', modifiedOn: '2026-11-02T10:00:00Z' }, 'Other']);
    let words = '';
    again.onPost((data) => { if (data.type === 'library') queueMicrotask(() => { words = again.words(); void again.find('Stop').click(); }); });
    const more = again.main().click();
    const over = receive(again);
    await more;
    await over;
    expect(words).toContain('Already there');
    expect(again.site.calls.some((c) => c.path.endsWith('/songs/song-000001')), 'it hasn\'t changed').toBe(false);
    expect(again.status()).toBe('Stopped. Everything that came over is kept. The button goes on from there.');
    expect(again.main().hidden).toBe(false);
  } finally { vi.unstubAllGlobals(); }
});

test('a song that can\'t be looked up is named, and the others come over at the same pace', async () => {
  const p = await libraryPanel(['Tune', 'Lost', 'Odd'], (c) => (
    c.path.endsWith('/songs/song-000002') ? { status: 404 } : c.path.endsWith('/songs/song-000003') ? { json: { id: 'song-000003' } } : undefined));
  const sending = p.main().click();
  p.openlab.hear(p.bandlabHandle, 'https://www.bandlab.com', {});
  const told = () => p.log.filter(({ to }) => to === OPENLAB).map(({ data }) => data);
  const answer = (data: object) => p.bandlab.hear(p.openlabHandle, OPENLAB, { openlab: 1, ...data });
  // The studio's tab hears that this one is at work, or it would give up on it.
  answer({ type: 'ready', again: true });
  expect(told().map((d) => d.type)).toEqual(['busy']);
  await expect.poll(() => told().some((d) => d.type === 'library')).toBe(true);
  const { songs } = told().find((d) => d.type === 'library') as { songs: { revisionId: string }[] };
  expect(songs.map((x) => x.revisionId)).toEqual(['rev-000001', 'song-000002', 'song-000003']);
  p.onPost((d) => queueMicrotask(() => {
    if (d.type === 'file') answer({ type: 'got', path: d.path });
    if (d.type === 'end') answer({ type: 'saved', revisionId: 'rev-000001' });
  }));
  answer({ type: 'have', songs: {}, free: null });
  await sending;
  expect(p.status()).toContain('1 of 3 songs are in OpenLabanda.Studio. Something is missing.');
  expect(told().at(-1)).toMatchObject({ type: 'library-end', stopped: null, failed: [
    { revisionId: 'song-000002', title: 'Lost', reason: expect.stringContaining('didn\'t find this song') }, { revisionId: 'song-000003', reason: expect.stringContaining('which version') },
  ] });
  expect(p.words()).toContain('BandLab didn\'t find this song');
  const api = p.site.api();
  api.slice(1).forEach((c, i) => expect(c.at - api[i]!.at).toBeGreaterThanOrEqual(1200));
  expect([p.site.isPaced(), p.frames.length], 'signed in once for the list and the songs').toEqual([true, 1]);
});

test('with an older studio, three songs in a row that can\'t be looked up, or a long pause, end it before anything is sent', async () => {
  const p = await libraryPanel(['A', 'B', 'C', 'D'], (c) => (c.path.includes('/songs/') ? { status: 404 } : undefined));
  const begin = async (x: typeof p) => { const over = x.main().click(); x.bandlab.hear(x.openlabHandle, OPENLAB, { openlab: 1, type: 'ready' }); await over; };
  await begin(p);
  expect(p.status()).toMatch(/^Three songs in a row could not be looked up: 'A', 'B', 'C'\. Try again later, or untick them/);
  expect(p.status()).not.toContain('older version');
  const q = await libraryPanel(['A', 'B'], (c) => (c.path.includes('/songs/') ? { status: 429, headers: { 'Retry-After': '3600' } } : undefined));
  await begin(q);
  expect(q.status()).toContain('asked for a pause of 60 minutes');
  for (const x of [p, q]) expect(x.log.map(({ data }) => data.type)).toEqual(['cancel']);
});

test('a list that can\'t be read is explained', async () => {
  const p = await panel(await mock((c) => (c.path.includes('/songs?') ? { status: 403 } : undefined)), LIBRARY);
  await expect.poll(p.status).toBe('The list of your songs could not be read. BandLab answered with error 403. Try again later.');
  expect((p.find('Choose the songs to bring over.') !== undefined) && p.body.all().some((e) => /^Bring 0 songs over$/.test(e.textContent) && (e as Element & { disabled?: boolean }).disabled)).toBe(true);
});

const jpg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
test('a song\'s picture, date and people travel with it, and arrive in the project', async () => {
  const about = (url: string, more = {}) => ({
    modifiedOn: '2026-11-02T10:00:00Z', picture: { url, isDefault: false, ...more }, author: { id: 'user-000002', name: 'Ana', email: 'secret-9' }, collaborators: [{ id: ME, username: 'me' }, { id: 'user-000002', name: 'Ana' }],
  });
  const site = await mock((c) => (c.path.startsWith('/pictures/') ? { body: jpg } : undefined));
  await site.run({ song: about(`${site.url}/pictures/one/80x80`) });
  expect(site.calls.filter((c) => c.path.startsWith('/pictures')).map((c) => [c.path, c.headers.authorization])).toEqual([['/pictures/one/640x640', undefined]]);
  const { files, manifest } = await site.read();
  expect(files['cover.jpg']).toEqual(jpg);
  expect(manifest.song).toEqual({ modifiedOn: '2026-11-02T10:00:00Z', author: { name: 'Ana' }, collaborators: [{ name: 'me' }, { name: 'Ana' }] });
  const coverFrom = async (blob: Blob) => `data:image/jpeg;base64,${Buffer.from(await blob.arrayBuffer()).toString('base64')}`;
  const { project } = await importBandlab(site.zip(), { ...deps, coverFrom });
  expect(project.cover).toBe(await coverFrom(new Blob([jpg])));
  expect(project.origin).toMatchObject({ modifiedAt: '2026-11-02T10:00:00Z', people: ['Ana', 'me'] });

  // Straight into the studio's tab as well.
  const t = tabs();
  const stop = new AbortController();
  const sent = site.run({ sink: tabSink(t.bandlab.self, t.openlabHandle, `${OPENLAB}/`, stop), song: about(`${site.url}/pictures/one/`) });
  expect((await importBandlab(await t.receive(), { ...deps, coverFrom })).project.cover).toBe(project.cover);
  await sent;
});

test.each<[string, Answer, object]>([
  ['refused', { status: 403 }, {}], ['broken', { status: 503 }, {}], ['no picture', { body: wav }, {}], ['BandLab\'s own', { body: jpg }, { isDefault: true }],
])('a picture that is %s is left out, asked for once at most, and no problem', async (_, reply, more) => {
  const site = await mock((c) => (c.path.startsWith('/pictures/') ? reply : undefined));
  const { problems } = await site.run({ pace: libraryPace(), song: { picture: { url: `${site.url}/pictures/one`, ...more } } });
  expect(problems).toEqual([]);
  expect(site.calls.filter((c) => c.path.startsWith('/pictures')).length).toBe('isDefault' in more ? 0 : 1);
  expect((await site.read()).manifest.files).not.toHaveProperty('cover');
});

test('a picture that the browser won\'t let the page read isn\'t taken for a lost connection', async () => {
  const site = await mock();
  let asked = 0;
  const { problems } = await site.run({
    // The image server has answered before, so a cut there would count as a lost connection.
    pace: { ...libraryPace(), answered: new Set(['https://images.test']) }, song: { picture: { url: 'https://images.test/v1.0/songs/one/' } },
    fetch: (url: string, init: RequestInit) => { if (!url.startsWith('https://images.test')) return fetch(url, init); asked++; return Promise.reject(new TypeError('CORS')); },
  });
  expect([problems, asked]).toEqual([[], 1]);
});

test('without a sign-in it says so, tells OpenLabanda.Studio\'s tab, and can be tried again', async () => {
  const site = await mock();
  let time = 0;
  site.settings.now = () => time;
  const p = await panel(site, {}, false);
  const sending = p.find('Export this song').click();
  expect(p.opened, 'opened inside the click').toHaveLength(1);
  const song = p.receive();
  song.catch(() => {});
  await expect.poll(() => p.frames.length).toBe(1);
  time = 20_000;
  p.bandlab.tick();
  await sending;
  expect(p.status()).toMatch(/signed in on this page.*press the button again/);
  await expect(song).rejects.toThrow('cancelled in BandLab');
  expect([p.frames[0]!.tag, p.isUntouched(), site.calls.length]).toEqual(['removed', true, 0]);

  const again = p.find('Save as a file instead').click();
  await expect.poll(() => p.frames.length).toBe(2);
  p.call(); // this time BandLab's own page makes a call
  await again;
  expect(p.status()).toContain('is saved');
  expect([p.frames[1]!.tag, p.isUntouched()]).toEqual(['removed', true]);
});

test('leaving BandLab\'s page or cancelling removes the frame', async () => {
  for (const leave of [(p: Awaited<ReturnType<typeof panel>>) => p.bandlab.leave(), (p: Awaited<ReturnType<typeof panel>>) => void p.find('Cancel').click()]) {
    const p = await panel(await mock(), {}, false);
    const sending = p.find('Export this song').click();
    await expect.poll(() => p.frames.length).toBe(1);
    leave(p);
    await sending;
    expect(p.status()).toBe('Cancelled. Nothing was saved.');
    expect([p.frames[0]!.tag, p.isUntouched()]).toEqual(['removed', true]);
  }
});

test('asks for an address only when the page has none, and follows the page to another project', async () => {
  const field = (p: Awaited<ReturnType<typeof panel>>) => p.body.all().find((e) => e.id === 'link')!;
  const box = (p: Awaited<ReturnType<typeof panel>>) => p.body.all().find((e) => e.children.includes(field(p)))!;
  const site = await mock();
  const location = new URL('https://www.bandlab.com/studio?id=rev-old-1');
  const p = await panel(site, { location });
  expect(box(p).hidden).toBe(true);
  location.search = '?id=rev-000001';
  await p.find('Save as a file instead').click();
  expect(p.status()).toContain('is saved');

  const library = await panel(await mock(), { location: new URL('https://www.bandlab.com/explore') });
  expect(box(library).hidden).toBe(false);
  await library.find('Export this song').click();
  expect(library.status()).toContain('isn\'t the address of a project');
  expect(library.opened).toHaveLength(0);
  field(library).value = 'https://www.bandlab.com/studio?id=rev-000001';
  await library.find('Save as a file instead').click();
  expect(library.status()).toContain('is saved');
});

test('an export in a background tab doesn\'t use the page\'s slowed timers', async () => {
  const site = await mock();
  const { sleep: _, now: __, ...addresses } = site.settings;
  const w = workers();
  const frozen = { setInterval: () => { throw new Error('slowed'); }, setTimeout: () => 0 };
  const p = await panel({ ...site, settings: addresses as typeof site.settings }, { ...w.win, ...frozen });
  await p.find('Save as a file instead').click();
  expect(p.status()).toContain('is saved');
  expect(w.made.map((x) => x.isOver)).toEqual([true]);
});

test('a blocked or lost tab is explained, and the file still works', async () => {
  const blocked = await panel(await mock(), { open: () => null });
  await blocked.find('Export this song').click();
  expect(blocked.status()).toMatch(/blocked.*save the song as a file/);

  const site = await mock();
  const p = await panel(site);
  const sending = p.find('Export this song').click();
  p.openlab.self.closed = true;
  p.bandlab.tick();
  await sending;
  expect(p.status()).toMatch(/closed.*save the song as a file/);
  expect(p.find('Save as a file instead').hidden).toBe(false);
  await p.find('Save as a file instead').click();
  expect(p.status()).toContain('is saved');
  expect(p.saved()[0]).toMatchObject({ download: 'Tune   7 8.zip' });
  expect((await importBandlab(p.blob()!, deps)).project.tracks).toHaveLength(3);
});

test('when BandLab refuses the project, OpenLabanda.Studio\'s tab is told', async () => {
  const p = await panel(await mock(() => ({ status: 404 })));
  const sending = p.find('Export this song').click();
  await expect(p.receive()).rejects.toThrow('cancelled in BandLab');
  await sending;
  expect(p.status()).toContain('didn\'t find this project');
});

test('an error before OpenLabanda.Studio\'s tab has loaded reaches it later, until the panel closes', { timeout: 2000 }, async () => {
  const p = await panel(await mock(() => ({ status: 404 })));
  await p.find('Export this song').click();
  await expect(p.receive()).rejects.toThrow('cancelled in BandLab');
  await p.find('Close').click();
  expect(p.bandlab.isQuiet()).toBe(true);
});

test('the file goes straight to disk where it can, and is thrown away on cancel', async () => {
  const site = await mock((c) => { if (c.method === 'POST') void p.find('Cancel').click(); return undefined; });
  const disk = { bytes: 0, closed: false, aborted: false };
  const p = await panel(site, { showSaveFilePicker: async () => ({ createWritable: async () => ({
    write: async (b: Uint8Array) => { disk.bytes += b.length; }, close: async () => { disk.closed = true; }, abort: async () => { disk.aborted = true; },
  }) }) });
  await p.find('Save as a file instead').click();
  expect(p.status()).toBe('Cancelled. Nothing was saved.');
  expect(disk).toMatchObject({ closed: false, aborted: true });
  expect(disk.bytes).toBeGreaterThan(0);
});

/** The page of somebody with these songs, in a tab that the studio opened. Its timers run by themselves. */
async function askedPanel(titles: string[], more: object = {}) {
  vi.stubGlobal('indexedDB', new FakeDb().factory());
  cleanUp.push(() => vi.unstubAllGlobals());
  const site = await mock(songsOf(titles.map((name) => ({ name }))));
  const timers = { setInterval: (f: () => void, ms: number) => setInterval(f, ms / 10), clearInterval: (t: NodeJS.Timeout) => clearInterval(t) };
  const p = await panel(site, (t) => ({ ...LIBRARY, ...timers, opener: t.openlabHandle, ...more }));
  const studio = Object.assign(p.openlab.self, { opener: null, ...timers }) as unknown as Window;
  const db = new ProjectDb();
  const tab = p.bandlabHandle as Window;
  const main = () => p.body.all().find((e) => /^Bring .*over$/.test(e.textContent))!;
  return {
    ...p, site, db, studio, tab, main, types: () => p.log.map(({ data }) => data.type),
    wait: (deleted: string[] = []) => { db.deletedAtBandlab = async () => deleted; return awaitHello(studio, tab, new AbortController().signal); },
    receive: (chosen?: string[]) => receiveLibrary(studio, db, deps, () => {}, new AbortController().signal, tab, undefined, chosen),
  };
}

test('asked by the studio that opened this tab, it sends all songs there without another press or tab, and no deleted one', async () => {
  const p = await askedPanel(['Tune', 'Deleted']);
  expect(await p.wait(['song-000002'])).toBe(true);
  expect(await p.receive()).toBeNull();
  await expect.poll(p.status).toBe('1 of 1 songs are in OpenLabanda.Studio. Go on in its tab.');
  expect(p.opened).toEqual([]);
  expect(p.log.find(({ data }) => data.type === 'library')!.data).toMatchObject({ auto: true, songs: [{ id: 'song-000001', revisionId: 'rev-000001' }] });
  expect(p.site.calls.some((c) => c.path.includes('song-000002')), 'not even looked up').toBe(false);
  expect(p.site.isPaced()).toBe(true);
  expect(p.frames).toHaveLength(1);
});

test('a replacement window only looks up the chosen songs and asks again if the choice was lost', async () => {
  const p = await askedPanel(['Leave out', 'Bring']);
  await p.wait();
  expect(await p.receive(['song-000002'])).toBeNull();
  expect(p.site.calls.some((c) => c.path.includes('song-000001'))).toBe(false);
  expect(p.log.find(({ data }) => data.type === 'library')!.data).toMatchObject({ auto: false, songs: [{ id: 'song-000002' }] });
  const next = await askedPanel(['Leave out']);
  await next.wait();
  expect(await next.receive([])).toContain('choosing songs');
  expect(next.types()).not.toContain('library');
});

test('without the right answer it is the panel as always, which opens a tab of its own', async () => {
  const p = await askedPanel(['Tune']);
  // The studio doesn't wait. Others may say what they like.
  p.bandlab.hear({}, OPENLAB, { openlab: 1, type: 'go', deleted: [] });
  p.bandlab.hear(p.openlabHandle, 'https://evil.test', { openlab: 1, type: 'go', deleted: [] });
  await expect.poll(() => (p.main() as { disabled?: boolean } | undefined)?.disabled).toBe(false);
  expect(p.types()).toEqual(['hello', 'hello', 'hello']);
  void p.main().click();
  expect(p.opened, 'during the click itself').toEqual([`${OPENLAB}/studio/#receive-library`]);
});

test('songs can be chosen instead, and then go into the same tab', async () => {
  const p = await askedPanel(['Tune', 'Deleted']);
  p.onPost((data) => { if (data.type === 'library' && data.auto) queueMicrotask(() => void p.find('Choose songs instead').click()); });
  await p.wait(['song-000002']);
  expect(await p.receive()).toContain('choosing songs');
  await expect.poll(() => p.main().hidden).toBe(false);
  const boxes = p.body.all().filter((e) => (e as { type?: string }).type === 'checkbox') as (Element & { checked: boolean })[];
  expect(boxes.map((b) => b.checked)).toEqual([true, false]);
  const again = p.wait();
  void p.main().click();
  expect(await again).toBe(true);
  expect(await p.receive()).toBeNull();
  expect(p.log.findLast(({ data }) => data.type === 'hello')!.data.chosen).toEqual(['song-000001']);
  expect(p.log.findLast(({ data }) => data.type === 'library')!.data).toMatchObject({ auto: false, songs: [{ revisionId: 'rev-000001' }] });
  expect(p.opened).toEqual([]);
});

test('another press after the end brings what is new, and one while songs are chosen changes nothing', async () => {
  const p = await askedPanel(['Tune']);
  await p.wait();
  expect(await p.receive()).toBeNull();
  await expect.poll(p.status).toContain('Go on in its tab.');
  const [first] = p.body.children;
  const again = p.wait();
  p.press();
  expect(await again).toBe(true);
  p.onPost((data) => { if (data.type === 'library') queueMicrotask(() => void p.body.all().findLast((e) => e.textContent === 'Choose songs instead')!.click()); });
  expect(await p.receive()).toContain('choosing songs');
  expect(p.log.filter(({ data }) => data.type === 'library').map(({ data }) => data.auto)).toEqual([true, true]);
  expect(first!.tag, 'one window').toBe('removed');
  await new Promise((r) => setTimeout(r, 20));
  const said = p.log.length;
  p.press();
  await new Promise((r) => setTimeout(r, 20));
  expect([p.log.length, p.opened]).toEqual([said, []]);
});

test('when another tab of the studio is at it, it says so and lists nothing', async () => {
  const alert = vi.fn();
  const p = await askedPanel(['Tune'], { alert });
  p.bandlab.hear(p.openlabHandle, OPENLAB, { openlab: 1, type: 'taken' });
  await expect.poll(() => alert.mock.calls.flat()).toEqual([expect.stringContaining('already coming over in another tab')]);
  expect([p.body.children.length, p.site.calls.length]).toEqual([0, 0]);
});

test.each(['Stop', 'the studio'])('a stop by %s also ends the list', async (by) => {
  let names: string[] = [];
  const p = await askedPanel(['Tune'], { performance: { getEntriesByType: () => names.map((name) => ({ name })) } });
  await p.wait();
  const over = p.receive();
  await expect.poll(p.status).toContain('Sign in here');
  if (by === 'Stop') await p.find('Stop').click(); else p.bandlab.hear(p.openlabHandle, OPENLAB, { openlab: 1, type: 'cancel' });
  await expect.poll(p.status).toContain('Close this and start the exporter again.');
  expect(await over).toContain('stopped in BandLab');
  names = [`${BANDLAB}/api/v1.3/users/${ME}/songs?limit=30`];
  await new Promise((r) => setTimeout(r, 100));
  expect([p.site.calls.length, p.frames.length]).toEqual([0, 0]);
});

test('before the sign-in it says so, asks for nothing, and goes on by itself after it', async () => {
  let names: string[] = [];
  const p = await askedPanel(['Tune'], { performance: { getEntriesByType: () => names.map((name) => ({ name })) } });
  await p.wait();
  const over = p.receive();
  await expect.poll(p.status).toContain('Sign in here, and your songs come over by themselves');
  expect([p.site.calls.length, p.frames.length]).toEqual([0, 0]);
  names = [`${BANDLAB}/api/v1.3/users/${ME}/songs?limit=30`];
  expect(await over).toBeNull();
});

test('leaving the page tells the studio that more may follow', async () => {
  const p = await askedPanel(['Tune']);
  p.onPost((data) => { if (data.type === 'library') queueMicrotask(p.bandlab.leave); });
  await p.wait();
  expect(await p.receive()).toContain('went to another page');
});

test('the extension stays silent on every page that the studio isn\'t waiting for', async () => {
  const site = await mock();
  const alone = await panel(site, { ...LIBRARY, openlabandaQuiet: true });
  expect([alone.body.children.length, alone.log.length]).toEqual([0, 0]);
  const p = await askedPanel(['Tune'], { openlabandaQuiet: true });
  await expect.poll(() => p.types().length).toBeGreaterThan(5);
  expect([p.body.children.length, new Set(p.types())]).toEqual([0, new Set(['hello'])]);
  expect(await p.wait()).toBe(true);
  expect(await p.receive()).toBeNull();
});
