import { afterEach, describe, expect, test, vi } from 'vitest';
import { detectPitch, findKey, findNotes, findTempo, nearestNote } from '../src/analysis/index.ts';
import { detectKey } from '../src/analysis/key.ts';
import { soundToNotes } from '../src/analysis/notes.ts';
import { detectTempo } from '../src/analysis/tempo.ts';
import { KEYS } from '../src/ui/music.ts';

const SR = 22050;
const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
const cents = (a: number, b: number) => Math.abs(1200 * Math.log2(a / b));

/** Noise that is the same in every run. */
function random(seed = 1) {
  return () => (seed = (seed * 16807) % 2147483647) / 1073741823.5 - 1;
}
const noise = (length: number, level: number, seed = 1) => {
  const next = random(seed);
  return new Float32Array(length).map(() => level * next());
};

/** Sound nobody should be able to break anything with. */
const nothing: [string, Float32Array[]][] = [
  ['no channels', []], ['no samples', [new Float32Array(0)]], ['three samples', [new Float32Array(3).fill(0.5)]],
  ['silence', [new Float32Array(3 * SR)]], ['a constant', [new Float32Array(3 * SR).fill(0.5)]], ['NaN', [new Float32Array(3 * SR).fill(NaN)]],
];

describe('pitch', () => {
  /** Levels of the harmonics, the fundamental first. */
  const sounds = { sine: [1], rich: [1, 0.7, 0.5, 0.4, 0.3, 0.2], 'weak fundamental': [0.05, 1, 0.6, 0.4], 'no fundamental': [0, 1, 0.7, 0.5] };
  const tone = (f: number, rate: number, harmonics: number[], length: number) => new Float32Array(length).map((_, i) => (
    0.3 * harmonics.reduce((s, a, k) => s + (f * (k + 1) < rate / 2 ? a * Math.sin((2 * Math.PI * f * (k + 1) * i) / rate + k) : 0), 0)));

  test.each(Object.entries(sounds))('%s: within 1 cent from a bass\'s low B to 1.5 kHz', (_, harmonics) => {
    for (const rate of [16000, 44100, 48000, 192000]) {
      for (const f of [30.87, 41.2, 82.41, 110, 196, 329.63, 777, 1500]) {
        const heard = detectPitch(tone(f, rate, harmonics, Math.ceil(rate * 0.093)), rate);
        expect(cents(heard?.hz ?? 1, f), `${f} Hz at ${rate}`).toBeLessThan(1);
        expect(heard!.clarity).toBeGreaterThan(0.95);
      }
    }
  });

  test('noise around a tone moves it little; noise alone has no pitch', () => {
    const hiss = noise(4096, 0.05);
    expect(cents(detectPitch(tone(82.41, 44100, sounds.rich, 4096).map((v, i) => v + hiss[i]!), 44100)!.hz, 82.41)).toBeLessThan(5);
    expect(detectPitch(noise(4096, 0.5), 44100)).toBeNull();
  });

  test.each(nothing)('%s has no pitch', (_, channels) => expect(detectPitch(channels[0]?.subarray(0, 4096) ?? new Float32Array(0), SR)).toBeNull());

  test('nearest note', () => {
    expect(nearestNote(440)).toEqual({ midi: 69, name: 'A4', cents: 0 });
    expect(nearestNote(hz(40.2))).toMatchObject({ midi: 40, name: 'E2', cents: expect.closeTo(20) });
    expect(nearestNote(hz(60.8))).toMatchObject({ name: 'C#4', cents: expect.closeTo(-20) });
    expect(nearestNote(432, 432).cents).toBe(0);
  });
});

describe('key', () => {
  type Chord = [step: number, third: number];
  const MAJOR: Chord[][] = [[[0, 4], [7, 4], [9, 3], [5, 4]], [[0, 4], [5, 4], [7, 4], [0, 4]], [[2, 3], [7, 4], [0, 4], [0, 4]]];
  const MINOR: Chord[][] = [[[0, 3], [5, 3], [7, 4], [0, 3]], [[0, 3], [10, 4], [8, 4], [7, 4]], [[0, 3], [5, 3], [7, 3], [0, 3]]];
  const song = (key: string, variant: number, detune = 0, drums = 0) => {
    const at = KEYS.indexOf(key), chords = (at < 12 ? MAJOR : MINOR)[variant]!, length = SR / 2;
    const out = noise(length * chords.length * 2, drums).map((v, i) => v * Math.exp((-30 * (i % (SR / 2))) / SR));
    for (let c = 0; c < chords.length * 2; c++) {
      const [step, third] = chords[c % chords.length]!, root = 48 + ((at + step) % 12);
      for (const p of [root - 12, root, root + third, root + 7]) {
        for (let h = 1; h <= 4; h++) {
          const turn = (2 * Math.PI * hz(p + detune) * h) / SR;
          for (let i = 0; i < length; i++) out[c * length + i]! += (0.06 / h) * Math.exp((-1.5 * i) / SR) * Math.sin(turn * i);
        }
      }
    }
    return out;
  };

  test('all 24 keys, by the names in the Key menu', () => {
    for (const [i, key] of KEYS.entries()) expect(detectKey([song(key, i % 3)], SR).key).toBe(key);
  });

  test('a song tuned away from A 440, and one with drums', () => {
    for (const key of ['Eb', 'F#m', 'G']) {
      expect(detectKey([song(key, 0, 0.35)], SR).key).toBe(key);
      expect(detectKey([song(key, 0, 0, 0.4)], SR).key).toBe(key);
    }
  });

  test('knows how sure it is, and names the runners-up', () => {
    const sure = detectKey([song('C', 1)], SR);
    expect(sure.confidence).toBeGreaterThan(0.5);
    expect(sure.others).toHaveLength(3);
    expect(sure.others).not.toContain('C');
    expect(detectKey([noise(5 * SR, 0.5)], SR).confidence).toBeLessThan(0.15);
  });

  test.each(nothing)('%s has no key', (_, channels) => expect(detectKey(channels, SR)).toEqual({ key: '', confidence: 0, others: [] }));
});

/** Kick on 1 and 3, snare on 2 and 4, hi-hat on every half beat. */
function drums(bpm: number, seconds: number, from = 0, rate = SR): Float32Array {
  const out = new Float32Array(Math.round((from + seconds) * rate)), next = random(5);
  const hit = (beat: number, sound: (t: number) => number) => {
    const at = Math.round((from + (beat * 60) / bpm) * rate);
    for (let i = 0; i < rate * 0.2 && at + i < out.length; i++) out[at + i]! += sound(i / rate);
  };
  for (let beat = 0; (beat * 60) / bpm < seconds; beat += 0.5) {
    if (beat % 2 === 0) hit(beat, (t) => 0.6 * Math.exp(-18 * t) * Math.sin(2 * Math.PI * 55 * t));
    if (beat % 2 === 1) hit(beat, (t) => Math.exp(-22 * t) * (0.3 * next() + 0.2 * Math.sin(2 * Math.PI * 190 * t)));
    hit(beat, (t) => 0.08 * Math.exp(-70 * t) * next());
  }
  return out;
}

describe('tempo', () => {
  test.each([171, 120, 93.5, 60])('drums at %d bpm', (bpm) => {
    const found = detectTempo([drums(bpm, 16, 1.234)], SR);
    expect(Math.abs(found.bpm - bpm)).toBeLessThanOrEqual(0.05);
    expect(found.others.map((v) => Math.round(v * 10) / 10)).toEqual([bpm / 2, bpm * 2].map((v) => Math.round(v * 10) / 10));
    expect(Math.abs(found.firstBeat - 1.234)).toBeLessThan(0.01);
    expect(found.confidence).toBeGreaterThan(0.6);
  });

  test('chords without drums', () => {
    const beat = 60 / 97;
    const strum = new Float32Array(16 * SR).map((_, i) => {
      const t = i / SR, n = Math.floor(t / beat), into = t - n * beat;
      return 0.2 * Math.min(1, into / 0.03) * Math.exp(-3 * into) * [0, 4, 7].reduce((s, p) => s + Math.sin(2 * Math.PI * hz(55 + p + [0, 5, 7, 5][(n >> 2) % 4]!) * t), 0);
    });
    expect(Math.abs(detectTempo([strum], SR).bpm - 97)).toBeLessThanOrEqual(0.1);
  });

  test('noise keeps no tempo', () => expect(detectTempo([noise(10 * SR, 0.5)], SR).confidence).toBeLessThan(0.25));

  test.each(nothing)('%s has no tempo', (_, channels) => expect(detectTempo(channels, SR)).toEqual({ bpm: 0, confidence: 0, firstBeat: 0, others: [] }));
});

interface Sung { at: number; for: number; pitch: number; to?: number; vibrato?: number; level?: number; plucked?: boolean }

function sing(notes: Sung[], seconds: number, rate = SR): Float32Array {
  const out = new Float32Array(Math.round(seconds * rate));
  for (const n of notes) {
    let phase = 0;
    for (let i = 0; i < n.for * rate; i++) {
      const t = i / rate;
      // A slide takes 0.2 s in the middle of its note.
      const slid = ((n.to ?? n.pitch) - n.pitch) * Math.min(1, Math.max(0, (t - n.for / 2) / 0.2 + 0.5));
      phase += (2 * Math.PI * hz(n.pitch + slid + (n.vibrato ?? 0) * Math.sin(2 * Math.PI * 5.5 * t))) / rate;
      const shape = n.plucked ? Math.min(1, t / 0.002) * Math.exp(-4 * t) : Math.min(1, t / 0.02, (n.for - t) / 0.03);
      out[Math.round(n.at * rate) + i]! += 0.25 * (n.level ?? 1) * shape * (Math.sin(phase) + 0.5 * Math.sin(2 * phase) + 0.3 * Math.sin(3 * phase));
    }
  }
  return out;
}

describe('notes', () => {
  const tune = [60, 62, 64, 65, 67, 65, 64, 60];
  const melody = tune.map((pitch, i) => ({ at: 0.2 + i * 0.4, for: 0.35, pitch }));
  const pitches = (x: Float32Array, options = {}) => soundToNotes([x], SR, { bpm: 120, ...options }).map((n) => n.pitch);

  test('a melody, in beats', () => {
    const notes = soundToNotes([sing(melody, 4)], SR, { bpm: 90 });
    expect(notes.map((n) => n.pitch)).toEqual(tune);
    for (const [i, n] of notes.entries()) {
      expect(Math.abs((n.start * 60) / 90 - melody[i]!.at)).toBeLessThan(0.025);
      expect(Math.abs((n.length * 60) / 90 - 0.35)).toBeLessThan(0.04);
    }
  });

  test('without gaps, quiet, noisy, or sung flat', () => {
    expect(pitches(sing(melody.map((n) => ({ ...n, for: 0.4 })), 4))).toEqual(tune);
    expect(pitches(sing(melody, 4).map((v) => v * 0.005))).toEqual(tune);
    const hiss = noise(4 * SR, 0.04);
    expect(pitches(sing(melody, 4).map((v, i) => v + hiss[i]!))).toEqual(tune);
    expect(pitches(sing(melody.map((n) => ({ ...n, pitch: n.pitch - 0.4 })), 4))).toEqual(tune);
  });

  test('vibrato is one note, a slide is two', () => {
    expect(pitches(sing([{ at: 0.1, for: 1.3, pitch: 69, vibrato: 1 }, { at: 1.4, for: 1.3, pitch: 67, vibrato: 0.6 }], 3))).toEqual([69, 67]);
    expect(pitches(sing([{ at: 0.1, for: 1.4, pitch: 60, to: 67 }], 2))).toEqual([60, 67]);
  });

  test('the same note again is a new note, sung or plucked', () => {
    const again = [0, 1, 2, 3].map((i) => ({ at: 0.1 + i * 0.4, for: 0.37, pitch: 64 }));
    expect(pitches(sing(again, 2))).toEqual([64, 64, 64, 64]);
    expect(pitches(sing(again.map((n) => ({ ...n, for: 0.4, plucked: true })), 2))).toEqual([64, 64, 64, 64]);
  });

  test('breaths and noise are not notes', () => {
    const x = sing([{ at: 0.1, for: 0.5, pitch: 60 }, { at: 1.1, for: 0.5, pitch: 62 }], 2);
    x.set(noise(0.4 * SR, 0.1), 0.65 * SR);
    expect(pitches(x)).toEqual([60, 62]);
    expect(pitches(noise(2 * SR, 0.3))).toEqual([]);
  });

  test('loudness, key and shortest note', () => {
    const [loud, soft] = soundToNotes([sing([{ at: 0.1, for: 0.4, pitch: 60 }, { at: 0.6, for: 0.4, pitch: 64, level: 0.2 }], 1.2)], SR, { bpm: 120 });
    expect(loud!.velocity).toBeGreaterThan(soft!.velocity + 0.3);
    const between = sing([60, 63.45, 67, 72].map((pitch, i) => ({ at: 0.1 + i * 0.5, for: 0.45, pitch })), 2.2);
    expect(pitches(between)).toEqual([60, 63, 67, 72]);
    expect(pitches(between, { key: 'C' })).toEqual([60, 64, 67, 72]);
    expect(pitches(sing([{ at: 0.1, for: 0.1, pitch: 60 }, { at: 0.3, for: 0.6, pitch: 64 }], 1), { minNote: 0.5 })).toEqual([64]);
  });

  test.each(nothing)('%s has no notes', (_, channels) => expect(soundToNotes(channels, SR, { bpm: 120 })).toEqual([]));

  test('asks for a tempo', () => expect(() => soundToNotes([], SR, { bpm: 0 })).toThrow('Set the tempo'));
});

test.each([8000, 192000])('everything works at %d samples a second', (rate) => {
  expect(detectTempo([drums(120, 10, 0, rate)], rate).bpm).toBeCloseTo(120, 0);
  const x = sing([60, 64, 67, 72].map((pitch, i) => ({ at: i * 0.5, for: 0.45, pitch })), 2, rate);
  // One broken sample must not spoil the rest.
  x[1000] = NaN;
  expect(soundToNotes([x, x], rate, { bpm: 60 }).map((n) => n.pitch)).toEqual([60, 64, 67, 72]);
  expect(detectKey([x], rate).key).toBe('C');
});

test('four minutes in stereo take less than 5 seconds each', () => {
  const part = drums(120, 8, 0, 44100), song = new Float32Array(240 * 44100).map((_, i) => part[i % part.length]!);
  const time = (work: () => unknown) => {
    const start = performance.now();
    work();
    return performance.now() - start;
  };
  expect(time(() => detectKey([song, song], 44100))).toBeLessThan(5000);
  expect(time(() => detectTempo([song, song], 44100))).toBeLessThan(5000);
});

describe('in the background', () => {
  afterEach(() => vi.unstubAllGlobals());
  const x = sing([{ at: 0, for: 1, pitch: 60 }], 1);

  test('gives the same answers without a worker', async () => {
    expect(await findKey([x], SR)).toEqual(detectKey([x], SR));
    expect(await findTempo([x], SR)).toEqual(detectTempo([x], SR));
    expect(await findNotes([x], SR, { bpm: 120 })).toEqual(soundToNotes([x], SR, { bpm: 120 }));
    await expect(findKey([x], SR, AbortSignal.abort(new Error('Stopped.')))).rejects.toThrow('Stopped.');
  });

  test('cancelling stops the worker', async () => {
    const terminate = vi.fn();
    vi.stubGlobal('Worker', class { postMessage() {} terminate = terminate; });
    const stop = new AbortController();
    const work = findTempo([x], SR, stop.signal);
    stop.abort(new Error('Stopped.'));
    await expect(work).rejects.toThrow('Stopped.');
    expect(terminate).toHaveBeenCalledOnce();
  });
});
