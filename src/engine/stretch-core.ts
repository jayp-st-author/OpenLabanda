import { loadEngine } from './stretch-scope.ts';
import 'signalsmith-stretch';
import { middlePitch } from '../analysis/notes.ts';
import { measurePitch } from '../analysis/pitch.ts';
import { hzToMidi, sampleAt, toMono } from '../analysis/signal.ts';

interface Wasm {
  HEAP8: Int8Array;
  _presetDefault(channels: number, sampleRate: number): void;
  _reset(): void;
  _inputLatency(): number;
  _outputLatency(): number;
  _setBuffers(channels: number, length: number): number;
  _setTransposeSemitones(semitones: number, tonalityLimit: number): void;
  _setFormantSemitones(semitones: number, compensate: boolean): void;
  _setFormantBase(frequency: number): void;
  _seek(frames: number, rate: number): void;
  _process(framesIn: number, framesOut: number): void;
}

const engine = loadEngine() as Promise<Wasm>;
const BLOCK = 1024;
type Sound = Float32Array<ArrayBuffer>[];

/** Change speed without changing pitch, and pitch without changing speed. */
export async function stretch(input: Float32Array[], sampleRate: number, rate: number, semitones: number): Promise<Sound> {
  return pass(await engine, input, sampleRate, Math.round(input[0]!.length / rate), (frame) => frame * rate, semitones);
}

/**
 * One pass through the engine. `from` says which frame of the input belongs at a frame of the output. With `voice`,
 * the pitch of what is sung in Hz, the voice keeps its own colour when it moves.
 */
function pass(m: Wasm, input: Float32Array[], sampleRate: number, total: number, from: (frame: number) => number, semitones: number, voice = 0): Sound {
  const channels = input.length;
  const frames = input[0]!.length;
  m._presetDefault(channels, sampleRate);
  m._reset();
  const ahead = m._inputLatency();
  const behind = m._outputLatency();
  const step = voice ? BLOCK / 8 : BLOCK;
  let size = ahead + behind;
  for (let done = 0; done < total + behind; done += step) size = Math.max(size, Math.ceil(from(done + step) - from(done)) + 1);
  const at = m._setBuffers(channels, size);
  const memory = () => new Float32Array(m.HEAP8.buffer, at, size * channels * 2);
  m._setTransposeSemitones(semitones, 8000 / sampleRate);
  m._setFormantSemitones(0, voice > 0);
  // Measured from A2 to D5: told the pitch itself, the engine takes the harmonics of high voices for their colour.
  m._setFormantBase(voice / 4 / sampleRate);

  const feed = (start: number, count: number) => {
    const heap = memory();
    input.forEach((data, c) => {
      const to = heap.subarray(c * size, c * size + count).fill(0);
      const a = Math.max(0, start);
      const b = Math.min(frames, start + count);
      if (b > a) to.set(data.subarray(a, b), a - start);
    });
  };

  const output = input.map(() => new Float32Array(total));
  feed(-behind, ahead + behind);
  m._seek(ahead + behind, from(1) - from(0));
  for (let done = 0; done < total + behind; done += step) {
    const a = Math.round(from(done));
    const b = Math.round(from(done + step));
    feed(ahead + a, b - a);
    m._process(b - a, step);
    // The first `behind` frames that come out belong before the beginning.
    const heap = memory();
    const first = Math.max(0, behind - done);
    const last = Math.min(step, total + behind - done);
    if (last > first) output.forEach((out, c) => out.set(heap.subarray((channels + c) * size + first, (channels + c) * size + last), done + first - behind));
  }
  return output;
}

/** A sung note to move, in frames of a sound that holds a little more on both sides. */
export interface NoteJob { from: number; to: number; shift: number; drift: number }
/** That whole sound with the pitch of the note, and how long one swing of its original lasts in frames; 0 when it has no pitch. */
export interface MovedNote { output: Sound; period: number }

/** Seconds between the pitches that are flattened: often enough to follow the fastest vibrato. */
const HOP = 0.005;

export async function moveNote(input: Float32Array[], sampleRate: number, { from, to, shift, drift }: NoteJob): Promise<MovedNote> {
  const m = await engine;
  const { data, rate } = toMono(input, sampleRate, 11025);
  const [start, end] = [from / sampleRate, to / sampleRate];
  const pitchAt = (time: number, seconds: number): number => {
    const size = Math.ceil(seconds * rate);
    const first = Math.round(time * rate - size / 2);
    const heard = measurePitch(Float32Array.from({ length: size }, (_, i) => data[first + i] ?? 0), rate, 20000);
    return heard && heard.clarity >= 0.8 ? hzToMidi(heard.hz) : NaN;
  };
  const some = Float32Array.from({ length: 15 }, (_, i) => pitchAt(start + ((end - start) * (i + 0.5)) / 15, 0.065));
  const rough = middlePitch({ hop: 1, pitch: some }, 0, some.length);
  /** The formant correction takes some level away, more or less with every pitch; a note stays as loud as it was. */
  const level = (sound: Float32Array[]) => sound.reduce((sum, c) => c.subarray(from, to).reduce((s, v) => s + v * v, sum), 1e-9);
  const asLoud = (sound: Sound): Sound => {
    const gain = Math.min(3, Math.max(1 / 3, Math.sqrt(level(input) / level(sound))));
    for (const c of sound) for (let i = 0; i < c.length; i++) c[i]! *= gain;
    return sound;
  };
  const move = (sound: Float32Array[], place: (frame: number) => number, voice: number) => (
    asLoud(pass(m, sound, sampleRate, input[0]!.length, place, shift, voice)));
  if (rough === null) return { output: move(input, (f) => f, 200), period: 0 };
  const hz = 440 * 2 ** ((rough - 69) / 12);
  const period = sampleRate / hz;
  if (!drift) return { output: move(input, (f) => f, hz), period };

  // Three and a half swings are the least that gives a steady reading; more would blur the vibrato.
  const pitch = Float32Array.from({ length: Math.max(1, Math.round((end - start) / HOP)) }, (_, i) => {
    const p = pitchAt(start + (i + 0.5) * HOP, Math.min(0.065, 3.5 / hz));
    // Further off is a wrong octave.
    return Math.abs(p - rough) < 5 ? p : NaN;
  });
  const middle = middlePitch({ hop: 1, pitch }, 0, pitch.length) ?? rough;
  const known = [...pitch.keys()].filter((i) => !Number.isNaN(pitch[i]!));
  /** Semitones to add at a frame; gaps are bridged, and outside the note it stays as at its ends. */
  const correction = new Float32Array(input[0]!.length);
  for (let frame = 0, k = 0; known.length && frame < correction.length; frame++) {
    const i = (frame - from) / sampleRate / HOP - 0.5;
    while (k < known.length && known[k]! < i) k++;
    const a = known[Math.max(0, k - 1)]!;
    const b = known[Math.min(k, known.length - 1)]!;
    const part = b > a ? Math.min(1, Math.max(0, (i - a) / (b - a))) : 0;
    correction[frame] = drift * (middle - pitch[a]! * (1 - part) - pitch[b]! * part);
  }
  // Playing the sound faster where it is flat and slower where it is sharp makes the pitch even, more exactly than the
  // engine can. The engine then puts everything back where it was in time.
  const where = new Float64Array(correction.length + 1);
  for (let i = 0; i < correction.length; i++) where[i + 1] = where[i]! + 2 ** (-correction[i]! / 12);
  const even = input.map(() => new Float32Array(Math.ceil(where.at(-1)!)));
  for (let u = 0, i = 0; u < even[0]!.length; u++) {
    while (i < correction.length - 1 && where[i + 1]! <= u) i++;
    const at = i + (u - where[i]!) / (where[i + 1]! - where[i]!);
    input.forEach((x, c) => { even[c]![u] = sampleAt(x, at); });
  }
  const last = where.length - 1;
  const placed = (f: number) => (f <= last ? where[f]! : where[last]! + f - last);
  return { output: move(even, placed, hz), period };
}
