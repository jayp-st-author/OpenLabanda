/** The Library: finding songs, what a row offers, and listening without opening. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attribute, closeAll, fire, refresh, settle, show, type Shown, Stand } from './dock-kit.ts';
import { FakeDb, openFake } from './fake-db.ts';
import { addRegion, addTrack, newAudioRegion, newMastering, newProject, newTrack, soundSignature } from '../src/model/ops.ts';
import type { Project } from '../src/model/types.ts';
import { encodeWav } from '../src/export/wav.ts';
import { madeUpSong } from './fill-library.ts';
import type { MenuItem } from '../src/ui/controls.tsx';

Object.assign(globalThis, { location: { origin: '', pathname: '' } });
Object.assign(Stand.prototype, { showModal() {}, close() {} });
/** Plays nothing, but says what it would. */
class Sound extends EventTarget {
  static all: Sound[] = [];
  src = ''; volume = 1; currentTime = 0; duration = 2; paused = true;
  constructor() { super(); Sound.all.push(this); }
  private set(paused: boolean) { if (paused === this.paused) return; this.paused = paused; this.dispatchEvent(new Event(paused ? 'pause' : 'play')); }
  async play() { this.set(false); }
  pause() { this.set(true); }
  removeAttribute() { this.src = ''; }
}
Object.assign(globalThis, { Audio: Sound });

const { db } = await import('../src/ui/session.ts');
const exporting = await import('../src/ui/exporting.ts');
const { Home, useHome } = await import('../src/ui/home/Home.tsx');
const { useListening } = await import('../src/ui/home/listen.ts');
const { arrange, entriesOf, lineOf } = await import('../src/ui/home/songs.ts');
const { Row } = await import('../src/ui/home/Row.tsx');
const { openSaved, closeSong } = await import('../src/ui/song.ts');
const { useStudio } = await import('../src/model/store.ts');
const { DialogHost } = await import('../src/ui/dialogs/ask.tsx');
const { MenuHost } = await import('../src/ui/overlays.tsx');
const { useToasts } = await import('../src/ui/toast.ts');

const tone = (level: number) => {
  const buffer = new AudioBuffer({ length: 44100, numberOfChannels: 1, sampleRate: 44100 });
  buffer.copyToChannel(Float32Array.from({ length: 44100 }, (_, i) => level * Math.sin(i / 10)), 0);
  return encodeWav(buffer, 16);
};
function song(name: string, change: Partial<Project> = {}): Project {
  const t = newTrack('audio', 'Voice');
  let p = addTrack({ ...newProject(name), assets: { x: { id: 'x', name: 'x', kind: 'audio', ext: 'wav', duration: 1 } } }, t);
  p = addRegion(p, t.id, newAudioRegion('x', 0, 1, 'x'));
  return { ...p, ...change };
}
const imported = (name: string): Project => {
  const p = song(name, { origin: { app: 'bandlab', revisionId: 'r', importedAt: '2026-01-01', mixdownAssetId: 'mix', notes: [], modifiedAt: '2020-02-03T00:00:00Z', people: ['Zoé Ray', 'Ben', 'Cleo'] } });
  p.assets.mix = { id: 'mix', name: 'mix', kind: 'audio', ext: 'm4a', duration: 1 };
  return { ...p, exactMix: { assetId: 'mix', delay: 0, signature: soundSignature(p), masterVolume: 1, untouched: p } };
};
const blobs = new Map<string, Blob>();
beforeEach(() => {
  vi.stubGlobal('indexedDB', openFake(new FakeDb()));
  Object.assign(db, { db: null });
  blobs.clear();
  let n = 0;
  // The engine has addresses of its own, for its processors.
  const real = URL.createObjectURL.bind(URL);
  vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => { if (!(b as Blob).type.startsWith('audio/')) return real(b as Blob); const to = `blob:${n++}`; blobs.set(to, b as Blob); return to; });
  useHome.setState({ view: 'all', sort: 'changed', search: '' });
  useToasts.setState({ toasts: [] });
});
afterEach(() => { closeAll(); vi.restoreAllMocks(); });

const later = async () => { await new Promise((r) => { setTimeout(r, 40); }); await settle(); };
const until = (check: () => unknown) => expect.poll(async () => { await later(); return check(); });
const home = async (): Promise<Shown> => { const s = show(Home, { openFiles() {} }); await until(() => s.all('p').length).toBeGreaterThan(0); await until(() => s.text().includes('MB') || /\d+ songs?/.test(s.text())).toBe(true); return s; };
const names = (s: Shown) => s.all('span').filter((el) => attribute(el, 'className') === 'home-name').map((el) => el.fiber.props.children);
const menu = (s: Shown, name: string) => (s.get(name).fiber.parent!.props.items as () => MenuItem[])();
const labels = (items: MenuItem[]) => items.map((i) => (i === 'line' ? '-' : 'label' in i ? i.label : i.heading));
const choose = (items: MenuItem[], label: string) => (items.find((i) => typeof i === 'object' && 'label' in i && i.label === label) as { run(): void }).run();
const wait = () => new Promise((r) => { setTimeout(r, 5); });

it('searches names and people without accents, and sorts, an unchanged import by BandLab\'s date', async () => {
  for (const p of [song('Song 10'), imported('Café'), song('Song 9')]) { await db.save(p); await wait(); }
  const s = await home();
  expect(names(s)).toEqual(['Song 9', 'Song 10', 'Café']);
  // Only what came from BandLab says so, also to a screen reader.
  const marks = s.all('span').filter((el) => attribute(el, 'className') === 'home-from');
  expect(marks.map((el) => [attribute(el.children[0]!, 'children'), (attribute(el, 'children') as unknown[])[1]])).toEqual([['From ', 'BandLab']]);
  expect(s.text()).toMatch(/Zoé Ray \+ 2 others · .*2020 · 0:01 · 120 BPM/);
  const type = (value: string) => fire(s.get('Search songs and people'), 'onChange', { target: { value } });
  type('cafe'); expect(names(s)).toEqual(['Café']);
  type('ZOE ray'); expect(names(s)).toEqual(['Café']);
  type('nobody'); expect([names(s), s.text().includes('Nothing here matches')]).toEqual([[], true]);
  type('');
  choose(menu(s, 'Sort by: Last changed'), 'Name'); refresh();
  expect(names(s)).toEqual(['Café', 'Song 9', 'Song 10']);
  choose(menu(s, 'Sort by: Name'), 'Newest'); refresh();
  expect(names(s)).toEqual(['Song 9', 'Café', 'Song 10']);
  useHome.setState({ view: 'bandlab' }); refresh();
  expect(names(s)).toEqual(['Café']);
});

it('puts songs that are here and online in one row', () => {
  const online = [{ id: 'o1', name: 'Ours', owner: 'Anna', role: 'owner' as const, at: 50 }, { id: 'o2', name: 'Theirs', owner: 'Ben', role: 'listener' as const, at: 70 }];
  const all = entriesOf([{ id: 'a', name: 'Old name', savedAt: 60 }, { id: 'b', name: 'Mine', savedAt: 10 }], online, [{ id: 'a', song: 'o1' }, { id: 'b', song: 'gone' }]);
  const seen = (view: Parameters<typeof arrange>[1]) => arrange(all, view, 'changed', '').map((e) => [e.name, e.id]);
  expect(seen('all')).toEqual([['Theirs', null], ['Ours', 'a'], ['Mine', 'b']]);
  expect([seen('shared'), seen('together')]).toEqual([[['Theirs', null]], [['Ours', 'a']]]);
  expect(arrange(all, 'all', 'changed', 'ben').map((e) => e.name)).toEqual(['Theirs']);
  expect(lineOf(all.find((e) => e.name === 'Theirs')!)).toMatch(/^Ben · .* · Online, listen only$/);
});

it('has the song worked on last on top, also when nobody hears the change, and one click opens it', async () => {
  const [mine, heard] = [song('Mine'), imported('Heard only')];
  for (const p of [heard, song('Older'), mine]) { await db.save(p); await wait(); }
  const s = await home();
  expect(names(s)).toEqual(['Mine', 'Older', 'Heard only']);
  s.close();
  // It was opened and changed where nobody hears it.
  const silent = newTrack('audio', 'Silent');
  await db.save(addTrack(heard, silent));
  const next = await home();
  expect(names(next)).toEqual(['Heard only', 'Mine', 'Older']);
  const load = vi.spyOn(db, 'load').mockRejectedValue(new Error('enough'));
  fire(next.all('button').find((b) => attribute(b, 'className') === 'home-open')!, 'onClick');
  await until(() => load.mock.calls).toEqual([[heard.id]]);
});

it.each(['wide', 'phone'] as const)('draws 300 stored songs soon after asking for them on %s', async (size) => {
  await Promise.all(Array.from({ length: 300 }, (_, i) => db.save(madeUpSong(i))));
  const { useView } = await import('../src/ui/session.ts');
  useView.setState({ size });
  const list = vi.spyOn(db, 'list');
  const from = performance.now();
  const s = show(Home, { openFiles() {} });
  while (names(s).length < 300) { await new Promise((r) => { setTimeout(r); }); await settle(); }
  const took = performance.now() - from;
  console.info(`${size}: 300 songs from the storage to their rows: ${Math.round(took)} ms`);
  const rows = s.all('li');
  const props = rows.map((r) => r.fiber.props);
  const body = s.all('div').find((d) => attribute(d, 'className') === 'home-body')!;
  body.scrollTop = 64;
  fire(body, 'onScroll');
  expect(rows).toHaveLength(300);
  expect(rows.filter((r, i) => props[i] !== r.fiber.props)).toHaveLength(0);
  useView.setState({ size: 'wide' });
  expect(list).toHaveBeenCalledOnce();
  // Far above what it takes, for slow and busy computers.
  expect(took).toBeLessThan(5000);
});

it('is quick with 300 songs', () => {
  const songs = Array.from({ length: 300 }, (_, i) => ({ id: `${i}`, name: `Song ${i}`, savedAt: i }));
  const from = performance.now();
  for (let i = 0; i < 10; i++) arrange(entriesOf(songs, [], []), 'all', 'name', 'song 2');
  expect((performance.now() - from) / 10).toBeLessThan(50);
});

it('shows the list before sizes are known', async () => {
  await db.save(song('One'));
  vi.spyOn(db, 'deleted').mockImplementation(() => new Promise(() => {}));
  expect(names(await home())).toEqual(['One']);
});

it('says so when the songs can\'t be read, instead of looking empty, and tries again', async () => {
  await db.save(song('One'));
  const list = vi.spyOn(db, 'list').mockRejectedValueOnce(new Error('The storage is broken.'));
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
  const s = show(Home, { openFiles() {} });
  await until(() => s.text()).toContain('Your songs can\'t be shown right now. The storage is broken.');
  expect(s.text()).not.toMatch(/0 songs|can move in/);
  list.mockRestore(); quiet.mockRestore();
  fire(s.get('Try again'), 'onClick');
  await until(() => names(s)).toEqual(['One']);
  expect(s.text()).not.toContain('can\'t be shown');
});

it('has a menu for each song, also by right-click', async () => {
  await db.save(imported('Café'));
  const [host, list, s] = [show(DialogHost, {}), show(MenuHost, {}), await home()];
  const more = () => menu(s, 'More for Café');
  expect(labels(more())).toEqual(['Open', 'Version history', 'Rename', 'Change picture', 'Duplicate', 'Save as project file', 'Download WAV', 'Download MP3', '-', 'Delete']);
  const click = fire(s.all('li')[0]!, 'onContextMenu', { clientX: 5, clientY: 6 });
  expect([click.prevented, !!list.get('Change picture')]).toEqual([true, true]);
  await db.setCover((await db.list())[0]!.id, 'data:image/png;base64,AA==');
  choose(more(), 'Duplicate');
  await until(() => names(s).length).toBe(2);
  expect(labels(more())).toContain('Remove picture');
  expect(s.all('img').map((el) => attribute(el, 'src'))).toEqual(['data:image/png;base64,AA==', 'data:image/png;base64,AA==']);
  choose(more(), 'Remove picture');
  await until(() => s.all('img').length).toBe(1);
  choose(more(), 'Rename'); refresh();
  fire(host.all('input')[0]!, 'onChange', { target: { value: 'Bar' } });
  fire(host.all('form')[0]!, 'onSubmit');
  await until(() => names(s).sort()).toEqual(['Bar', 'Café copy']);
  const versions = vi.spyOn(db, 'versions');
  choose(menu(s, 'More for Bar'), 'Version history'); refresh();
  expect([versions.mock.calls.length, host.text().includes('Version history')]).toEqual([1, true]);
});

it('plays BandLab\'s finished mix at once while it still counts', async () => {
  const p = { ...imported('Café'), masterVolume: 0.5 };
  await db.save(p, new Map([['x', tone(0.1)], ['mix', new Blob(['the mix'])]]));
  const mixed = vi.spyOn(exporting, 'mixOf');
  const s = await home();
  fire(s.get('Play Café'), 'onClick');
  await until(() => useListening.getState().playing).toBe(true);
  const [sound] = Sound.all;
  const file = blobs.get(sound!.src)!;
  expect([await file.text(), file.type, sound!.volume, mixed.mock.calls.length]).toEqual(['the mix', 'audio/mp4', 0.5, 0]);
  // Space, but not in a field.
  const space = (target: unknown) => { const e = Object.assign(new Event('keydown', { cancelable: true }), { key: ' ' }); Object.defineProperty(e, 'target', { value: target }); dispatchEvent(e); refresh(); return e.defaultPrevented; };
  expect([space(s.get('Search songs and people')), sound!.paused, space(s.all('main')[0]), sound!.paused]).toEqual([false, false, true, true]);
  s.get('Play Café');
  fire(s.get('Position in Café'), 'onChange', { target: { value: '1.5' } });
  expect([sound!.currentTime, attribute(s.get('Position in Café'), 'aria-valuetext')]).toEqual([1.5, '0:01 of 0:01']);
  // A song opens, and this screen goes.
  fire(s.get('Play Café'), 'onClick');
  s.close();
  expect([sound!.paused, sound!.src, useListening.getState().song]).toEqual([true, '', null]);
});

it('plays a song that fades out with its fade, also over BandLab\'s finished mix', async () => {
  await db.save({ ...imported('Café'), fadeOut: 1 }, new Map([['x', tone(0.1)], ['mix', tone(0.5)]]));
  const s = await home();
  fire(s.get('Play Café'), 'onClick');
  await until(() => useListening.getState().playing).toBe(true);
  const pcm = new Int16Array((await blobs.get(Sound.all[0]!.src)!.arrayBuffer()).slice(44));
  const peak = (part: Int16Array) => part.reduce((m, v) => Math.max(m, Math.abs(v)), 0) / 32768;
  expect(peak(pcm.subarray(0, 4410))).toBeGreaterThan(0.45);
  expect(peak(pcm.subarray(-4410))).toBeLessThan(0.06);
  s.close();
});

it('mixes any other song as Export would, once for as long as it stays the same, and one at a time', async () => {
  const [one, two] = [song('One'), song('Two')];
  await db.save(one, new Map([['x', tone(0.5)]]));
  await db.save(two);
  await db.save(newProject('Empty'));
  const load = vi.spyOn(db, 'load');
  const s = await home();
  const said = new Set<string>();
  const off = useListening.subscribe(({ song: x, progress }) => { if (progress !== null) { refresh(); said.add(s.text().includes(`Getting ${x!.name} ready`) ? 'Getting ready' : 'nothing'); } });
  // The second one takes the place of the first, which is still being made.
  fire(s.get('Play One'), 'onClick');
  fire(s.get('Play Two'), 'onClick');
  await until(() => useListening.getState().playing).toBe(true);
  off();
  expect([useListening.getState().song!.name, [...said], blobs.size]).toEqual(['Two', ['Getting ready'], 1]);
  const wav = new DataView(await blobs.get(Sound.all[0]!.src)!.arrayBuffer());
  let peak = 0;
  for (let i = 44; i + 1 < wav.byteLength; i += 2) peak = Math.max(peak, Math.abs(wav.getInt16(i, true)) / 32768);
  expect(peak).toBeGreaterThan(0.3);
  expect(peak).toBeLessThan(0.6);
  const loads = load.mock.calls.length;
  fire(s.get('Close the player'), 'onClick');
  fire(s.get('Play Two'), 'onClick');
  await until(() => useListening.getState().playing).toBe(true);
  expect(load.mock.calls.length).toBe(loads);
  fire(s.get('Close the player'), 'onClick');
  await wait();
  await db.save(two);
  s.close();
  const next = await home();
  fire(next.get('Play Two'), 'onClick');
  await until(() => useListening.getState().playing).toBe(true);
  expect(load.mock.calls.length).toBeGreaterThan(loads);
  fire(next.get('Play Empty'), 'onClick');
  await later();
  expect([useListening.getState().song, useToasts.getState().toasts.at(-1)!.text]).toEqual([null, 'There is nothing to hear in "Empty" yet.']);
});

it('offers the mix of every song that is here, shared or not, and gives each entry a picture', () => {
  const online = { id: 'o', name: 'Ours', owner: 'Anna', role: 'owner' as const, at: 50 };
  const about = { length: 1, bpm: 120, key: null, people: [], isImport: false, lines: [], cover: 'data:image/png;base64,AA==' };
  const items = (songs: Parameters<typeof entriesOf>[0], shared: Parameters<typeof entriesOf>[1]) => {
    const [entry] = entriesOf(songs, shared, [{ id: 'a', song: 'o' }]);
    const s = show(Row, { song: entry!, then() {} });
    const all = menu(s, `More for ${entry!.name}`);
    s.close();
    expect(all.filter((i) => typeof i === 'object' && 'label' in i && !i.icon)).toEqual([]);
    return labels(all);
  };
  const here = [{ id: 'a', name: 'Mine', savedAt: 1, about }];
  const mix = ['Download WAV', 'Download MP3'];
  expect(items(here, [])).toEqual(['Open', 'Version history', 'Rename', 'Change picture', 'Remove picture', 'Duplicate', 'Save as project file', ...mix, '-', 'Delete']);
  expect(items(here, [online])).toEqual(['Open', 'Version history', 'Duplicate', 'Save as project file', ...mix, '-', 'Stop sharing']);
  expect(items([], [online])).toEqual(['Open', '-', 'Stop sharing']);
  for (const folded of [true, false]) expect(items([], [{ ...online, folded }])).toEqual(['Open', '-', 'Delete']);
});

it('shows all of 40 songs on a phone, with the search and the tabs', async () => {
  const { useView } = await import('../src/ui/session.ts');
  await Promise.all(Array.from({ length: 40 }, (_, i) => db.save(madeUpSong(i))));
  useView.setState({ size: 'phone' });
  try {
    const s = await home();
    await until(() => s.all('li').length).toBe(40);
    expect(names(s)).toHaveLength(40);
    expect(s.find('Search songs and people')).toBeDefined();
    expect(s.all('nav')[0]!.children.filter((el) => el.matches('button')).map((el) => el.words)).toEqual(['All songs', 'From BandLab']);
    expect(labels(menu(s, 'More places, 0 deleted songs'))).toEqual(['Deleted songs (0)', 'Voice training']);
    expect(s.get('Sort by: Last changed')).toBeDefined();
    // The row of links has no room for it, so it is on top of the view for these songs, and first in Import.
    const bring = () => s.all('button').filter((b) => b.words === 'Bring my BandLab songs').length;
    expect([bring(), labels(menu(s, 'Import'))[0]]).toEqual([0, 'Bring my BandLab songs']);
    useHome.setState({ view: 'bandlab' }); refresh();
    expect(bring()).toBe(1);
  } finally { useView.setState({ size: 'wide' }); }
});

describe('downloading the mix', () => {
  /** What would have gone to the downloads. */
  const saved: { name: string; file: Blob }[] = [];
  beforeEach(() => {
    saved.length = 0;
    vi.spyOn(document, 'createElement').mockImplementation(() => {
      const a = { href: '', download: '', click() { saved.push({ name: a.download, file: blobs.get(a.href)! }); } };
      return a as unknown as HTMLElement;
    });
  });
  const said = () => useToasts.getState().toasts.map((t) => t.text);
  const bytes = async (b: Blob) => new Uint8Array(await b.arrayBuffer());

  it.each(['wav', 'mp3'] as const)('gives the same %s as Export in the open song, and opens nothing', async (kind) => {
    const p = song('One: two', { masterVolume: 0.8, mastering: newMastering('balanced') });
    p.tracks[0]!.effects = [{ id: 'e', type: 'overdrive', bypass: false, params: {} }];
    await db.save(p, new Map([['x', tone(0.5)]]));
    const s = await home();
    const before = useStudio.getState();
    choose(menu(s, 'More for One: two'), `Download ${kind.toUpperCase()}`);
    await until(() => said()).toContain('Exporting One: two');
    await until(() => saved.length).toBe(1);
    expect(saved[0]!.name).toBe(`One_ two.${kind}`);
    await until(() => said()).toEqual([expect.stringMatching(/^One: two: Exported/)]);
    const { project, past, future } = useStudio.getState();
    expect([project, past, future]).toEqual([before.project, before.past, before.future]);
    s.close();
    await openSaved(p.id);
    const options = { kind, bits: 24, kbps: 320, range: 'song', normalise: false, fader: 'post' } as const;
    const { blob } = await exporting.exportSong(useStudio.getState().project, options, new AbortController().signal, () => {});
    expect(blob.size).toBeGreaterThan(10_000);
    expect(Buffer.compare(await bytes(saved[0]!.file), await bytes(blob))).toBe(0);
    await closeSong();
  });

  it('takes BandLab\'s finished mix as it is, without reading the tracks', async () => {
    const p = imported('Café');
    await db.save(p, new Map([['mix', tone(0.3)]]));
    const asset = vi.spyOn(db, 'asset');
    choose(menu(await home(), 'More for Café'), 'Download WAV');
    await until(() => saved.length).toBe(1);
    expect(asset.mock.calls.map(([id]) => id)).toEqual(['mix']);
    const [got, mix] = await Promise.all([saved[0]!.file, tone(0.3)].map(async (b) => new OfflineAudioContext(2, 1, 44100).decodeAudioData(await b.arrayBuffer())));
    expect(got!.length).toBe(mix!.length);
    expect(got!.getChannelData(1).every((v, i) => v === mix!.getChannelData(0)[i])).toBe(true);
  });

  it('says when BandLab\'s sound couldn\'t be kept, and makes no file when the memory is full', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const p = { ...imported('Café'), masterVolume: 0.5 };
    p.tracks = p.tracks.map((t) => ({ ...t, volume: 0.5 }));
    await db.save(p, new Map([['x', tone(0.5)], ['mix', tone(0.3)]]));
    const measuring = vi.spyOn(await import('../src/import/rest.ts'), 'measureRest');
    const s = await home();
    measuring.mockRejectedValueOnce(new RangeError('Array buffer allocation failed'));
    choose(menu(s, 'More for Café'), 'Download WAV');
    await until(() => said()).toEqual([expect.stringMatching(/^There isn't enough free memory to export this, so no file was made\./)]);
    expect(saved).toEqual([]);
    useToasts.setState({ toasts: [] });
    measuring.mockRejectedValueOnce(new Error('Something else'));
    choose(menu(s, 'More for Café'), 'Download WAV');
    await until(() => said()).toEqual(['Café: Exported. The file has OpenLabanda.Studio\'s live mix, not BandLab\'s sound.']);
    expect([saved.length, measuring.mock.calls.length]).toEqual([1, 2]);
  });

  it('can be cancelled, and says when a song is empty or a sound is missing', async () => {
    const broken = song('Broken');
    await db.save(broken);
    await db.save(newProject('Empty'));
    const s = await home();
    choose(menu(s, 'More for Empty'), 'Download MP3');
    await until(() => said()).toEqual(['There is nothing to export in "Empty" yet.']);
    choose(menu(s, 'More for Broken'), 'Download WAV');
    await until(() => said().at(-1)).toMatch(/^This audio is missing or damaged: "x"/);
    useToasts.setState({ toasts: [] });
    await db.save(broken, new Map([['x', tone(0.5)]]));
    choose(menu(s, 'More for Broken'), 'Download WAV');
    useToasts.getState().toasts[0]!.actions![0]!.run();
    await until(() => said()).toEqual([]);
    expect(saved).toEqual([]);
  });
});

it('is as far down as before when a song closes again', async () => {
  await Promise.all(Array.from({ length: 5 }, (_, i) => db.save(madeUpSong(i))));
  const list = (s: Shown) => s.all('div').find((el) => attribute(el, 'className') === 'home-body')!;
  const s = await home();
  list(s).scrollTop = 3675;
  fire(list(s), 'onScroll');
  s.close();
  const back = await home();
  expect(list(back).scrollTop).toBe(3675);
  list(back).scrollTop = 0;
  fire(list(back), 'onScroll');
});
