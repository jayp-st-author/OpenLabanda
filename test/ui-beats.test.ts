/** The Beats tab: hearing a beat, and using it in an empty song, in one that has something, and as a new one. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attribute, closeAll, fire, refresh, settle, show } from './dock-kit.ts';
import { FakeDb, openFake } from './fake-db.ts';
import { addTrack, newMidiRegion, newProject, newTrack } from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';
import { Player } from '../src/engine/player.ts';

vi.stubGlobal('indexedDB', openFake(new FakeDb()));
const { default: SoundsPanel } = await import('../src/ui/sounds/SoundsPanel.tsx');
const { useSounds } = await import('../src/ui/sounds/state.ts');
const { useBeat } = await import('../src/ui/sounds/beat.ts');
const { beats } = await import('../src/sounds/beats.ts');
const { DialogHost } = await import('../src/ui/dialogs/ask.tsx');
const { transport, useTransportState } = await import('../src/ui/session.ts');
const { useInput } = await import('../src/ui/inputs.ts');
const { useApp } = await import('../src/ui/song.ts');
const { useToasts } = await import('../src/ui/toast.ts');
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
afterEach(() => { closeAll(); useTransportState.setState({ playing: false, recording: false }); useInput.setState({ armed: [] }); vi.restoreAllMocks(); });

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
