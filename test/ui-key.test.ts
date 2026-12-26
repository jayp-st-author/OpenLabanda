/** Changing the key of the song: transposing it, or only its label. */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { attribute, closeAll, fire, focused, press, refresh, show, Stand } from './dock-kit.ts';
import { addTrack, newAudioRegion, newMidiRegion, newProject, newTrack } from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';
import type { AudioRegion, MidiRegion, Project } from '../src/model/types.ts';

const dialogs = await import('../src/ui/dialogs/KeyDialog.tsx');
const { DialogHost } = await import('../src/ui/dialogs/ask.tsx');
const { semitonesUp, transposeSong } = await import('../src/ui/transpose.ts');
const { watchExact } = await import('../src/ui/exact-watch.ts');
const { useToasts } = await import('../src/ui/toast.ts');
Object.assign(Stand.prototype, { showModal() {}, close() {} });

const changeKey = (key: string) => { dialogs.changeKey(key); refresh(); };
const studio = () => useStudio.getState();
const note = (pitch: number) => newMidiRegion(0, 2, [{ start: 0, duration: 1, pitch, velocity: 1 }]);
const pads = (mode: string) => ({ id: 'sampler', params: { mode }, pads: [] });
function song(): Project {
  const track = (kind: 'audio' | 'instrument' | 'drums', name: string, more: object) => ({ ...newTrack(kind, name), ...more });
  const tuning = { bypass: false, tonic: 11, scale: [0, 2, 4], strength: 1, mix: 1 };
  const render = { assetId: 'r' };
  return [
    track('audio', 'Voice', { regions: [{ ...newAudioRegion('a', 0, 2, 'v'), pitchShift: 0.1 }], autoPitch: { ...tuning, character: 'basement', before: tuning }, effects: [{ id: 'e', type: 'vocal-harmonizer', bypass: false, params: { tonic: '10' } }] }),
    track('instrument', 'Keys', { regions: [note(60)] }),
    track('drums', 'Drums', { regions: [note(36)] }),
    track('instrument', 'Pads', { regions: [note(40)], instrument: pads('pads') }),
    track('instrument', 'Sample on keys', { regions: [note(40)], instrument: pads('keys') }),
    track('instrument', 'Exact', { regions: [note(50), { ...note(52), start: 2 }], playback: 'exact', exact: render }),
    track('drums', 'Exact drums', { regions: [note(36)], playback: 'exact', exact: render }),
  ].reduce(addTrack as never, { ...newProject('Song'), key: 'C', assets: { r: { id: 'r', name: 'r', kind: 'audio', ext: 'wav', duration: 4 } } }) as Project;
}
const pitch = (i: number) => (studio().project.tracks[i]!.regions[0] as MidiRegion).notes[0]!.pitch;
beforeEach(() => { studio().open(song()); useToasts.setState({ toasts: [] }); });
afterEach(closeAll);

it('transposes everything but the drums, in one step, and keeps the sound of Exact tracks', () => {
  const stop = watchExact();
  const before = studio().project;
  const host = show(DialogHost, {});
  changeKey('Eb');
  fire(host.get('Transpose the song to E♭'), 'onClick');
  const { key, tracks } = studio().project;
  expect(key).toBe('Eb');
  expect(tracks[0]).toMatchObject({ regions: [{ pitchShift: 3.1, duration: 2 }], autoPitch: { tonic: 2, scale: [0, 2, 4], before: { tonic: 2 } }, effects: [{ params: { tonic: '1' } }] });
  expect([1, 2, 3, 4].map(pitch)).toEqual([63, 36, 40, 43]);
  expect(tracks[5]).toMatchObject({ kind: 'audio', playback: 'editable' });
  expect((tracks[5]!.regions as AudioRegion[]).map((r) => [r.assetId, r.start, r.offset, r.pitchShift])).toEqual([['r', 0, 0, 3], ['r', 2, 2, 3]]);
  expect(tracks[6]).toBe(before.tracks[6]);
  // Nothing now plays "your clips with our effects", so nothing says so.
  expect(useToasts.getState().toasts).toEqual([]);
  studio().undo();
  expect(studio().project).toBe(before);
  stop();
});
it('goes the short way by itself and the other way when asked', () => {
  const host = show(DialogHost, {});
  changeKey('A');
  expect(host.get('Down 3 semitones').fiber.props['aria-checked']).toBe(true);
  fire(host.get('Up 9 semitones'), 'onClick');
  fire(host.get('Transpose the song to A'), 'onClick');
  expect(pitch(1)).toBe(69);
});
it('moves the radio choice and focus together with the arrows', () => {
  const host = show(DialogHost, {});
  changeKey('A');
  const down = host.get('Down 3 semitones');
  const up = host.get('Up 9 semitones');
  down.focus();
  expect([attribute(down, 'tabIndex'), attribute(up, 'tabIndex')]).toEqual([0, -1]);
  expect(press(down, 'ArrowDown')).toEqual({ prevented: true, stopped: true });
  expect(focused.el).toBe(up);
  expect([attribute(down, 'tabIndex'), attribute(up, 'tabIndex')]).toEqual([-1, 0]);
  expect(attribute(up, 'aria-checked')).toBe(true);
});
it('says what can\'t go that far, leaves it alone, and never moves anything by octaves', () => {
  const host = show(DialogHost, {});
  studio().edit('Set up', (p) => ({ ...p, tracks: p.tracks.map((t, i) => (i === 0 ? { ...t, regions: [{ ...t.regions[0]!, pitchShift: 23 } as AudioRegion] } : i === 1 ? { ...t, regions: [note(126), note(60)] } : t)) }));
  const before = studio().project;
  changeKey('Eb');
  expect(host.text()).toContain('1 note and 1 audio clip are too high to go that far.');
  fire(host.get('Cancel'), 'onClick');
  expect(studio().project).toBe(before);
  changeKey('Eb');
  fire(host.get('Transpose without them'), 'onClick');
  expect([(studio().project.tracks[0]!.regions[0] as AudioRegion).pitchShift, pitch(1), (studio().project.tracks[1]!.regions[1] as MidiRegion).notes[0]!.pitch]).toEqual([23, 126, 63]);
  studio().undo();
  changeKey('Eb');
  // The other way there is room.
  fire(host.get('Down 9 semitones'), 'onClick');
  expect(host.find('Cancel')).toBeUndefined();
  fire(host.get('Transpose the song to E♭'), 'onClick');
  expect(pitch(1)).toBe(117);
});
it('up and back down gives the same song', () => {
  const start = { ...song(), tracks: song().tracks.slice(0, 5) };
  for (const by of [1, 6, 11]) expect(transposeSong(transposeSong(start, by, 'Eb'), -by, 'C')).toEqual(start);
});
it('changes only the label when asked, or when there is nothing to transpose', () => {
  const host = show(DialogHost, {});
  changeKey('D');
  fire(host.get('Only change the label'), 'onClick');
  expect([studio().project.key, pitch(1)]).toEqual(['D', 60]);
  changeKey('Dm');
  expect([studio().project.key, studio().past.length]).toEqual(['Dm', 2]);
  expect([semitonesUp({ ...song(), key: null }, 'D'), semitonesUp({ ...song(), tracks: song().tracks.slice(2, 4) }, 'D'), semitonesUp(song(), null)]).toEqual([null, null, null]);
});
