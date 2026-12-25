import { afterEach, describe, expect, it, vi } from 'vitest';
import { soundToChords } from '../src/analysis/chords.ts';
import { weights } from '../src/analysis/basic-pitch/weights.ts';
import { chordNames } from '../src/ui/dock/music.ts';
import { HARD, measure, PIECES, play, UNSEEN } from './chord-songs.ts';
import { BEATS, notesOf } from './drum-beats.ts';
import { RATE } from './instruments-render.ts';

it('other music and instruments than it was tuned on', async () => {
  expect((await measure(UNSEEN)).average).toBeGreaterThanOrEqual(0.8);
}, 120_000);

it('knows when it does badly', async () => {
  const { cases } = await measure(HARD);
  // Bells, organs with several pipes to a key and distortion sound notes that nobody played.
  for (const c of cases.filter((c) => c.f1 < 0.6)) expect(c.confidence, c.name).toBeLessThan(0.6);
}, 120_000);

it('drums, hiss, silence and nothing have no notes', async () => {
  const learned = weights();
  let seed = 1;
  const hiss = new Float32Array(3 * RATE).map(() => 0.1 * ((seed = (seed * 16807) % 2147483647) / 1073741823.5 - 1));
  for (const sound of [await play('studio-kit', notesOf(BEATS[0]!)), [hiss], [new Float32Array(RATE)], [new Float32Array(RATE).fill(NaN)], [new Float32Array(3)], []]) {
    expect(soundToChords(sound, RATE, learned)).toEqual({ notes: [], confidence: 0 });
  }
});

it('any sample rate, and it says how far it is', async () => {
  const [left] = await play('grand-piano', PIECES[0]!.notes);
  for (const rate of [16000, 48000]) {
    const sound = new Float32Array(Math.floor((left.length * rate) / RATE)).map((_, i) => left[Math.floor((i * RATE) / rate)]!);
    const told: number[] = [];
    const { notes } = soundToChords([sound], rate, weights(), (f) => told.push(f));
    expect(notes.filter((n) => Math.abs(n.start - 0.15) < 0.05).map((n) => n.pitch), String(rate)).toEqual(expect.arrayContaining([57, 60, 64]));
    expect(told.at(-1)).toBe(1);
    expect(told).toEqual(told.toSorted((a, b) => a - b));
  }
});

it('half a minute in stereo takes less than 10 seconds', async () => {
  const [part] = await play('grand-piano', PIECES[0]!.notes);
  const long = new Float32Array(30 * RATE).map((_, i) => part[i % part.length]!);
  const learned = weights(), start = performance.now();
  soundToChords([long, long], RATE, learned);
  const took = (performance.now() - start) / 1000;
  console.log(`30 s of sound took ${took.toFixed(1)} s`);
  expect(took).toBeLessThan(10);
});

it('names the chords', () => {
  expect(chordNames(PIECES[0]!.notes)).toEqual(['Am', 'F', 'C', 'G']);
  expect(chordNames(PIECES.find((p) => p.name === 'strummed')!.notes)).toEqual(['Em', 'C', 'G', 'D']);
  expect(chordNames([63, 67, 70].map((pitch) => ({ start: 0, duration: 1, pitch, velocity: 1 })))).toEqual(['E♭']);
  expect(chordNames(PIECES.find((p) => p.name === 'melody')!.notes)).toEqual([]);
});

describe('from the menu', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('shows how far it is while it listens, and then goes on', async () => {
    const { findChords } = await import('../src/analysis/index.ts');
    vi.stubGlobal('Worker', class {
      onmessage?: (e: { data: unknown }) => void;
      terminate() {}
      postMessage(job: { weights: Float32Array }) {
        expect(job.weights).toHaveLength(16828);
        for (const data of [0.5, 1, { notes: [], confidence: 0 }]) this.onmessage!({ data });
      }
    });
    const told: number[] = [];
    expect(await findChords([new Float32Array(9)], RATE, undefined, (f) => told.push(f))).toEqual({ notes: [], confidence: 0 });
    expect(told).toEqual([0.5, 1]);
  });
});
