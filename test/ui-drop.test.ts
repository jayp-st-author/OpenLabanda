/** What the timeline shows while something is dragged over it, and that it lands there. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeAll, refresh, show } from './dock-kit.ts';
import { FakeDb, openFake } from './fake-db.ts';
import { addTrack, newAudioRegion, newMidiRegion, newProject, newTrack } from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';
import type { Project, Track } from '../src/model/types.ts';
import { exportMidi } from '../src/export/midi.ts';
import { encodeWav } from '../src/export/wav.ts';
import { writeBundle } from '../src/storage/bundle.ts';

vi.stubGlobal('indexedDB', openFake(new FakeDb()));
const { DropPreview, dropPlace, filesOver, ghostsOf, preview, useDrop } = await import('../src/ui/DropPreview.tsx');
const { startDrag, watchDrops } = await import('../src/ui/sounds/drag.ts');
const { addSound } = await import('../src/ui/sounds/put.ts');
const { droppedFiles, takeFiles } = await import('../src/ui/files.ts');
const { useToasts } = await import('../src/ui/toast.ts');
const { saveNow, useApp } = await import('../src/ui/song.ts');
const { db, transport, useTransportState, useView } = await import('../src/ui/session.ts');
const { GAP, LANE_HEIGHT } = await import('../src/ui/timeline/layout.ts');
const { ours } = await import('../src/sounds/catalogue.ts');

const song = () => useStudio.getState().project;
const track = (kind: Track['kind'], name: string, instrument?: string): Track => ({ ...newTrack(kind, name, '#123456'), instrument: instrument ? { id: instrument, params: {} } : null });
const open = (...tracks: Track[]) => useStudio.getState().open(tracks.reduce<Project>((p, t) => addTrack(p, t), { ...newProject('Song'), bpm: 120, key: 'Em' }));
const wav = (name: string) => {
  const buffer = new AudioBuffer({ length: 44100, numberOfChannels: 1, sampleRate: 44100 });
  buffer.copyToChannel(Float32Array.from({ length: 44100 }, (_, i) => 0.3 * Math.sin(i / 20)), 0);
  return new File([encodeWav(buffer, 16)], name, { type: 'audio/wav' });
};
/** Something on the page. The clip area begins at 300, 100. */
class Spot {
  timeline: boolean;
  classList = { contains: () => false };
  constructor(timeline = true) { this.timeline = timeline; }
  closest(what: string) { return this.timeline && /^\.tl/.test(what) ? this : null; }
  getBoundingClientRect() { return { left: 300, top: 100, right: 1100, bottom: 500 }; }
}
const point = (x: number, y: number, timeline = true) => ({ target: new Spot(timeline) as unknown as EventTarget, clientX: 300 + x, clientY: 100 + y });
const over = (at: ReturnType<typeof point>, types: string[], { taken = false, studio = true } = {}) => (
  filesOver({ ...at, defaultPrevented: taken, dataTransfer: { items: types.map((type) => ({ kind: 'file', type })) } }, studio)
);
const shown = () => { const to = useDrop.getState().look?.(); return to ? ghostsOf(song(), useView.getState(), to) : null; };
const drop = (files: File[], at?: ReturnType<typeof point>) => takeFiles(files, () => {}, () => {}, at && dropPlace(at));
const places = () => song().tracks.map((t) => [t.name, t.regions.map((r) => r.start)]);
const STEP = 72 + GAP;
let playhead = 0;

beforeEach(() => {
  playhead = 0;
  vi.spyOn(transport, 'position').mockImplementation(() => playhead);
  useApp.setState({ screen: 'studio' });
  // A bar is 100 pixels.
  useView.setState({ size: 'wide', pps: 50, scrollX: 0, scrollY: 0, width: 800, height: 400, rowScale: 1, automation: false, snap: '1/4', snapOn: true, folded: new Set() });
  open(track('audio', 'Voice'), track('instrument', 'Keys', 'grand-piano'));
});
afterEach(() => { closeAll(); preview(null); useTransportState.setState({ recording: false }); vi.restoreAllMocks(); });

describe('files', () => {
  it('over an audio track show in its lane at the snapped time, and land there', async () => {
    const at = point(403, 30);
    expect(over(at, ['audio/wav'])).toBe(false);
    expect(shown()).toEqual({ line: 400, ghosts: [{ left: 400, top: 0, width: 400, height: 72, color: '#123456', name: undefined, where: 'Voice, bar 5', open: true }] });
    await drop([wav('a.wav')], at);
    expect(places()).toEqual([['Voice', [8]], ['Keys', []]]);
  });
  it('over an instrument track get a new one below the last, and land there', async () => {
    const at = point(451, STEP + 10);
    over(at, ['audio/wav']);
    const { ghosts, line } = shown()!;
    expect([line, ghosts]).toMatchObject([450, [{ top: 2 * STEP, height: 72, color: undefined, where: 'New track, bar 5.3' }]]);
    await drop([wav('a.wav')], at);
    expect(places()).toEqual([['Voice', []], ['Keys', []], ['a', [9]]]);
  });
  it('two show as two, the first on the audio track', async () => {
    const at = point(100, 30);
    over(at, ['audio/wav', 'audio/wav']);
    expect(shown()!.ghosts.map((g) => [g.top, g.where])).toEqual([[0, 'Voice, bar 2'], [2 * STEP, 'New track, bar 2']]);
    await drop([wav('a.wav'), wav('b.wav')], at);
    expect(places()).toEqual([['Voice', [2]], ['Keys', []], ['b', [2]]]);
  });
  it('on the ruler begin at that bar on a new track, and on the head of a track land there at the playhead', async () => {
    playhead = 4;
    const ruler = Object.assign(new Spot(), { classList: { contains: () => true } });
    const head = { closest: (what: string) => (what === '[data-head]' ? { dataset: { head: song().tracks[0]!.id } } : null) };
    await drop([wav('a.wav')], { ...point(500, 10), target: ruler as never });
    await drop([wav('b.wav')], { ...point(0, 0), target: head as never });
    expect(places()).toEqual([['Voice', [4]], ['Keys', []], ['a', [10]]]);
  });
  it('with notes that bring their tempo to an empty song begin at the bar they are dropped on', async () => {
    const notes = [{ start: 0, duration: 1, pitch: 60, velocity: 0.8 }];
    const midi = exportMidi({ ...newProject('Notes'), bpm: 60, tracks: [{ ...track('instrument', 'Tune'), regions: [newMidiRegion(0, 4, notes)] }] });
    open();
    await drop([new File([midi], 'tune.mid')], point(200, 30));
    // The third bar.
    expect([song().bpm, song().tracks[0]!.regions[0]!.start]).toEqual([60, 8]);
  });
  it('that make a track below the screen are chosen, and the timeline goes there', async () => {
    open(...Array.from({ length: 12 }, (_, i) => track('drums', `T${i}`)));
    await drop([wav('a.wav')]);
    const added = song().tracks[12]!, { scrollY, height } = useView.getState();
    expect([scrollY, useStudio.getState().selection.trackId, [...useStudio.getState().selection.regionIds]]).toEqual([13 * STEP - height, added.id, [added.regions[0]!.id]]);
  });
  it('that land beside what is seen are scrolled to, and show at that edge before', async () => {
    playhead = 40;
    over(point(-200, 30, false), ['audio/wav']);
    expect(shown()).toMatchObject({ line: null, ghosts: [{ left: 794, width: 6, where: 'New track, bar 21' }] });
    await drop([wav('a.wav')]);
    // All of its 50 pixels.
    expect(useView.getState().scrollX).toBe(2000 + 50 - 800);
    playhead = 0;
    expect(shown()).toMatchObject({ line: null, ghosts: [{ left: 0, width: 6 }] });
    await drop([wav('b.wav')]);
    expect(useView.getState().scrollX).toBe(0);
  });
  it('that aren\'t sound are named together with those that can\'t be read', async () => {
    useToasts.setState({ toasts: [] });
    await drop([new File(['x'], 'words.txt', { type: 'text/plain' }), wav('a.wav'), new File(['x'], 'bad.wav')], point(0, 30));
    expect(places()[0]).toEqual(['Voice', [0]]);
    expect(useToasts.getState().toasts.map((t) => t.text)).toEqual([expect.stringMatching(/^2 files can't be read: "words\.txt" .*"bad\.wav"/)]);
  });
  it('say so when they start between two beats', () => {
    useView.setState({ snapOn: false });
    over(point(412.5, 30), ['audio/wav']);
    expect(shown()!.ghosts[0]!.where).toBe('Voice, bar 5.1.50');
  });
  it('begin on a beat at least when the grid fits the zoom, and on a finer grid only when it was chosen', async () => {
    // A tenth of a bar, where the grid that fits has eighths.
    const at = point(10, 30);
    const where = () => { over(at, ['audio/wav']); return [shown()!.line, dropPlace(at)!.time]; };
    useView.setState({ snap: 'auto' });
    expect(where()).toEqual([0, 0]);
    await drop([wav('a.wav')], at);
    expect(places()[0]).toEqual(['Voice', [0]]);
    useView.setState({ snap: '1/8' });
    expect(where()).toEqual([12.5, 0.25]);
    useView.setState({ snap: 'auto', snapOn: false });
    expect(where()).toEqual([10, 0.2]);
  });
  it('with notes always get a new track, also when they come first', () => {
    over(point(0, 30), ['audio/mid', 'audio/wav']);
    expect(shown()!.ghosts.map((g) => g.where)).toEqual(['New track, bar 1', 'New track, bar 1']);
  });
  it('that are more than fit say how many, and never cover the lane of the first', () => {
    useView.setState({ height: 3 * STEP });
    over(point(0, 30), Array(4).fill('audio/wav'));
    expect(shown()!.ghosts.map((g) => [g.top, g.where])).toEqual([[0, 'Voice, bar 1'], [2 * STEP, 'New track, bar 1, and 2 more']]);
    useView.setState({ height: 80 });
    expect(shown()!.ghosts.map((g) => [g.top, g.where])).toEqual([[0, 'Voice, bar 1, and 3 more']]);
  });
  it('stay at the lower edge when the new track is out of sight, and keep to the height of the rows', () => {
    useView.setState({ height: 200, rowScale: 1.5 });
    over(point(0, 190), ['audio/wav']);
    expect(shown()!.ghosts).toMatchObject([{ top: 200 - 108, height: 108 }]);
    useView.setState({ height: 900, automation: true });
    expect(shown()!.ghosts).toMatchObject([{ top: 2 * (108 + LANE_HEIGHT + GAP), height: 108 }]);
  });
  it('that may be a song, and everything in the Library or while recording, get the whole window', () => {
    for (const types of [['application/x-zip-compressed'], ['audio/wav', '']]) {
      over(point(0, 30), ['audio/wav']);
      expect([over(point(0, 30), types), shown()]).toEqual([true, null]);
    }
    expect([over(point(0, 30), ['audio/wav'], { studio: false }), shown()]).toEqual([true, null]);
    useTransportState.setState({ recording: true });
    expect([over(point(0, 30), ['audio/wav']), shown()]).toEqual([true, null]);
  });
  it('outside the timeline go to the playhead on a new track', async () => {
    playhead = 3;
    over(point(-200, 30, false), ['audio/wav']);
    expect(shown()).toMatchObject({ line: 150, ghosts: [{ top: 2 * STEP, where: 'New track, bar 2.3' }] });
    playhead = 4;
    expect(shown()!.line).toBe(200);
    await drop([wav('a.wav')]);
    expect(places().at(-1)).toEqual(['a', [4]]);
  });
  it('show nothing over what takes them itself, nor when the studio can\'t open them, and one when the browser says nothing', () => {
    over(point(0, 30), ['audio/wav'], { taken: true });
    expect(shown()).toBeNull();
    over(point(0, 30), ['image/png']);
    expect(shown()).toBeNull();
    over(point(0, 30), []);
    expect(shown()!.ghosts.map((g) => g.where)).toEqual(['Voice, bar 1']);
  });
  it('follow the timeline when it scrolls under a pointer that rests', async () => {
    const at = point(100, 30);
    over(at, ['audio/wav']);
    useView.setState({ scrollX: 210, scrollY: 20 });
    // 310 snaps to 300, or 6 seconds.
    expect(shown()).toMatchObject({ line: 90, ghosts: [{ left: 90, top: 0, height: 52, where: 'Voice, bar 4' }] });
    await drop([wav('a.wav')], at);
    expect(places()[0]).toEqual(['Voice', [6]]);
    // Begins out of sight.
    playhead = 1;
    over(point(-200, 30, false), ['audio/wav']);
    expect(shown()).toMatchObject({ line: null, ghosts: [{ left: 0, width: 240 }] });
  });
});

describe('sounds from the panel', () => {
  const loop = ours.find((s) => s.id === 'nodding-off/sinks-a-half-step')!;
  const drag = (at: ReturnType<typeof point>) => {
    const e = Object.assign(new Event('dragover', { cancelable: true }), { clientX: at.clientX, clientY: at.clientY, dataTransfer: {} });
    Object.defineProperty(e, 'target', { get: () => at.target });
    vi.stubGlobal('Element', Spot);
    window.dispatchEvent(e);
  };
  it.each([
    ['another instrument with clips', { ...track('instrument', 'Bass', 'grand-piano'), regions: [newMidiRegion(0, 1)] }, 'New track, bar 2', STEP],
    ['another instrument and nothing on it', track('instrument', 'Bass', 'grand-piano'), 'Bass, bar 2', 0],
    ['its own instrument', { ...track('instrument', 'Bass', 'upright-bass'), regions: [newMidiRegion(0, 1)] }, 'Bass, bar 2', 0],
  ])('over a track with %s', async (_, on, where, top) => {
    const Before = globalThis.Element;
    open(on, { ...track('audio', 'Voice'), id: 'voice' });
    useStudio.getState().edit('x', (p) => ({ ...p, tracks: p.tracks.map((t) => (t.id === 'voice' ? { ...t, regions: [newMidiRegion(0, 1)] } : t)) }));
    const stop = watchDrops(dropPlace), at = point(100, 30);
    startDrag({ dataTransfer: { setData() {} } } as never, loop);
    drag(at);
    // Four bars, as its clip has.
    expect(shown()!.ghosts).toMatchObject([{ left: 100, width: 400, top: top && 2 * STEP, where, name: loop.name, open: false }]);
    await addSound(loop, dropPlace(at));
    expect(song().tracks.findIndex((t) => t.regions.some((r) => r.start === 2))).toBe(top ? 2 : 0);
    window.dispatchEvent(new Event('dragend'));
    expect(shown()).toBeNull();
    // Files are none of its business.
    over(at, ['audio/wav']);
    drag(at);
    expect(shown()).not.toBeNull();
    stop();
    vi.stubGlobal('Element', Before);
  });
});

it('is drawn with its label, and goes with Escape', () => {
  vi.spyOn(document, 'querySelector').mockReturnValue(new Spot() as never);
  const ui = show(DropPreview, {});
  expect(ui.all('div')).toEqual([]);
  over(point(100, 30), ['audio/wav']);
  refresh();
  expect(ui.text()).toContain('Voice, bar 2');
  window.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
  refresh();
  expect([ui.all('div'), useDrop.getState().look]).toEqual([[], null]);
});

describe('A dropped folder', () => {
  const entry = (name: string, inside?: ReturnType<typeof Object>[]): object => ({
    name, isFile: !inside, isDirectory: !!inside,
    file: (done: (f: File) => void) => done(new File(['x'], name)),
    // Two at a time, as browsers hand them out in portions.
    createReader: () => { const left = [...inside!]; return { readEntries: (done: (some: object[]) => void) => done(left.splice(0, 2)) }; },
  });
  const dropped = (...entries: object[]) => ({ files: entries.map((e) => new File([], (e as { name: string }).name)), items: entries.map((e) => ({ kind: 'file', webkitGetAsEntry: () => e })) }) as unknown as DataTransfer;
  const names = async (data: DataTransfer, song?: boolean) => (await droppedFiles(data, song)).map((f) => f.name);

  it('gives the sounds in it and in the folders inside, in order', async () => {
    const take = entry('Take', [entry('10 Bass.wav'), entry('2 Drums.wav'), entry('cover.jpg'), entry('._2 Drums.wav'), entry('More', [entry('Keys.mid'), entry('Voice.mp3')])]);
    expect(await names(dropped(take, entry('notes.txt')), true)).toEqual(['2 Drums.wav', '10 Bass.wav', 'Keys.mid', 'Voice.mp3', 'notes.txt']);
    expect(await names(dropped(take))).toEqual(['2 Drums.wav', '10 Bass.wav', 'Voice.mp3']);
  });
  it('says so when nothing in it can be used, or far too much for one song', async () => {
    await expect(droppedFiles(dropped(entry('Pictures', [entry('a.jpg')])), true)).rejects.toThrow('nothing in the folder “Pictures”');
    const all = entry('Samples', Array.from({ length: 101 }, (_, i) => entry(`${i}.wav`)));
    await expect(droppedFiles(dropped(all), true)).rejects.toThrow('101 files');
    expect(await droppedFiles(dropped(all))).toHaveLength(101);
  });
});

it('a project file never replaces a sound that other songs in this browser use', async () => {
  const asset = { id: 'verse', name: 'verse', kind: 'audio' as const, ext: 'wav', duration: 1 };
  const using = (name: string) => ({ ...addTrack(newProject(name), { ...newTrack('audio', name, '#123456'), regions: [newAudioRegion('verse', 0, 1, name)] }), assets: { verse: asset } });
  await db.save(using('Mine'), new Map([['verse', wav('mine.wav')]]));
  const other = using('Theirs');
  await drop([new File([await writeBundle(other, async () => new Blob(['something else']))], 'theirs.olab')]);
  expect(song().name).toBe('Theirs');
  await saveNow();
  expect((await db.asset('verse'))!.size).toBe(wav('mine.wav').size);
});
