/** Splice in the Sounds panel, with a pretend server function: signing in, searching, and getting a sound for a credit. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attribute, closeAll, fire, press, refresh, show } from './dock-kit.ts';
import { FakeDb, openFake } from './fake-db.ts';
import { encodeWav } from '../src/export/wav.ts';
import { newProject } from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';
import type { AudioRegion } from '../src/model/types.ts';

vi.stubEnv('VITE_SPLICE_URL', '');
vi.stubEnv('VITE_DOORMAN_URL', 'https://doorman.test/api');
const disks = new Map<string, ReturnType<typeof openFake>>();
vi.stubGlobal('indexedDB', { open: (name: string, version: number) => {
  if (!disks.has(name)) disks.set(name, openFake(new FakeDb()));
  return disks.get(name)!.open(name, version);
} });
vi.stubGlobal('location', new URL('https://studio.test/?splice#song/1'));

const account = await import('../src/splice/account.ts');
const { readCompatible, readDescribed } = await import('../src/splice/answers.ts');
const { describing } = await import('../src/splice/search.ts');
const { default: SpliceSearch } = await import('../src/ui/sounds/SpliceSearch.tsx');
const { default: SoundsPanel } = await import('../src/ui/sounds/SoundsPanel.tsx');
const { useSounds } = await import('../src/ui/sounds/state.ts');
const { recordingOf, useSpliceSounds } = await import('../src/ui/sounds/spliceGet.ts');
const { addSound } = await import('../src/ui/sounds/put.ts');
const { startDrag } = await import('../src/ui/sounds/drag.ts');
const { readMine, useMine } = await import('../src/ui/sounds/mine.ts');
const { stopListening, useListening } = await import('../src/ui/sounds/listen.ts');
const { DialogHost, closeDialog } = await import('../src/ui/dialogs/ask.tsx');
const { MenuHost } = await import('../src/ui/controls.tsx');
const { db } = await import('../src/ui/session.ts');
const { useToasts } = await import('../src/ui/toast.ts');

const KEY = 'openlab:splice';
const kept = () => JSON.parse(localStorage.getItem(KEY) ?? 'null');
const ID = 'C0FFEE00-1111-4222-8333-444455556666', id = ID.toLowerCase();
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const wav = (seconds: number) => {
  const buffer = new AudioBuffer({ length: seconds * 44100, numberOfChannels: 1, sampleRate: 44100 });
  buffer.copyToChannel(Float32Array.from({ length: buffer.length }, (_, i) => 0.3 * Math.sin(i / 20)), 0);
  return encodeWav(buffer, 16);
};
const warm = { asset_uuid: ID, name: 'Packs/x/warm_loop.wav', pack: { name: 'Dusty' }, asset_category: 'loop', bpm: 90, key: 'a', scale: 'minor', duration: 5300, tags: ['guitar', 'lo-fi'], splice_url: 'https://splice.com/sounds/x', preview_url: 'https://audio.example.com/p.mp3' };
const listed = (sounds: object[]) => ({ structuredContent: { results: sounds } });

type Ask = { do: string; tool?: string; args?: Record<string, unknown>; [k: string]: unknown };
let asked: (Ask & { token: string | null })[];
let server: (ask: Ask, token: string | null) => Response | Promise<Response>;
const no = (status: number, error: string) => Response.json({ error }, { status });
const sound = () => new Response(wav(2), { headers: { 'content-type': 'audio/wav', 'content-disposition': 'attachment; filename*=UTF-8\'\'warm.WAV' } });
const gets = () => asked.filter((a) => a.do === 'get').length;
const errors = () => useToasts.getState().toasts.filter((t) => t.tone === 'error').map((t) => t.text);

beforeEach(async () => {
  asked = [];
  server = (a) => (a.do === 'get' ? sound() : Response.json(listed([warm])));
  vi.stubGlobal('fetch', async (to: string, init: RequestInit) => {
    expect(to).toBe('https://doorman.test/api/splice');
    const about = JSON.parse(String(init.body)) as Ask, token = new Headers(init.headers).get('authorization');
    asked.push({ ...about, token });
    return server(about, token);
  });
  for (const x of ['error', 'debug'] as const) vi.spyOn(console, x).mockImplementation(() => {});
  useStudio.getState().open({ ...newProject('Song'), bpm: 100, key: 'F#m' });
  localStorage.setItem(KEY, JSON.stringify({ client: 'c', access: 'old', refresh: 'r' }));
  account.useSplice.setState({ signedIn: true });
  await readMine();
});
afterEach(async () => {
  closeDialog();
  closeAll();
  for (const s of await db.sounds()) await db.deleteSound(s.id);
  await readMine();
  useToasts.setState({ toasts: [] });
  vi.restoreAllMocks();
});

describe('signing in', () => {
  const page = () => ({ opener: {} as unknown, close: vi.fn(), location: { replace: vi.fn() } });
  const say = (data: object) => { const c = new BroadcastChannel('openlab-splice'); c.postMessage(data); setTimeout(() => c.close(), 50); };
  beforeEach(() => { account.signOut(); });

  it('uses PKCE and a state, and takes only the answer with that state', async () => {
    const w = page();
    vi.stubGlobal('open', () => w);
    server = (a) => Response.json(a.do === 'register' ? { client: 'c1' } : { access: 'a1', refresh: 'r1' });
    const done = account.signIn();
    expect(w.opener).toBeNull();
    await vi.waitFor(() => expect(w.location.replace).toHaveBeenCalled());
    const to = new URL(w.location.replace.mock.calls[0]![0]), q = Object.fromEntries(to.searchParams);
    expect([to.origin + to.pathname, q]).toEqual(['https://mcp.splice.com/oauth/authorize', expect.objectContaining({ client_id: 'c1', redirect_uri: 'https://studio.test/splice.html', code_challenge_method: 'S256', response_type: 'code' })]);
    say({ state: 'another', code: 'theirs' });
    await new Promise((r) => { setTimeout(r, 60); });
    expect(asked.map((a) => a.do)).toEqual(['register']);
    say({ state: q.state, code: 'mine' });
    expect(await done).toBe(true);
    const sent = asked[1]!;
    expect(sent).toMatchObject({ do: 'token', code: 'mine', client: 'c1' });
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sent.verifier as string));
    expect(Buffer.from(hash).toString('base64url')).toBe(q.code_challenge);
    expect(kept()).toEqual({ client: 'c1', access: 'a1', refresh: 'r1' });
    account.signOut();
    expect([kept(), account.useSplice.getState().signedIn]).toEqual([null, false]);
  });

  it('keeps Splice sign-in out of the Android app', () => {
    const original = document;
    vi.stubGlobal('document', { ...document, documentElement: { dataset: { openlabanda: 'https://www.bandlab.com' } } });
    try { expect(show(SpliceSearch, {}).find('Sign in to Splice')).toBeUndefined(); }
    finally { vi.stubGlobal('document', original); }
  });

  it('says so when the window is blocked or Splice says no', async () => {
    const p = show(SpliceSearch, {});
    expect(p.text()).toContain('Searching is free; each new sound uses one of your credits.');
    vi.stubGlobal('open', () => null);
    fire(p.get('Sign in to Splice'), 'onClick');
    await vi.waitFor(() => { refresh(); expect(p.text()).toContain('Allow pop-ups for this page'); });
    const w = page();
    vi.stubGlobal('open', () => w);
    server = () => Response.json({ client: 'c1' });
    fire(p.get('Sign in to Splice'), 'onClick');
    await vi.waitFor(() => expect(w.location.replace).toHaveBeenCalled());
    say({ state: new URL(w.location.replace.mock.calls[0]![0]).searchParams.get('state'), error: 'access_denied' });
    await vi.waitFor(() => { refresh(); expect(p.text()).toContain('You weren\'t signed in'); });
    expect([w.close.mock.calls.length, kept()]).toEqual([1, null]);
  });
});

describe('the token', () => {
  it('of another account that was signed in meanwhile isn\'t used for what the first one asked', async () => {
    server = () => { localStorage.setItem(KEY, JSON.stringify({ client: 'other', access: 'theirs' })); return no(401, 'Out.'); };
    await expect(account.ask({ do: 'get', asset_uuid: id })).rejects.toThrow('Another Splice account');
    expect([asked.length, kept().access]).toEqual([1, 'theirs']);
  });
  it('is renewed once for several calls, which are then asked again', async () => {
    server = (a, token) => (a.do === 'token' ? Response.json({ access: 'new', refresh: 'r2' }) : token === 'Bearer new' ? Response.json({}) : no(401, 'Out.'));
    await Promise.all([1, 2, 3].map(() => account.ask({ do: 'call' })));
    expect(asked.filter((a) => a.do === 'token')).toHaveLength(1);
    expect(kept()).toEqual({ client: 'c', access: 'new', refresh: 'r2' });
  });
  it('is forgotten when Splice takes no new one, but not without a line', async () => {
    server = (a) => { if (a.do === 'token') throw new TypeError('Failed to fetch'); return no(401, 'Out.'); };
    await expect(account.ask({ do: 'call' })).rejects.toThrow('can\'t be reached');
    expect(kept()).toMatchObject({ access: 'old' });
    server = () => no(401, 'Splice signed you out. Sign in again.');
    await expect(account.ask({ do: 'call' })).rejects.toThrow('Splice signed you out.');
    expect([kept(), account.useSplice.getState().signedIn]).toEqual([null, false]);
  });
});

describe('what is asked and answered', () => {
  it('takes key and tempo from the song only when it should fit', () => {
    const song = { bpm: 100, key: 'F#m' };
    expect(describing(' rain ', { type: 'loop', fits: true, sort: 'recency' }, song, 2)).toEqual({ query: 'rain', page: 2, sort: 'recency', type: 'loop', bpm_min: 85, bpm_max: 115, key: 'F#', scale: 'minor' });
    expect(describing('rain', { type: '', fits: true, sort: 'relevance' }, { bpm: 90, key: null }, 1)).toEqual({ query: 'rain', page: 1, sort: 'relevance', bpm_min: 76, bpm_max: 104 });
    expect(describing('rain', { type: 'oneshot', fits: true, sort: 'relevance' }, song, 1)).not.toHaveProperty('bpm_min');
    expect(describing('rain', { type: '', fits: false, sort: 'relevance' }, song, 1)).toEqual({ query: 'rain', page: 1, sort: 'relevance' });
  });
  it('reads the three forms alike', () => {
    const text = `Found 1 sound:\n\n1. **warm_loop.wav**\n   - Pack: Dusty\n   - Type: loop\n   - BPM: 90 | Key: A minor\n   - Duration: 5.3s\n   - Tags: guitar, lo-fi\n   - Asset UUID: ${ID}\n   - [Splice link](https://splice.com/sounds/x)\n   - Preview: https://audio.example.com/p.mp3\n`;
    const all = [listed([warm]), { content: [{ type: 'text', text: JSON.stringify({ results: [warm] }) }] }, { content: [{ type: 'text', text }] }].map((a) => readDescribed(a));
    const one = { id, name: 'warm_loop', pack: 'Dusty', type: 'loop', bpm: 90, key: 'Am', keyText: 'Am', seconds: 5.3, tags: ['guitar', 'lo-fi'], page: 'https://splice.com/sounds/x', preview: 'https://audio.example.com/p.mp3', shift: null };
    for (const a of all) expect(a).toEqual({ sounds: [one], more: false });
    expect(readCompatible({ content: [{ type: 'text', text: `${text}   - Pitch by -3 semitones` }] })[0]!.shift).toBe(-3);
  });
  it('fails clearly, and tells nothing found from not understood', () => {
    expect(readDescribed({ structuredContent: { results: [] } }).sounds).toEqual([]);
    expect(readDescribed({ content: [{ type: 'text', text: 'No matching sounds found.' }] }).sounds).toEqual([]);
    for (const a of [{}, { structuredContent: { hello: 1 } }, { structuredContent: { results: [{ a: 1 }] } }, { content: [{ type: 'text', text: 'Hello there' }] }, { content: 'x' }]) {
      expect(() => readDescribed(a)).toThrow('Splice answered in a way this version doesn\'t understand yet.');
    }
  });
  it('offers only safe addresses, and doesn\'t take a lone note for a major key', () => {
    const [bad] = readDescribed(listed([{ ...warm, scale: undefined, splice_url: 'https://splice.com.evil.test/', url: 'javascript:alert(1)', preview_url: 'http://a.test/x.mp3' }])).sounds;
    expect(bad).toMatchObject({ page: null, preview: null, key: null, keyText: 'A' });
  });
});

describe('the view', () => {
  const open = async () => {
    const p = show(SpliceSearch, {}), dialogs = show(DialogHost, {});
    const field = p.get('Search Splice');
    field.value = 'warm guitar';
    fire(field, 'onChange');
    fire(p.all('form')[0]!, 'onSubmit');
    await vi.waitFor(() => { refresh(); expect(p.all('[role="row"]').length).toBeGreaterThan(0); });
    return { p, dialogs, row: () => p.all('[role="row"]')[0]! };
  };
  const wait = (check: () => void) => vi.waitFor(() => { refresh(); check(); });

  it('is not there without a server function', async () => {
    vi.resetModules();
    vi.stubEnv('VITE_DOORMAN_URL', '');
    expect((await import('../src/splice/account.ts')).spliceAvailable).toBe(false);
    vi.stubEnv('VITE_DOORMAN_URL', 'https://doorman.test/api');
  });

  it('shows results, loads more, and looks for similar ones', async () => {
    server = (a) => Response.json(listed(a.args!.page === 1 ? Array.from({ length: 10 }, (_, i) => ({ ...warm, asset_uuid: uuid(i) })) : [{ ...warm, asset_uuid: uuid(9) }, { ...warm, asset_uuid: uuid(10) }]));
    const { p, row } = await open(), menu = show(MenuHost, {});
    expect(attribute(row(), 'aria-label')).toBe('warm_loop, Dusty, 90 bpm, Am, 0:05.3, guitar, lo-fi');
    fire(p.get('More'), 'onClick');
    await wait(() => expect(p.all('[role="row"]')).toHaveLength(11));
    expect(p.find('More')).toBeUndefined();
    fire(p.get('More for warm_loop'), 'onClick');
    fire(menu.get('Similar sounds'), 'onClick');
    expect(asked.at(-1)).toMatchObject({ tool: 'find_similar_sounds', args: { asset_uuid: uuid(0) } });
    await wait(() => expect(p.text()).toContain('Similar to “warm_loop”'));
    expect(gets()).toBe(0);
  });

  it('plays a preview by itself, and links to Splice where there is none', async () => {
    const made: { src: string; volume: number; paused: boolean }[] = [];
    vi.stubGlobal('Audio', class { volume = 1; paused = true; constructor(readonly src: string) { made.push(this); } play() { this.paused = false; return Promise.resolve(); } pause() { this.paused = true; } });
    server = () => Response.json(listed([warm, { ...warm, asset_uuid: uuid(2), preview_url: 'https://audio.example.com/2.mp3' }, { ...warm, asset_uuid: uuid(3), preview_url: null }]));
    const { p, row } = await open();
    fire(row(), 'onClick');
    expect([made.length, made[0]!.src, made[0]!.volume, made[0]!.paused]).toEqual([1, warm.preview_url, 0.8, false]);
    press(row(), 'ArrowDown');
    expect(made.map((m) => m.paused)).toEqual([true, false]);
    // The panel's other listening ends it, and the other way round.
    stopListening();
    expect([made[1]!.paused, useSpliceSounds.getState().playing]).toEqual([true, null]);
    useListening.setState({ id: 'other' });
    fire(row(), 'onClick');
    expect(useListening.getState().id).toBeNull();
    const [a] = p.all('a');
    expect([attribute(a!, 'href'), attribute(a!, 'rel'), attribute(a!, 'aria-label')]).toEqual([warm.splice_url, 'noopener noreferrer', 'Hear it on Splice: warm_loop']);
    expect(gets()).toBe(0);
  });

  it('asks about the credit, gets it once, keeps it in Your sounds and puts it into the song', async () => {
    const { p, dialogs, row } = await open();
    const press = () => fire(p.get('Add to the song: warm_loop'), 'onClick');
    press();
    press();
    await wait(() => expect(dialogs.text()).toContain('This uses one of your Splice credits, unless you already have this sound.'));
    expect(gets()).toBe(0);
    fire(dialogs.all('[type="checkbox"]')[0]!, 'onChange', { target: { checked: true } });
    fire(dialogs.get('Get it'), 'onClick');
    const clips = () => useStudio.getState().project.tracks.flatMap((t) => t.regions) as AudioRegion[];
    await wait(() => expect(clips()).toHaveLength(2));
    expect([gets(), errors()]).toEqual([1, []]);
    // Two seconds as measured, not 5.3 as Splice said, and from A minor to F# minor. The empty song takes its tempo.
    expect(clips()[0]).toMatchObject({ assetId: id, playbackRate: 1, pitchShift: -3 });
    expect(clips()[0]!.duration).toBeCloseTo(2, 3);
    expect(useStudio.getState().project).toMatchObject({ bpm: 90, key: 'F#m' });
    expect(await db.sounds()).toMatchObject([{ id, name: 'warm_loop', tags: ['guitar', 'lo-fi', 'Splice'], bpm: 90, key: 'Am', follows: true, duration: 2, ext: 'wav' }]);
    expect(attribute(row(), 'aria-label')).toContain('You have it');
    // From now on without Splice, and others without the question.
    press();
    await wait(() => expect(clips()).toHaveLength(3));
    expect([gets(), kept().sure]).toEqual([1, true]);
  });

  it('a failure that may have cost a credit is told, and nothing is tried again by itself', async () => {
    account.beSure();
    const { p } = await open();
    server = () => no(502, 'Splice doesn\'t answer right now.');
    fire(p.get('Add to the song: warm_loop'), 'onClick');
    await wait(() => expect(errors()).toEqual(['Splice doesn\'t answer right now. This may already have used a credit. Asking for the same sound again is free.']));
    const [found] = readDescribed(listed([warm])).sounds;
    // As a pad of the Looper does, whenever the tempo changes.
    const pad = recordingOf(found!);
    for (let i = 0; i < 3; i++) await expect(pad.file()).rejects.toThrow('may already have used a credit');
    expect(gets()).toBe(2);
    server = () => no(402, 'Your Splice plan has no credits left.');
    await expect(recordingOf(found!).file()).rejects.toThrow(/left\.$/);
    expect([await db.sounds(), useSpliceSounds.getState().getting]).toEqual([[], []]);
  });

  it('dropped and then cancelled, nothing happens', async () => {
    const { dialogs, row } = await open();
    const setData = vi.fn();
    fire(row(), 'onDragStart', { dataTransfer: { setData } } as never);
    expect(setData).toHaveBeenCalledWith('application/x-openlab-sound', id);
    expect(gets()).toBe(0);
    startDrag({ dataTransfer: { setData } } as never, recordingOf(readDescribed(listed([warm])).sounds[0]!));
    const before = useStudio.getState().project, settled = vi.fn();
    addSound(recordingOf(readDescribed(listed([warm])).sounds[0]!), { time: 1 } as never).then(settled, settled);
    await wait(() => expect(dialogs.find('Cancel')).toBeDefined());
    fire(dialogs.get('Cancel'), 'onClick');
    await new Promise((r) => { setTimeout(r, 50); });
    expect([gets(), settled.mock.calls.length, errors(), useStudio.getState().project === before, dialogs.text()]).toEqual([0, 0, [], true, '']);
    expect(useMine.getState().sounds).toEqual([]);
  });
});

it('has its own search field in the panel, beside the folder on this computer', () => {
  useSounds.setState({ open: true, splice: true });
  const p = show(SoundsPanel, { placeOf: () => undefined });
  const fields = () => p.all('input[type="search"]').map((x) => attribute(x, 'aria-label'));
  fire(p.get('Splice'), 'onClick');
  expect(fields()).toEqual(['Search Splice']);
  fire(p.get('On this computer'), 'onClick');
  expect(fields()).toEqual(['Search sounds']);
});
