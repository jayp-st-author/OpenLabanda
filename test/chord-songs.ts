/** Music for the tests that turn chords into notes, played by our own instruments. */
import { effectById } from '../src/effects/registry.ts';
import { prepareWorklets } from '../src/engine/worklet.ts';
import { defaultInstrumentParams, instrumentById } from '../src/instruments/registry.ts';
import type { Note } from '../src/model/types.ts';
import { soundToChords } from '../src/analysis/chords.ts';
import { weights } from '../src/analysis/basic-pitch/weights.ts';
import { each, RATE, type Sound } from './instruments-render.ts';

export interface Piece { name: string; notes: Note[]; instruments: string[] }

/** Am, F, C and G in positions close together; then with sevenths and further apart. */
const PLAIN = [[57, 60, 64], [53, 57, 60], [52, 55, 60], [55, 59, 62]];
const RICH = [[50, 57, 60, 65], [43, 53, 59, 62], [48, 55, 59, 64], [45, 55, 60, 64]];
/** Open chords on a guitar: Em, C, G, D. */
const GUITAR = [[40, 47, 52, 55, 59, 64], [48, 52, 55, 60, 64], [43, 47, 50, 55, 59, 67], [50, 57, 62, 66]];

const note = (start: number, duration: number, pitch: number, velocity = 0.75): Note => ({ start: 0.15 + start, duration, pitch, velocity });
const chords = (all: number[][], each: number, length = 0.95): Note[] => all.flatMap((c, i) => c.map((p, k) => note(i * each, each * length, p, 0.7 + 0.05 * (k % 3))));
/** Quarters at 110 with a hit in between now and then, up and down the strings. */
const strum = (all: number[][]): Note[] => all.flatMap((c, i) => [0, 0.55, 0.82, 1.36].flatMap((at, hit) => {
  const strings = hit % 2 ? c.slice(-4).reverse() : c;
  const next = [0.55, 0.82, 1.36, 2.18][hit]!;
  return strings.map((p, k) => note(i * 2.18 + at + k * 0.012, next - at - k * 0.012 - 0.02, p, hit % 2 ? 0.6 : 0.8));
}));
const arpeggio = (all: number[][]): Note[] => all.flatMap((c, i) => [0, 1, 2, 3, 2, 1, 2, 3].map((k, n) => note((i * 8 + n) * 0.22, 0.21, (c[k] ?? c[k - 3]! + 12) + 7, n % 4 ? 0.6 : 0.85)));
const hands = (): Note[] => [
  ...PLAIN.flatMap((c, i) => [0, 1].flatMap((half) => [note(i * 2 + half, 0.9, c[0]! - 12 - (c[0]! > 55 ? 12 : 0), 0.7), ...c.map((p) => note(i * 2 + half, 0.9, p, 0.6))])),
  ...[76, 74, 72, 76, 81, 79, 77, 72, 79, 76, 72, 67, 74, 71, 74, 79].map((p, i) => note(i * 0.5, 0.45, p, 0.85)),
];
const tune = (): Note[] => [64, 67, 69, 72, 71, 67, 64, 62, 60, 64, 67, 76, 74, 72].map((p, i) => note(i * 0.4, 0.37, p, 0.7 + 0.1 * (i % 3)));

export const PIECES: Piece[] = [
  { name: 'chords', notes: chords(PLAIN, 1.2), instruments: ['grand-piano', 'felt-piano', 'tine-piano', 'drawbar-organ', 'synth-keys'] },
  { name: 'wide chords', notes: chords(RICH, 1.4), instruments: ['upright-piano', 'reed-piano', 'nylon-guitar', 'saw-pluck'] },
  { name: 'arpeggio', notes: arpeggio(PLAIN), instruments: ['grand-piano', 'harp', 'steel-guitar', 'soft-pluck'] },
  { name: 'two hands', notes: hands(), instruments: ['grand-piano', 'bright-piano', 'tine-piano'] },
  { name: 'strummed', notes: strum(GUITAR), instruments: ['nylon-guitar', 'steel-guitar', 'clean-guitar'] },
  { name: 'pads', notes: chords(RICH, 2.4, 0.9), instruments: ['warm-pad', 'choir', 'string-ensemble', 'air-pad'] },
  { name: 'melody', notes: tune(), instruments: ['grand-piano', 'flute', 'saw-lead', 'clarinet'] },
];

/**
 * Other music and other instruments than the limits in src/analysis/chords.ts were chosen on. Only the timing of notes that
 * swell was also tried on the slow ones.
 */
const waltz = [[39, 58, 63, 66], [44, 59, 63, 68], [46, 58, 62, 65], [39, 54, 58, 63]].flatMap((c, i) => [
  note(i * 1.5, 0.45, c[0]!, 0.85), ...[0.5, 1].flatMap((beat) => c.slice(1).map((p) => note(i * 1.5 + beat, 0.4, p, 0.6)))]);
const octaves = [48, 50, 52, 55, 53, 50, 47, 48].flatMap((p, i) => [0, 12, i % 2 ? 19 : 16].map((up) => note(i * 0.6, 0.5, p + up)));
const run = [60, 63, 67, 70, 72, 70, 67, 63, 58, 62, 65, 68, 70, 68, 65, 62].flatMap((p, i) => [
  note(i * 0.25, 0.24, p + 12), ...(i % 8 ? [] : [note(i * 0.25, 1.9, p - 12), note(i * 0.25, 1.9, p - 5)])]);
export const UNSEEN: Piece[] = [
  { name: 'waltz', notes: waltz, instruments: ['grand-piano', 'steel-guitar', 'vibraphone', 'harpsichord', 'square-pluck'] },
  { name: 'octaves', notes: octaves, instruments: ['upright-piano', 'nylon-guitar', 'glass-piano'] },
  { name: 'run', notes: run, instruments: ['bright-piano', 'marimba', 'zither', 'funk-keys'] },
  { name: 'slow', notes: chords([[51, 58, 63, 67], [48, 55, 60, 63], [53, 60, 65, 68]], 2), instruments: ['choir-ooh', 'synth-strings', 'reed-organ', 'brass-section', 'warm-strings', 'sweep-pad'] },
];
/** What it is known to do badly on. */
export const HARD: Piece[] = [
  { name: 'distorted', notes: strum(GUITAR), instruments: ['drive-guitar'] },
  { name: 'bells', notes: chords(PLAIN.map((c) => c.map((p) => p + 12)), 1.2), instruments: ['tubular-bells', 'steel-pan'] },
  { name: 'octave stacks', notes: chords(PLAIN, 1.2), instruments: ['bright-pad', 'pipe-organ'] },
  { name: 'low cluster', notes: chords([[36, 38, 40, 43], [33, 36, 37, 40]], 1.5), instruments: ['grand-piano'] },
];

export async function play(id: string, notes: Note[], { reverb = 0, noise = 0 } = {}): Promise<Sound> {
  const seconds = Math.max(...notes.map((n) => n.start + n.duration)) + 1;
  const ctx = new OfflineAudioContext(2, Math.ceil(seconds * RATE), RATE);
  await prepareWorklets(ctx);
  const def = instrumentById(id)!;
  const node = def.create(ctx, defaultInstrumentParams(def), { bpm: 120, pads: [], getAudio: () => undefined });
  let last = node.output;
  if (reverb) {
    const effect = effectById('studio-reverb')!;
    const params = Object.fromEntries(effect.params.map((p) => [p.key, p.default]));
    const room = effect.create(ctx, { ...params, mix: reverb }, { bpm: 120 });
    last.connect(room.input);
    last = room.output;
  }
  last.connect(ctx.destination);
  for (const n of notes) node.play(n.pitch, n.velocity, n.start, n.duration);
  const out = await ctx.startRendering();
  let seed = 1;
  return [0, 1].map((c) => out.getChannelData(c).map((v) => v + noise * ((seed = (seed * 16807) % 2147483647) / 1073741823.5 - 1))) as unknown as Sound;
}

/** Pairs each note played with one heard at most 50 ms away on exactly the same pitch. */
export function score(played: Note[], heard: Note[]) {
  const left = [...heard];
  const pairs: [Note, Note][] = [];
  for (const n of played) {
    const near = left.filter((h) => h.pitch === n.pitch && Math.abs(h.start - n.start) <= 0.05).sort((a, b) => Math.abs(a.start - n.start) - Math.abs(b.start - n.start))[0];
    if (near) { left.splice(left.indexOf(near), 1); pairs.push([n, near]); }
  }
  const wrongOctave = left.filter((h) => played.some((n) => n.pitch !== h.pitch && (n.pitch - h.pitch) % 12 === 0 && Math.abs(h.start - n.start) <= 0.05)).length;
  return { played: played.length, found: pairs.length, extra: left.length, wrongOctave, f1: (2 * pairs.length) / (played.length + heard.length || 1), pairs };
}

/** Listens to every piece on each of its instruments, prints how it went and gives the average F1. */
export async function measure(pieces: Piece[], sound: { reverb?: number; noise?: number } = {}) {
  const learned = weights();
  const jobs = pieces.flatMap((piece) => piece.instruments.map((id) => ({ piece, id })));
  const cases = await each(jobs, async ({ piece, id }) => {
    const heard = soundToChords(await play(id, piece.notes, sound), RATE, learned);
    return { name: `${piece.name}, ${id}`, confidence: heard.confidence, notes: heard.notes, ...score(piece.notes, heard.notes) };
  });
  const average = cases.reduce((sum, c) => sum + c.f1, 0) / cases.length;
  console.log([...cases.map((c) => `${c.name.padEnd(32)} F1 ${c.f1.toFixed(2)}  ${c.found} of ${c.played} found, ${c.extra} invented (${c.wrongOctave} in another octave), sure ${c.confidence.toFixed(2)}`), `Average F1 ${average.toFixed(3)}`].join('\n'));
  return { cases, average };
}
