/** The Library: finding songs, what a row offers, and listening without opening. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { attribute, closeAll, fire, refresh, settle, show, type Shown, Stand } from './dock-kit.ts';
import { FakeDb, openFake } from './fake-db.ts';
import { addRegion, addTrack, newAudioRegion, newProject, newTrack, soundSignature } from '../src/model/ops.ts';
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

it('draws 300 stored songs soon after asking for them', async () => {
  await Promise.all(Array.from({ length: 300 }, (_, i) => db.save(madeUpSong(i))));
  const list = vi.spyOn(db, 'list');
  const from = performance.now();
  const s = show(Home, { openFiles() {} });
  while (names(s).length < 300) { await new Promise((r) => { setTimeout(r); }); await settle(); }
  const took = performance.now() - from;
  console.info(`300 songs from the storage to their rows: ${Math.round(took)} ms`);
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

it('has a menu for each song, also by right-click', async () => {
  await db.save(imported('Café'));
  const [host, list, s] = [show(DialogHost, {}), show(MenuHost, {}), await home()];
  const more = () => menu(s, 'More for Café');
  expect(labels(more())).toEqual(['Open', 'Version history', 'Rename', 'Change picture', 'Duplicate', 'Save as project file', '-', 'Delete']);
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
