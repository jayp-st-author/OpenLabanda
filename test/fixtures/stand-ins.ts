/** Small versions of the modules the importers call, so their tests don't depend on them. */
import type { EffectDef } from '../../src/effects/types.ts';
import type { ImportDeps, MidiFile } from '../../src/import/types.ts';
import { openZip } from '../../src/storage/zip.ts';

export function readMidi(data: Uint8Array): MidiFile {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length < 14 || view.getUint32(0) !== 0x4d546864) throw new Error('not MIDI');
  const perBeat = view.getUint16(12);
  let bpm = 120;
  const tracks: MidiFile['tracks'] = [];
  for (let at = 14; at + 8 <= data.length;) {
    const end = at + 8 + view.getUint32(at + 4);
    let p = at + 8;
    let tick = 0;
    let status = 0;
    const track: MidiFile['tracks'][number] = { name: '', channel: 0, notes: [] };
    const held = new Map<number, { tick: number; velocity: number }>();
    const number = () => { let v = 0; let b; do { b = data[p++]!; v = (v << 7) | (b & 127); } while (b & 128); return v; };
    while (p < end) {
      tick += number();
      if (data[p]! & 128) status = data[p++]!;
      if (status === 0xff) {
        const kind = data[p++]!;
        const size = number();
        if (kind === 0x51) bpm = 60e6 / ((view.getUint16(p) << 8) | data[p + 2]!);
        if (kind === 3) track.name = new TextDecoder().decode(data.subarray(p, p + size));
        p += size;
        continue;
      }
      const [pitch, velocity] = [data[p]!, data[p + 1]!];
      p += 2;
      track.channel = status & 15;
      const start = held.get(pitch);
      if (start) {
        const second = 60 / bpm / perBeat;
        track.notes.push({ start: start.tick * second, duration: (tick - start.tick) * second, pitch, velocity: start.velocity });
        held.delete(pitch);
      }
      if (status >> 4 === 9 && velocity) held.set(pitch, { tick, velocity: velocity / 127 });
    }
    tracks.push(track);
    at = end;
  }
  return { bpm, timeSignature: [4, 4], tracks };
}

const effect = (id: string, name: string, match: EffectDef['match'], bandlab: string[]): EffectDef => ({
  id, name, match, bandlab, category: 'utility', about: '', create: () => { throw new Error('unused'); },
  params: [
    { type: 'number', key: 'dryWetMix', label: 'Wet', min: 0, max: 1, default: 0.3, unit: '' },
    { type: 'number', key: 'mix', label: 'Mix', min: 0, max: 0.75, default: 0.5, unit: '' },
    { type: 'number', key: 'amount', label: 'Amount', min: 0, max: 10, default: 3, unit: '' },
  ],
});
const effects = [
  effect('squash', 'Compressor', 'similar', ['compressor', 'limiter']), effect('eq', 'Equalizer', 'measured', ['visualEq']),
  effect('room', 'Reverb', 'similar', ['reverbHybrid']), effect('echo', 'Delay', 'similar', ['delay']),
];

export const deps: ImportDeps = {
  openZip,
  readMidi,
  effectForBandlab: (slug) => {
    const def = effects.find((e) => e.bandlab.includes(slug));
    return def && { def, defaults: { amount: slug === 'limiter' ? 9 : 3, dryWetMix: 0.3 } };
  },
  resolveParams: (def, params) => Object.fromEntries(def.params.map((p) => [p.key, params[p.key] ?? p.default])),
  matchImported: (name, type) => ({ id: type.includes('drum') ? 'kit' : 'keys', confident: /grand|flute/.test(name) }),
};
