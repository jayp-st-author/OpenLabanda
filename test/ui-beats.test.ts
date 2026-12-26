/** The Beats tab: hearing a beat, and using it in an empty song, in one that has something, and as a new one. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attribute, closeAll, fire, refresh, settle, show } from './dock-kit.ts';
import { FakeDb, openFake } from './fake-db.ts';
import { addTrack, newMastering, newMidiRegion, newProject, newTrack } from '../src/model/ops.ts';
import type { Project } from '../src/model/types.ts';
import { useStudio } from '../src/model/store.ts';
import { Player } from '../src/engine/player.ts';

const storage = openFake(new FakeDb());
vi.stubGlobal('indexedDB', storage);
const line = vi.hoisted(() => ({ cut: false }));
vi.mock('../src/ui/sounds/Beats.tsx', async (load) => { if (line.cut) throw new Error('Failed to fetch'); return load(); });
const { default: SoundsPanel } = await import('../src/ui/sounds/SoundsPanel.tsx');
const { useSounds } = await import('../src/ui/sounds/state.ts');
const { handleKey } = await import('../src/ui/shortcuts.ts');
const { useBeat } = await import('../src/ui/sounds/beat.ts');
const { beats } = await import('../src/sounds/beats.ts');
const { DialogHost } = await import('../src/ui/dialogs/ask.tsx');
const { transport, useTransportState } = await import('../src/ui/session.ts');
const { useInput } = await import('../src/ui/inputs.ts');
const { useApp } = await import('../src/ui/song.ts');
const { useToasts } = await import('../src/ui/toast.ts');
const { pressPad, stopAll } = await import('../src/ui/looper/play.ts');
const { validateProject } = await import('../src/storage/validate.ts');

const studio = () => useStudio.getState();
const song = () => studio().project;
const beat = beats.find((b) => b.name === 'Change for the Bus')!;
let at = 0;
async function tab() {
  const p = show(SoundsPanel, { placeOf: () => undefined });
  fire(p.get('Beats'), 'onClick');
  await vi.waitFor(async () => { await settle(); expect(p.find(`Play ${beat.name}`)).toBeDefined(); });
  return p;
}
const use = (p: Awaited<ReturnType<typeof tab>>) => fire(p.get(`Use this beat: ${beat.name}`), 'onClick');

beforeEach(() => {
  at = 0;
  vi.spyOn(transport, 'position').mockImplementation(() => at);
  useSounds.setState({ open: true });
  studio().open(newProject('Song'));
});
afterEach(() => { line.cut = false; closeAll(); useTransportState.setState({ playing: false, recording: false }); useInput.setState({ armed: [] }); vi.unstubAllGlobals(); vi.stubGlobal('indexedDB', storage); vi.restoreAllMocks(); });

// The first test, because what was fetched once is there for good.
it('says why the beats can\'t be fetched, and gets them with Try again', async () => {
  line.cut = true;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const p = show(SoundsPanel, { placeOf: () => undefined });
  fire(p.get('Beats'), 'onClick');
  await vi.waitFor(async () => { await settle(); refresh(); expect(p.find('Try again')).toBeDefined(); });
  expect(p.text()).toContain('The beats can\'t be shown right now.');
  expect(p.text()).not.toContain('Getting the beats');
  line.cut = false;
  fire(p.get('Try again'), 'onClick');
  await vi.waitFor(async () => { await settle(); refresh(); expect(p.find(`Play ${beat.name}`)).toBeDefined(); });
});

it('is the first tab and says what a beat is, how long it is, and that it is free', async () => {
  const p = await tab();
  expect(attribute(p.all('nav')[0]!.children[1]!, 'type')).toBe('button');
  expect(p.all('nav')[0]!.words.startsWith('Beats')).toBe(true);
  expect(p.text()).toMatch(/Boom bap, 90 bpm, Em, 2:\d\d/);
  expect(p.text()).toContain('Use them in your songs however you like, also for money.');
  expect(p.all('li')).toHaveLength(16);
});

describe('hearing one', () => {
  it('plays, pauses, moves and goes quiet when the song plays or the tab closes', async () => {
    vi.spyOn(Player.prototype, 'unlock').mockResolvedValue();
    const play = vi.spyOn(Player.prototype, 'play').mockResolvedValue(), seek = vi.spyOn(Player.prototype, 'seek');
    const p = await tab();
    fire(p.get(`Play ${beat.name}`), 'onClick');
    await vi.waitFor(() => expect(play).toHaveBeenCalledTimes(1));
    refresh();
    const place = p.get(`Position in ${beat.name}`);
    expect([useBeat.getState(), attribute(place, 'max')]).toEqual([{ id: beat.id, playing: true }, beat.seconds]);
    place.value = '20';
    fire(place, 'onChange');
    expect(seek).toHaveBeenLastCalledWith(20);
    expect(attribute(p.get(`Position in ${beat.name}`), 'aria-valuetext')).toMatch(/^0:20 of .*, Verse$/);
    fire(p.get(`Pause ${beat.name}`), 'onClick');
    expect(useBeat.getState()).toEqual({ id: beat.id, playing: false });
    fire(p.get(`Play ${beat.name}`), 'onClick');
    useTransportState.setState({ playing: true });
    expect(useBeat.getState().playing).toBe(false);
    fire(p.get('Packs'), 'onClick');
    expect(useBeat.getState().id).toBeNull();
    // Nothing of this touches the song.
    expect([song().tracks, studio().past]).toEqual([[], []]);
  });
  it('stops when a pad of the Looper is pressed', async () => {
    vi.spyOn(Player.prototype, 'unlock').mockResolvedValue();
    const play = vi.spyOn(Player.prototype, 'play').mockResolvedValue();
    const p = await tab();
    fire(p.get(`Play ${beat.name}`), 'onClick');
    await vi.waitFor(() => expect(play).toHaveBeenCalledTimes(1));
    const pressed = pressPad(0);
    expect(useBeat.getState()).toEqual({ id: beat.id, playing: false });
    // Let go of again before it was ready.
    await pressPad(0);
    await pressed;
    stopAll();
  });
  it('leaves the arrow keys to its slider', async () => {
    vi.spyOn(Player.prototype, 'unlock').mockResolvedValue();
    vi.spyOn(Player.prototype, 'play').mockResolvedValue();
    const seek = vi.spyOn(transport, 'seek').mockImplementation(() => {});
    const p = await tab();
    fire(p.get(`Play ${beat.name}`), 'onClick');
    refresh();
    // The stand-in elements don't know :not(), which tells sliders from fields somebody types in.
    class Slider { matches = (selector: string) => selector === `input[type=${attribute(p.get(`Position in ${beat.name}`), 'type')}]`; closest = () => null; }
    vi.stubGlobal('HTMLElement', Slider);
    const press = (key: string, target: unknown) => {
      const preventDefault = vi.fn();
      handleKey({ key, code: key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, defaultPrevented: false, target, preventDefault } as unknown as KeyboardEvent);
      return preventDefault.mock.calls.length;
    };
    const slider = new Slider();
    expect([press('ArrowRight', slider), press('ArrowLeft', slider), seek.mock.calls.length]).toEqual([0, 0, 0]);
    expect([press('ArrowRight', null), seek.mock.calls.length]).toEqual([1, 1]);
  });
  it('stays quiet while something is recorded', async () => {
    const p = await tab();
    useTransportState.setState({ recording: true });
    fire(p.get(`Play ${beat.name}`), 'onClick');
    expect(useBeat.getState().id).toBeNull();
    use(p);
    expect(song().tracks).toEqual([]);
    expect(useToasts.getState().toasts.at(-1)!.text).toContain('Stop recording first');
  });
});

describe('using one', () => {
  it('fills a song without clips in one step, with a chosen track for the voice on top', async () => {
    const empty = addTrack({ ...newProject('Song'), key: 'C' }, newTrack('audio', 'Guitar'));
    studio().open(empty);
    useInput.setState({ armed: [empty.tracks[0]!.id] });
    use(await tab());
    const [voice, guitar, drums] = song().tracks;
    expect([voice!.name, voice!.kind, voice!.regions, guitar!.name, drums!.name]).toEqual(['Voice', 'audio', [], 'Guitar', 'Drums']);
    expect([studio().selection.trackId, useInput.getState().armed]).toEqual([voice!.id, []]);
    expect([song().bpm, song().key, song().markers.map((m) => m.name), song().mastering]).toEqual([90, 'Em', beat.sections.map((s) => s.name), null]);
    expect(song().tracks).toHaveLength(beat.tracks.length + 2);
    validateProject(JSON.parse(JSON.stringify(song())));
    expect(studio().past).toHaveLength(1);
    studio().undo();
    expect(song()).toBe(empty);
  });
  it('asks in a song that has something, and adds the tracks at the bar of the playhead in its tempo and key', async () => {
    const begun = addTrack({ ...newProject('Song'), bpm: 120, key: 'Am' }, { ...newTrack('instrument', 'Bass'), regions: [newMidiRegion(0, 2)] });
    studio().open(begun);
    at = 5;
    const p = await tab(), dialog = show(DialogHost, {});
    use(p);
    expect(song()).toBe(begun);
    refresh();
    expect(dialog.text()).toContain('at 120 bpm, like the song');
    fire(dialog.get('Add to this song'), 'onClick');
    expect([song().id, song().bpm, song().key, studio().past.length]).toEqual([begun.id, 120, 'Am', 1]);
    const added = song().tracks.slice(1);
    expect(added).toHaveLength(beat.tracks.length);
    expect(added.some((t) => t.name === 'Bass 2')).toBe(true);
    expect(Math.min(...added.flatMap((t) => t.regions.map((r) => r.start)))).toBeCloseTo(4);
    expect(song().markers[1]).toMatchObject({ name: 'Verse', time: 4 + 4 * 2 });
    studio().undo();
    expect(song()).toBe(begun);
  });
  it.each<[string, Partial<Project>]>([
    ['lyrics', { notes: 'First line' }], ['a marker', { markers: [{ id: 'm', time: 0, name: 'Verse' }] }], ['mastering', { mastering: newMastering('warm') }],
    ['a bus', { buses: [{ id: 'b', name: 'Room', returnLevel: 1, effects: [] }] }], ['a cover', { cover: 'data:image/png;base64,' }],
    ['a recording without its clip', { assets: { take: { id: 'take', name: 'take', kind: 'audio', ext: 'wav', duration: 1 } } }],
  ])('asks as well when there is only %s', async (_, has) => {
    const begun = { ...newProject('Song'), ...has };
    studio().open(begun);
    const p = await tab(), dialog = show(DialogHost, {});
    use(p);
    refresh();
    expect(song()).toBe(begun);
    expect(dialog.text()).toContain('from the start of the bar the playhead is in');
    fire(dialog.get('Cancel'), 'onClick');
  });
  it('numbers the buses of a beat that is added again', async () => {
    const p = await tab(), dialog = show(DialogHost, {});
    use(p);
    use(p);
    refresh();
    fire(dialog.get('Add to this song'), 'onClick');
    expect(song().buses.map((b) => b.name)).toEqual(['Glue', 'Room', 'Glue 2', 'Room 2']);
    // The new tracks go to the new ones.
    expect(song().tracks.at(-1)!.sends.at(-1)!.busId).toBe(song().buses[2]!.id);
  });
  it('or opens it as a song of its own', async () => {
    const begun = addTrack(newProject('Song'), { ...newTrack('instrument', 'Bass'), regions: [newMidiRegion(0, 2)] });
    studio().open(begun);
    const p = await tab(), dialog = show(DialogHost, {});
    use(p);
    refresh();
    fire(dialog.get('Open as a new song'), 'onClick');
    await vi.waitFor(() => expect(song().name).toBe(beat.name));
    expect([song().bpm, song().key, song().tracks[0]!.name, studio().selection.trackId]).toEqual([90, 'Em', 'Voice', song().tracks[0]!.id]);
    expect(useApp.getState().screen).toBe('studio');
  });
});
