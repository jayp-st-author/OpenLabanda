import { expect, it } from 'vitest';
import { addTrack, newTrack } from '../src/model/ops.ts';
import { studio, ui } from './ui-kit.ts';

it('bends the played track by two semitones and lets go of it when another is chosen', async () => {
  const input = { id: 'keys', name: 'Keys', state: 'connected', onmidimessage: null as null | ((e: { data: number[] }) => void) };
  Object.assign(navigator, { requestMIDIAccess: async () => ({ inputs: new Map([['keys', input]]) }) });
  const bends: [string, number][] = [];
  Object.assign(ui.session.player, { bend: (id: string, semitones: number) => bends.push([id, semitones]), noteOn: () => {}, noteOff: () => {} });
  const { startMidi } = await import('../src/ui/midi-input.ts');
  const send = (...data: number[]) => { input.onmidimessage!({ data }); return bends.splice(0); };
  const bass = newTrack('instrument', 'Bass');
  studio().edit('Add track', (p) => addTrack(p, bass));
  const [vocals, , keys] = studio().project!.tracks;

  studio().selectTrack(keys!.id);
  await startMidi();
  expect(send(0xe0, 127, 127)).toEqual([[keys!.id, 2]]);
  expect(send(0xe0, 0, 0)).toEqual([[keys!.id, -2]]);
  studio().selectTrack(bass.id);
  expect(send(0x90, 60, 100)).toEqual([[keys!.id, 0], [bass.id, -2]]);
  expect(send(0x90, 62, 100)).toEqual([]);
  // An arm of the person's holds the keys on its track; one that Record made for the take before doesn't.
  const { arm } = await import('../src/ui/recording.ts');
  await arm(keys!, false);
  expect(send(0x90, 62, 100)).toEqual([[bass.id, 0], [keys!.id, -2]]);
  await arm(null);
  await arm(keys!, false, true);
  expect(send(0x90, 62, 100)).toEqual([[keys!.id, 0], [bass.id, -2]]);
  await arm(null);
  // Nothing to play on an audio track, but the wheel still lets go of the one before.
  studio().selectTrack(vocals!.id);
  expect(send(0xe0, 0, 64)).toEqual([[bass.id, 0]]);
});
