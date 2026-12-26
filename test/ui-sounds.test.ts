/** The Sounds panel: finding, hearing and adding sounds, and what the browser keeps. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attribute, closeAll, fire, focused, press, refresh, settle, show } from './dock-kit.ts';
import { FakeDb, openFake } from './fake-db.ts';
import { addTrack, newMidiRegion, newProject, newTrack } from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';
import type { AudioRegion, MidiRegion, Project } from '../src/model/types.ts';
import { encodeWav } from '../src/export/wav.ts';
import { instrumentById } from '../src/instruments/registry.ts';
import { loopNotes } from '../src/sounds/fit.ts';
import type { Loop, Sound } from '../src/sounds/types.ts';

const fake = new FakeDb();
vi.stubGlobal('indexedDB', openFake(fake));
const { default: SoundsPanel } = await import('../src/ui/sounds/SoundsPanel.tsx');
const state = await import('../src/ui/sounds/state.ts');
const { addSound, soundToDrum, soundToPad } = await import('../src/ui/sounds/put.ts');
const { entry, useListening } = await import('../src/ui/sounds/listen.ts');
const { addFiles, changeSound, deleteSound, readMine, useMine } = await import('../src/ui/sounds/mine.ts');
const { ours, packs } = await import('../src/sounds/catalogue.ts');
const { audio, transport, db, player, useTransportState } = await import('../src/ui/session.ts');
const { useInput } = await import('../src/ui/inputs.ts');
const { useNotes, toggleNotes } = await import('../src/ui/notes.ts');
const { unsavedSounds } = await import('../src/ui/sounds.ts');
const { useToasts } = await import('../src/ui/toast.ts');
const { SHORTCUTS } = await import('../src/ui/shortcuts.ts');

const { useSounds } = state;
const studio = () => useStudio.getState();
const song = () => studio().project;
const sound = (id: string) => ours.find((s) => s.id === id)!;
const bass = sound('nodding-off/sinks-a-half-step'), beat = sound('nodding-off/kick-drops-out');
const track = (instrument: string, kind: 'instrument' | 'drums' = 'instrument') => ({ ...newTrack(kind, instrument), instrument: { id: instrument, params: {} } });
const open = (...tracks: ReturnType<typeof newTrack>[]) => studio().open(tracks.reduce<Project>((p, t) => addTrack(p, t), { ...newProject('Song'), bpm: 120, key: 'Em' }));
const wav = (seconds: number, name: string) => {
  const buffer = new AudioBuffer({ length: seconds * 44100, numberOfChannels: 1, sampleRate: 44100 });
  buffer.copyToChannel(Float32Array.from({ length: buffer.length }, (_, i) => 0.3 * Math.sin(i / 20)), 0);
  return new File([encodeWav(buffer, 16)], name, { type: 'audio/wav' });
};
/** With a clip in it a song has its own tempo. */
const begun = () => ({ ...track('grand-piano'), regions: [newMidiRegion(0, 1)] });
let at = 0;
const panel = () => show(SoundsPanel, { placeOf: () => undefined });
const rows = (p: ReturnType<typeof show>) => p.all('[role="row"]');

beforeEach(() => {
  at = 0;
  vi.spyOn(transport, 'position').mockImplementation(() => at);
  open();
  useSounds.setState({ open: true, favourites: [], collections: [], recent: [], listening: true });
});
afterEach(() => { closeAll(); useTransportState.setState({ recording: false, padTake: null }); useInput.setState({ armed: [] }); vi.restoreAllMocks(); });

describe('into the song', () => {
  it('goes to the bar of the playhead on a new track, in the key and tempo of the song, as one step', async () => {
    open(begun());
    at = 5.3;
    await addSound(bass);
    const [, t] = song().tracks, clip = t!.regions[0] as MidiRegion;
    expect([t!.kind, t!.instrument!.id, clip.start, clip.duration, clip.name]).toEqual(['instrument', 'upright-bass', 4, 8, bass.name]);
    // From D minor to E minor.
    expect(clip.notes[0]!.pitch).toBe((bass as { notes: { pitch: number }[] }).notes[0]!.pitch + 2);
    expect([...studio().selection.regionIds]).toEqual([clip.id]);
    expect(studio().past).toHaveLength(1);
    // Leaves room for the other loops; what is on a track already keeps its level.
    expect(t!.volume).toBeLessThan(0.5);
    studio().undo();
    expect(song().tracks).toHaveLength(1);
  });
  it('the first loop of a song without clips gives it its tempo, and its key if there is none, in the same step', async () => {
    const retime = vi.spyOn(player, 'retime');
    studio().open({ ...newProject('Song'), bpm: 120, key: null });
    at = 5.3;
    const { start } = (await addSound(bass))!;
    const bar = 240 / bass.bpm!;
    expect([song().bpm, song().key, studio().past.length]).toEqual([bass.bpm, 'Dm', 1]);
    // Clip and playhead stay in the third bar.
    expect([start / bar, at * retime.mock.calls[0]![0] / bar].map((x) => +x.toFixed(6))).toEqual([2, 2.65]);
    await addSound(packs[4]!.sounds[0]!);
    expect([song().bpm, song().key]).toEqual([bass.bpm, 'Dm']);
    studio().undo();
    studio().undo();
    expect([song().bpm, song().key, song().tracks]).toEqual([120, null, []]);
    open();
    await addSound(bass);
    expect([song().bpm, song().key]).toEqual([bass.bpm, 'Em']);
  });
  it('the same loop twice is two steps', async () => {
    studio().open({ ...newProject('Song'), bpm: 120, key: null });
    await addSound(bass);
    const after = song();
    await addSound(bass);
    expect([song().tracks.length, studio().past.length]).toEqual([2, 2]);
    studio().undo();
    expect(song()).toBe(after);
    expect([song().tracks.length, song().bpm, song().key]).toEqual([1, bass.bpm, 'Dm']);
  });
  it('the first loop with a key sets it while there are only drums, and leaves the tempo', async () => {
    studio().open({ ...newProject('Song'), bpm: 120, key: null });
    await addSound(beat);
    expect([song().bpm, song().key]).toEqual([beat.bpm, null]);
    studio().edit('Tempo', (p) => ({ ...p, bpm: 100 }));
    const before = song();
    await addSound(bass);
    expect([song().bpm, song().key, studio().past.length]).toEqual([100, 'Dm', 3]);
    studio().undo();
    expect(song()).toBe(before);
    // Something with a pitch is there, and nobody knows its key.
    studio().open({ ...addTrack(newProject('Song'), begun()), key: null });
    await addSound(bass);
    expect(song().key).toBeNull();
  });
  it('leaves the instrument that is being recorded alone', async () => {
    open(track('grand-piano'), track('grand-piano'), { ...track('sampler', 'drums'), instrument: { id: 'sampler', params: {}, pads: [] } });
    const [armed, other, sampler] = song().tracks.map((t) => t.id);
    useInput.setState({ armed: [armed!] });
    useTransportState.setState({ recording: true });
    await addSound(bass, { time: 0, trackId: armed! });
    await addSound(bass, { time: 0, trackId: other! });
    useTransportState.setState({ recording: false, padTake: async () => {} });
    await addSound(beat, { time: 0, trackId: sampler! });
    expect(song().tracks.map((t) => [t.instrument!.id, t.regions.length])).toEqual([['grand-piano', 0], ['upright-bass', 1], ['sampler', 0], ['upright-bass', 1], ['dusty-kit', 1]]);
  });
  it('does nothing when another song is open by the time the sound is ready', async () => {
    const sampler = { ...track('sampler', 'drums'), instrument: { id: 'sampler', params: {}, pads: [] } };
    const clap = sound('hit/house-kit/39') as Parameters<typeof soundToDrum>[0];
    const own: Sound = { type: 'audio', id: 'own', name: 'Own', pack: '', kind: null, genres: [], moods: [], bpm: null, key: null, follows: false, seconds: 1, ext: 'wav', file: async () => wav(1, 'own.wav') };
    const kept = unsavedSounds().size;
    for (const put of [
      () => soundToPad(clap, song().tracks[0]!.id, 40), () => soundToDrum(sound('note/grand-piano') as typeof clap, song().tracks[1]!.id, 38), () => addSound(own),
    ]) {
      open(sampler, track('rock-kit', 'drums'));
      const waiting = put();
      // The same tracks, as in a copy of the song.
      studio().open({ ...song(), id: 'another' });
      const now = song();
      await waiting;
      expect(song()).toBe(now);
    }
    expect(unsavedSounds().size).toBe(kept);
  });
  it('goes on the chosen track with its instrument while there is room, and else on a new one', async () => {
    open(track('upright-bass'), begun());
    studio().selectTrack(song().tracks[0]!.id);
    await addSound(bass);
    at = 8;
    await addSound(bass);
    expect(song().tracks.map((t) => t.regions.length)).toEqual([2, 1]);
    await addSound(bass);
    expect(song().tracks.map((t) => t.regions.length)).toEqual([2, 1, 1]);
  });
  it('gives an empty track of its kind the instrument, and leaves one with clips or pads alone', async () => {
    const pads = { ...track('sampler', 'drums'), instrument: { id: 'sampler', params: {}, pads: [{ pitch: 36, name: 'x', assetId: 'x', gain: 1, pan: 0, tune: 0, offset: 0, length: 0, chokeGroup: 0, oneShot: true }] } };
    open(track('grand-piano'), track('rock-kit', 'drums'), pads, begun());
    const [piano, kit, sampler] = song().tracks.map((t) => t.id);
    await addSound(bass, { time: 1.5, trackId: piano! });
    expect(song().tracks[0]).toMatchObject({ instrument: { id: 'upright-bass' }, regions: [{ start: 1.5 }] });
    expect(studio().past).toHaveLength(1);
    await addSound(beat, { time: 0, trackId: kit! });
    expect(song().tracks[1]!.instrument!.id).toBe('dusty-kit');
    await addSound(beat, { time: 0, trackId: sampler! });
    await addSound(sound('note/grand-piano'), { time: 2, trackId: piano! });
    expect(song().tracks.map((t) => [t.instrument!.id, t.regions.length])).toEqual([['upright-bass', 1], ['dusty-kit', 1], ['sampler', 0], ['grand-piano', 1], ['dusty-kit', 1], ['grand-piano', 1]]);
    expect(studio().past).toHaveLength(4);
  });
  it('a loop on a pad is played into it, in the tempo of the song', async () => {
    open({ ...track('sampler', 'drums'), instrument: { id: 'sampler', params: {}, pads: [] } });
    await soundToPad(bass, song().tracks[0]!.id, 40);
    const [pad] = song().tracks[0]!.instrument!.pads!;
    expect([pad!.pitch, pad!.name, song().bpm, studio().past.length]).toEqual([40, bass.name, 120, 1]);
    // Four bars at 120.
    expect(song().assets[pad!.assetId]!.duration).toBeCloseTo(8, 2);
    expect(audio.get(pad!.assetId)!.getChannelData(0).some((v) => Math.abs(v) > 0.01)).toBe(true);
  });
  it('a single sound takes the place of a drum, or fills a pad', async () => {
    const sampler = { ...track('sampler', 'drums'), instrument: { id: 'sampler', params: {}, pads: [] } };
    open(track('rock-kit', 'drums'), sampler);
    const clap = sound('hit/house-kit/39') as Parameters<typeof soundToDrum>[0];
    await soundToDrum(clap, song().tracks[0]!.id, 38);
    expect(song().tracks[0]!.instrument!.params['sound.38']).toBe('house-kit/39');
    await soundToPad(clap, song().tracks[1]!.id, 40);
    const [pad] = song().tracks[1]!.instrument!.pads!;
    expect([pad!.pitch, pad!.name, unsavedSounds().has(pad!.assetId), !!song().assets[pad!.assetId]]).toEqual([40, clap.name, true, true]);
    expect(studio().past).toHaveLength(2);
  });
});

describe('the panel', () => {
  it('shows packs first, and a pack with its sounds', () => {
    const p = panel();
    expect(rows(p)).toHaveLength(0);
    fire(p.get(/^Nodding Off/), 'onClick');
    expect(rows(p)).toHaveLength(packs[0]!.sounds.length);
    fire(p.get('All packs'), 'onClick');
    expect(rows(p)).toHaveLength(0);
    const search = p.get('Search sounds');
    search.value = 'upright lofi';
    fire(search, 'onChange');
    expect(p.text()).toContain('1 sound found');
    expect(attribute(rows(p)[0]!, 'aria-label')).toBe('Sinks a half step, Upright Bass, 4 bars, 78 bpm, Dm');
  });
  it('says so when the song is not in 4/4', () => {
    const p = panel();
    expect(p.text()).not.toContain('4/4');
    studio().edit('Meter', (x) => ({ ...x, timeSignature: [3, 4] }));
    refresh();
    expect(p.text()).toContain("This song is in 3/4. The loops are in 4/4, so their bars don't line up with it.");
  });
  it('plays a clicked sound until the next click, and the one the arrows reach', async () => {
    const p = panel();
    fire(p.get(/^Nodding Off/), 'onClick');
    fire(rows(p)[0]!, 'onClick');
    expect(useListening.getState().id).toBe(packs[0]!.sounds[0]!.id);
    refresh();
    expect(attribute(rows(p)[0]!, 'aria-label')).toContain(', playing');
    fire(rows(p)[0]!, 'onClick');
    expect(useListening.getState().id).toBeNull();
    expect(press(rows(p)[0]!, 'ArrowDown').prevented).toBe(true);
    expect([useListening.getState().id, focused.el === rows(p)[1]]).toEqual([packs[0]!.sounds[1]!.id, true]);
    press(rows(p)[1]!, 'Enter');
    expect(useListening.getState().id).toBeNull();
    state.setListening(false);
    press(rows(p)[1]!, 'ArrowDown');
    expect([useListening.getState().id, focused.el === rows(p)[2]]).toEqual([null, true]);
    fire(rows(p)[2]!, 'onDoubleClick');
    await settle();
    expect(song().tracks).toHaveLength(1);
    expect(useSounds.getState().recent).toEqual([packs[0]!.sounds[2]!.id]);
  });
  it('really plays: a loop goes on, and closing the panel ends it', async () => {
    const def = instrumentById('upright-bass')!, calls: string[] = [];
    open(begun());
    vi.spyOn(player, 'unlock').mockResolvedValue();
    vi.spyOn(def, 'create').mockImplementation((ctx, _, { bpm }) => {
      calls.push(`made at ${bpm}`);
      return { output: ctx.createGain(), play: (pitch) => { calls.push(`play ${pitch}`); return () => {}; }, set() {}, sync() {}, stopAll: () => { calls.push('stop'); }, dispose() {} };
    });
    const p = panel();
    fire(p.get(/^Nodding Off/), 'onClick');
    fire(rows(p)[3]!, 'onClick');
    await vi.waitFor(() => expect(calls.length).toBeGreaterThan(2));
    // The clock of this context stands still, so there is one round of it, in the key and tempo of the song.
    expect(calls).toEqual(['made at 120', ...loopNotes(bass as Loop, 'Em', 120).map((n) => `play ${n.pitch}`)]);
    expect(useListening.getState().id).toBe(bass.id);
    p.close();
    expect([useListening.getState().id, calls.at(-1)]).toEqual([null, 'stop']);
    expect(useToasts.getState().toasts.filter((t) => t.tone === 'error')).toEqual([]);
  });
  it('goes quiet when another song opens or a recording begins, and stays quiet while it runs', () => {
    const p = panel();
    fire(p.get(/^Nodding Off/), 'onClick');
    const click = () => { fire(rows(p)[0]!, 'onClick'); return useListening.getState().id; };
    const id = packs[0]!.sounds[0]!.id;
    expect(click()).toBe(id);
    open();
    expect(useListening.getState().id).toBeNull();
    for (const [on, off] of [[{ padTake: async () => {} }, { padTake: null }], [{ recording: true }, { recording: false }]]) {
      expect(click()).toBe(id);
      useTransportState.setState(on!);
      expect(useListening.getState().id).toBeNull();
      expect(click()).toBeNull();
      useTransportState.setState(off!);
    }
  });
  it('is the only panel beside the song, and L opens it', () => {
    toggleNotes();
    if (!useNotes.getState().open) toggleNotes();
    expect(useSounds.getState().open).toBe(false);
    SHORTCUTS.find((s) => s.keys === 'L')!.run!();
    expect([useSounds.getState().open, useNotes.getState().open]).toEqual([true, false]);
  });
});

describe('what the browser remembers', () => {
  it('hearts and collections, after a reload too', async () => {
    const p = panel();
    fire(p.get(/^Nodding Off/), 'onClick');
    fire(p.get(`Favourite: ${bass.name}`), 'onClick');
    const id = state.addCollection('Rainy', [beat.id]);
    state.toggleInCollection(id, bass.id);
    fire(p.get('Favourites'), 'onClick');
    expect(rows(p)).toHaveLength(1);
    vi.resetModules();
    const again = (await import('../src/ui/sounds/state.ts')).useSounds.getState();
    expect([again.favourites, again.collections]).toEqual([[bass.id], [{ id, name: 'Rainy', sounds: [bass.id, beat.id] }]]);
    const back = state.deleteCollection(id);
    expect(useSounds.getState().collections).toEqual([]);
    back();
    expect(useSounds.getState().collections).toHaveLength(1);
    fire(p.get(`Favourite: ${bass.name}`), 'onClick');
    expect(useSounds.getState().favourites).toEqual([]);
  });
});

describe('own sounds', () => {
  it('do not stay in memory while the next ones are read', async () => {
    await audio.loadProject(song());
    const put = vi.spyOn(audio, 'put'), save = db.saveSound.bind(db), loaded: number[] = [];
    vi.spyOn(db, 'saveSound').mockImplementation((s) => { loaded.push(put.mock.calls.filter(([id]) => audio.has(id)).length); return save(s); });
    expect(await addFiles([wav(1, 'a.wav'), wav(1, 'b.wav'), wav(1, 'c.wav')])).toHaveLength(3);
    expect([loaded, put.mock.calls.some(([id]) => audio.has(id))]).toEqual([[1, 1, 1], false]);
    for (const { id } of await db.sounds()) await db.deleteSound(id);
  });
  it('are kept, found, changed, put in at the tempo of the song, and come back after deleting', async () => {
    expect(await addFiles([wav(1, 'Door slam.wav'), new File(['no sound'], 'notes.wav')])).toHaveLength(1);
    const texts = useToasts.getState().toasts.map((t) => t.text).join(' ');
    expect(texts).toContain('"notes.wav" can\'t be read as sound');
    const [mine] = useMine.getState().stored;
    expect(mine).toMatchObject({ name: 'Door slam', ext: 'wav', bpm: null, key: null, duration: 1 });
    // As after a reload: from the storage and nowhere else.
    useMine.setState({ stored: [], sounds: [] });
    await readMine();
    await changeSound(mine!.id, { name: 'Gate', tags: ['metal'], bpm: 60 });
    const p = panel();
    const search = p.get('Search sounds');
    search.value = 'metal gate';
    fire(search, 'onChange');
    expect(rows(p)).toHaveLength(1);

    await addSound(useMine.getState().sounds[0]!);
    const [t] = song().tracks;
    // Half the tempo of the song has the same beats, so it stays as it is.
    expect(t).toMatchObject({ kind: 'audio', name: 'Gate', regions: [{ assetId: mine!.id, playbackRate: 1, duration: 1 }] });
    expect([song().assets[mine!.id]!.name, unsavedSounds().has(mine!.id), studio().past.length]).toEqual(['Gate', true, 1]);
    studio().undo();
    expect([song().tracks, song().assets]).toEqual([[], {}]);

    await changeSound(mine!.id, { key: 'Dm' });
    await addSound(useMine.getState().sounds[0]!);
    await changeSound(mine!.id, { follows: false });
    await addSound(useMine.getState().sounds[0]!);
    expect(song().tracks.flatMap((x) => x.regions.map((r) => (r as AudioRegion).pitchShift))).toEqual([2, 0]);

    await deleteSound(mine!.id);
    expect(await db.sounds()).toEqual([]);
    useToasts.getState().toasts.find((x) => x.text.startsWith('“Gate” deleted'))!.actions![0]!.run();
    await vi.waitFor(async () => expect((await db.sounds()).map((s) => s.name)).toEqual(['Gate']));
  });
});

it('a loop comes in on the next beat, at the same beat of the bar', () => {
  expect(entry(10, null, 0.5, 2)).toEqual({ at: 10, into: 0 });
  const { at: when, into } = entry(10, 5.2, 0.5, 2);
  expect([when, into].map((x) => +x.toFixed(6))).toEqual([10.3, 1.5]);
  expect(entry(10, 4, 0.5, 2).into).toBeCloseTo(0);
});
