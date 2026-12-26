/** Sounds from the folder of Splice: finding them, what their names say, their length, and the view in the Sounds panel. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attribute, closeAll, fire, onWindow, refresh, show } from './dock-kit.ts';
import { FakeDb, openFake } from './fake-db.ts';
import { encodeWav } from '../src/export/wav.ts';
import { wavDuration } from '../src/import/audio.ts';
import { newProject } from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';
import type { AudioRegion } from '../src/model/types.ts';
import { fromName } from '../src/sounds/names.ts';

const missing = () => new DOMException('gone', 'NotFoundError');
/** A folder as the browser hands it over. What is in it can change at any time. */
class Folder {
  kind = 'directory';
  allowed = 'granted';
  reads = 0;
  gone = false;
  constructor(readonly name: string, readonly all: Record<string, Folder | File> = {}) {}
  queryPermission = async () => this.allowed;
  requestPermission = async () => this.allowed = 'granted';
  async *values() {
    this.reads++;
    if (this.gone) throw missing();
    if (this.allowed !== 'granted') throw new DOMException('no', 'NotAllowedError');
    for (const [name, x] of Object.entries(this.all)) {
      yield x instanceof Folder ? x : { kind: 'file', name, getFile: async () => { const now = this.all[name]; if (!now) throw missing(); return now; } };
    }
  }
}
const real = globalThis.structuredClone;
// The browser can store a folder, which nothing else can copy.
vi.stubGlobal('structuredClone', (x: unknown) => (x instanceof Folder ? x : real(x)));
const disks = new Map<string, ReturnType<typeof openFake>>();
vi.stubGlobal('indexedDB', { open: (name: string, version: number) => {
  if (!disks.has(name)) disks.set(name, openFake(new FakeDb()));
  return disks.get(name)!.open(name, version);
} });

const { default: SoundsPanel } = await import('../src/ui/sounds/SoundsPanel.tsx');
const { useSounds } = await import('../src/ui/sounds/state.ts');
const { addSound } = await import('../src/ui/sounds/put.ts');
const { transport } = await import('../src/ui/session.ts');
const { useToasts } = await import('../src/ui/toast.ts');
let folder = await import('../src/ui/sounds/folder.ts');

const sine = (seconds: number) => {
  const buffer = new AudioBuffer({ length: seconds * 44100, numberOfChannels: 1, sampleRate: 44100 });
  buffer.copyToChannel(Float32Array.from({ length: buffer.length }, (_, i) => 0.3 * Math.sin(i / 20)), 0);
  return new File([encodeWav(buffer, 16)], 'x.wav', { type: 'audio/wav' });
};
const long = sine(2), short = sine(1);
const junk = new File(['no sound'], 'junk');
const pack = () => new Folder('Paper Lanterns', { vendor_paper_lanterns: new Folder('vendor_paper_lanterns', {
  Loops: new Folder('Loops', { 'PL_Bass_Loop_01_100_F#m.wav': long, 'PL_Bass_Loop_01_100_F#m.wav.asd': junk }),
  Hits: new Folder('Hits', { 'PL_110_Stab_Am.wav': short, '.hidden.wav': short }),
}) });
const splice = (...packs: Folder[]) => new Folder('Splice', {
  sounds: new Folder('sounds', { packs: new Folder('packs', Object.fromEntries([pack(), ...packs].map((p) => [p.name, p]))) }),
  INSTRUMENT: new Folder('INSTRUMENT', { 'big.wav': long }), presets: new Folder('presets', { 'one.wav': long }), '.splice': junk,
});
const at = (dir: Folder, ...path: string[]) => path.reduce((d, name) => d.all[name] as Folder, dir);
const deep = ['sounds', 'packs', 'Paper Lanterns', 'vendor_paper_lanterns'];
const choose = (dir: Folder) => { window.showDirectoryPicker = async () => dir as unknown as FileSystemDirectoryHandle; return folder.chooseFolder(); };
const state = () => folder.useSplice.getState();
const sounds = () => state().sounds;
const bass = () => sounds().find((s) => s.name.startsWith('PL Bass'))!;
const measured = () => vi.waitFor(() => { expect(sounds().every((s) => s.seconds > 0)).toBe(true); refresh(); });
const panel = () => show(SoundsPanel, { placeOf: () => undefined });
const rows = (p: ReturnType<typeof show>) => p.all('[role="row"]');

beforeEach(() => {
  vi.spyOn(transport, 'position').mockReturnValue(0);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  useStudio.getState().open({ ...newProject('Song'), bpm: 100, key: null });
  useSounds.setState({ open: true, favourites: [], collections: [], recent: [], listening: true, splice: true });
});
afterEach(async () => {
  closeAll();
  await folder.forget();
  delete window.showDirectoryPicker;
  useToasts.setState({ toasts: [] });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('what a name says', () => {
  it.each([
    ['QRST_-_120_-_Hihats_Groove_06.wav', 120, null, 'Drums', false],
    ['NIMBO_Bass_Loop_01_100_F#m.wav', 100, 'F#m', 'Bass', true],
    ['NIMBO_Electric_Guitar_Chords_08_105_Em-C-D_Am.wav', 105, 'Am', 'Guitar', true],
    ['QQ_SA004_121_Percussion_Loop_UpwardStructure_D#min.wav', 121, null, 'Percussion', false],
    ['XX_drum_loop_name_100.wav', 100, null, 'Drums', false],
    ['AB_CD5_Artist_82_Synth_Lead_Some_Words_Dm.wav', 82, 'Dm', 'Synth', true],
    ['XX_90bpm_take_140_piano_A_minor.wav', 90, 'Am', 'Keys', true],
    ['XX_BPM_95_Strings_Cmaj_180.wav', 95, 'C', 'Strings', true],
    ['XX_128_C_Section_B_Words.wav', 128, 'C', null, true],
    ['i_am_a_vocal_07_300.wav', null, null, null, true],
    ['XX_riser_120_Am.wav', 120, null, null, false],
    ['XX_SynthPad_One-Shot_120_Bb.wav', null, 'Bb', 'Pad', true],
  ])('%s', (file, bpm, key, kind, follows) => {
    expect(fromName(file)).toMatchObject({ bpm, key, kind, follows });
  });
  it('and its folders, but not those about the whole pack', () => {
    expect(fromName('XX_120_Am.wav', ['Deep Bass', 'xx_deep_bass', 'Drum_Loops'])).toMatchObject({ bpm: 120, key: null, kind: 'Drums' });
    expect(fromName('XX_120_Am.wav', ['Deep Bass', 'xx_deep_bass', 'Other'])).toMatchObject({ key: 'Am', kind: null });
    expect(fromName('XX_120_Am.wav', ['P', 'v', 'One Shots'])).toMatchObject({ bpm: null, key: 'Am' });
    expect(fromName('XX_loop_120.wav', ['P', 'v', 'One Shots'])).toMatchObject({ bpm: 120, name: 'XX loop 120' });
  });
});

describe('the length in a WAV header', () => {
  const chunk = (id: string, data: Uint8Array, size = data.length) => {
    const head = new Uint8Array(8);
    head.set([...id].map((c) => c.charCodeAt(0)));
    new DataView(head.buffer).setUint32(4, size, true);
    return [head, data, new Uint8Array(data.length % 2)];
  };
  const wav = (bits: number, extra: Uint8Array[], bytes: number, size = bytes) => {
    const fmt = new Uint8Array(16), v = new DataView(fmt.buffer), block = 2 * bits / 8;
    v.setUint16(0, 1, true); v.setUint16(2, 2, true); v.setUint32(4, 48000, true); v.setUint32(8, 48000 * block, true); v.setUint16(12, block, true); v.setUint16(14, bits, true);
    const parts = [...extra, ...chunk('fmt ', fmt), ...chunk('data', new Uint8Array(bytes), size)];
    return new Blob([new TextEncoder().encode('RIFF\0\0\0\0WAVE'), ...parts] as BlobPart[]);
  };
  it('is right with other chunks before it, with 24 bits, and for a file that ends too soon', async () => {
    expect(await wavDuration(wav(16, [], 48000 * 4))).toBe(1);
    expect(await wavDuration(wav(24, [...chunk('JUNK', new Uint8Array(33)), ...chunk('bext', new Uint8Array(602))], 48000 * 6 * 2))).toBe(2);
    expect(await wavDuration(wav(16, [], 48000 * 2, 48000 * 4))).toBe(0.5);
    expect(await wavDuration(junk)).toBeUndefined();
  });
});

describe('the folder', () => {
  it('gives its sounds and leaves out what is none, and finds the lengths afterwards', async () => {
    await choose(splice());
    expect(sounds().map((s) => [s.name, s.pack, s.ext])).toEqual([['PL 110 Stab Am', 'Paper Lanterns', 'wav'], ['PL Bass Loop 01 100 F#m', 'Paper Lanterns', 'wav']]);
    await measured();
    // One second is a single hit, whatever its name says.
    expect(sounds().map((s) => [s.seconds, s.bpm, s.key])).toEqual([[1, null, 'Am'], [2, 100, 'F#m']]);
  });
  it('gives a sound the same id wherever the folder is chosen', async () => {
    const dir = splice(), ids: string[][] = [];
    for (const from of [new Folder('Music', { Splice: dir }), dir, at(dir, 'sounds'), at(dir, 'sounds', 'packs'), at(dir, 'sounds', 'packs', 'Paper Lanterns')]) {
      await choose(from);
      ids.push([bass().id]);
    }
    expect(new Set(ids.flat()).size).toBe(1);
    expect(ids[0]![0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    // Written down in favourites and songs, so it may never change.
    expect(await folder.idFor('Pack/file.wav')).toBe('47ce2925-7050-8747-bae6-131c6c1918b0');
  });
  it('lists a sound once that is in the older and the newer place, and names packs without that folder', async () => {
    const dir = splice();
    dir.all.Samples = new Folder('Samples', { packs: new Folder('packs', { 'Paper Lanterns': pack() }) });
    await choose(dir);
    expect(sounds()).toHaveLength(2);
    await choose(new Folder('Mine', { Rain: new Folder('Rain', { 'a.wav': long }), 'b.wav': long }));
    expect(sounds().map((s) => [s.name, s.pack])).toEqual([['b', 'Mine'], ['a', 'Rain']]);
  });
  it('is looked through again without losing what is known', async () => {
    const dir = splice();
    await choose(dir);
    await measured();
    const before = sounds(), old = bass();
    expect(await folder.look()).toBe(0);
    expect(sounds()).toBe(before);
    at(dir, ...deep, 'Loops').all['PL_Keys_90_C.wav'] = long;
    expect(await folder.look()).toBe(1);
    expect([sounds().length, bass() === old, bass().seconds]).toEqual([3, true, 2]);
    delete at(dir, ...deep, 'Loops').all['PL_Keys_90_C.wav'];
    await folder.look();
    expect(sounds()).toHaveLength(2);
  });
  it('says what is wrong when a file or the folder is gone, or a file is no sound', async () => {
    const dir = splice();
    at(dir, ...deep, 'Loops').all['Broken_Thing.wav'] = junk;
    await choose(dir);
    await expect(sounds().find((s) => s.name === 'Broken Thing')!.file()).rejects.toThrow('“Broken Thing” can\'t be read.');
    const lost = bass();
    delete at(dir, ...deep, 'Loops').all['PL_Bass_Loop_01_100_F#m.wav'];
    await expect(addSound(lost)).rejects.toThrow('“PL Bass Loop 01 100 F#m” is no longer in your Splice folder.');
    expect(useStudio.getState().project.tracks).toEqual([]);
    dir.gone = true;
    await folder.look();
    expect(state().problem).toContain('The folder “Splice” can\'t be found.');
    dir.gone = false;
    await folder.look();
    expect(state().problem).toBe('');
  });
  it('knows the length before a sound is placed, and keeps its own copy', async () => {
    await choose(splice());
    const s = bass();
    s.seconds = 0;
    await addSound(s);
    const { tracks, assets } = useStudio.getState().project;
    expect([(tracks[0]!.regions[0] as AudioRegion).duration, assets[s.id]!.duration]).toEqual([2, 2]);
    expect(await s.file()).not.toBe(long);
    expect((await s.file()).size).toBe(long.size);
  });
  it('sets the tempo and key of an empty song, and follows every other one', async () => {
    await choose(splice());
    useStudio.getState().open({ ...newProject('Song'), bpm: 120, key: null });
    await addSound(bass());
    const now = () => useStudio.getState().project;
    expect([now().bpm, now().key, (now().tracks[0]!.regions[0] as AudioRegion).playbackRate]).toEqual([100, 'F#m', 1]);
    useStudio.getState().open({ ...now(), bpm: 110, key: 'Am' });
    await addSound(bass());
    expect([now().bpm, now().key]).toEqual([110, 'Am']);
  });
  it('comes back after a restart, at once or after a click', async () => {
    const dir = splice();
    await choose(dir);
    const restart = async () => { vi.resetModules(); folder = await import('../src/ui/sounds/folder.ts'); await folder.start(); };
    const now = folder;
    try {
      await restart();
      expect([state().state, sounds().length]).toEqual(['here', 2]);
      dir.allowed = 'prompt';
      await restart();
      expect([state().state, state().name, sounds().length]).toEqual(['ask', 'Splice', 0]);
      await folder.connect();
      expect([state().state, sounds().length]).toEqual(['here', 2]);
      // Taken away while the studio is open.
      dir.allowed = 'prompt';
      await folder.look();
      expect(state().state).toBe('ask');
      await folder.forget();
      await restart();
      expect(state().state).toBe('none');
    } finally { folder = now; }
  });
  it('is a list for this visit in browsers that can\'t remember it', async () => {
    const file = (path: string) => Object.defineProperty(new File([long], path.split('/').pop()!), 'webkitRelativePath', { value: path });
    const input: Record<string, unknown> = { files: ['Splice/packs/P/v/One_Am.wav', 'Splice/INSTRUMENT/x.wav', 'Splice/.cache/y.wav', 'Splice/packs/P/v/z.asd'].map(file), click: () => (input.onchange as () => void)() };
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.spyOn(document, 'createElement').mockReturnValue(input as never);
    await folder.chooseFolder();
    vi.stubGlobal('matchMedia', undefined);
    expect([input.webkitdirectory, sounds().map((s) => s.name), state().stays]).toEqual([true, ['One Am'], false]);
  });
});

describe('in the panel', () => {
  it('is one quiet button until somebody uses it, and has a tab from then on', async () => {
    useSounds.setState({ splice: false });
    window.showDirectoryPicker = async () => { throw new DOMException('', 'AbortError'); };
    const p = panel();
    expect(p.text()).not.toContain('Splice');
    fire(p.get('Your sounds'), 'onClick');
    fire(p.get('Use your Splice sounds'), 'onClick');
    expect(p.text()).toContain('Choose the folder where Splice keeps your sounds.');
    expect(attribute(p.get('Splice'), 'aria-current')).toBe('page');
    expect(JSON.parse(localStorage.getItem('openlab:sounds')!).splice).toBe(true);
    fire(p.get('Choose your Splice folder'), 'onClick');
    await vi.waitFor(() => expect(state().state).toBe('none'));
    expect(useToasts.getState().toasts).toEqual([]);
    delete window.showDirectoryPicker;
    p.set({});
    expect(p.text()).toContain('Your Splice folder can be used on a computer.');
  });
  it('shows packs and their sounds, and the search of all packs finds them', async () => {
    await choose(splice(new Folder('Tin Roof', { v: new Folder('v', { 'TR_Rain_Am.wav': long }) })));
    await measured();
    const p = panel();
    fire(p.get('Splice'), 'onClick');
    expect(p.text()).toContain('3 sounds in 2 packs, from the folder “Splice”.');
    expect(p.text()).not.toContain('On this computer');
    fire(p.get(/^Paper Lanterns/), 'onClick');
    expect(rows(p).map((r) => attribute(r, 'aria-label'))).toEqual(['PL 110 Stab Am, Paper Lanterns, 0:01.0, Am', 'PL Bass Loop 01 100 F#m, Paper Lanterns, 0:02.0, 100 bpm, F#m']);
    const search = p.get('Search sounds');
    for (const view of ['Splice', 'Packs']) {
      fire(p.get(view), 'onClick');
      search.value = 'tin rain';
      fire(search, 'onChange');
      expect([rows(p).length, p.text().includes('1 sound found')]).toEqual([1, true]);
    }
    useSounds.setState({ favourites: [bass().id] });
    search.value = '';
    fire(search, 'onChange');
    fire(p.get('Favourites'), 'onClick');
    expect(rows(p)).toHaveLength(1);
  });
  it('leaves out a length nobody knows yet, and finds it when the pointer comes', async () => {
    await choose(splice());
    await measured();
    bass().seconds = 0;
    const p = panel();
    fire(p.get('Splice'), 'onClick');
    fire(p.get(/^Paper Lanterns/), 'onClick');
    expect(attribute(rows(p)[1]!, 'aria-label')).toBe('PL Bass Loop 01 100 F#m, Paper Lanterns, 100 bpm, F#m');
    // The file is another one by now.
    vi.spyOn(File.prototype, 'lastModified', 'get').mockReturnValue(5);
    fire(rows(p)[1]!, 'onPointerEnter');
    await vi.waitFor(() => { refresh(); expect(attribute(rows(p)[1]!, 'aria-label')).toContain('0:02.0'); });
  });
  it('looks again when somebody comes back to the window, but not all the time', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const dir = splice();
    await choose(dir);
    const p = panel();
    fire(p.get('Splice'), 'onClick');
    onWindow('focus');
    expect(dir.reads).toBe(1);
    vi.setSystemTime(Date.now() + 5000);
    at(dir, ...deep, 'Loops').all['PL_New_90.wav'] = long;
    onWindow('focus');
    await vi.waitFor(() => expect(sounds()).toHaveLength(3));
    expect(dir.reads).toBe(2);
    vi.setSystemTime(Date.now() + 5000);
    fire(p.get('Packs'), 'onClick');
    onWindow('focus');
    expect(dir.reads).toBe(2);
  });
  it('asks to connect the folder again', async () => {
    const dir = splice();
    await choose(dir);
    dir.allowed = 'prompt';
    await folder.look();
    const p = panel();
    fire(p.get('Splice'), 'onClick');
    fire(p.get('Connect your Splice folder again'), 'onClick');
    await vi.waitFor(() => { refresh(); expect(p.text()).toContain('2 sounds in 1 pack'); });
  });
  it('draws a long list in parts', async () => {
    await choose(new Folder('packs', { Big: new Folder('Big', Object.fromEntries(Array.from({ length: 620 }, (_, i) => [`Drop_${i}.wav`, long]))) }));
    const p = panel();
    fire(p.get('Splice'), 'onClick');
    fire(p.get(/^Big/), 'onClick');
    expect(rows(p)).toHaveLength(500);
    fire(p.get('Show more, 120 sounds left'), 'onClick');
    expect(rows(p)).toHaveLength(620);
  });
});
