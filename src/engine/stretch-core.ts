import { loadEngine } from './stretch-scope.ts';
import 'signalsmith-stretch';

interface Wasm {
  HEAP8: Int8Array;
  _presetDefault(channels: number, sampleRate: number): void;
  _reset(): void;
  _inputLatency(): number;
  _outputLatency(): number;
  _setBuffers(channels: number, length: number): number;
  _setTransposeSemitones(semitones: number, tonalityLimit: number): void;
  _seek(frames: number, rate: number): void;
  _process(framesIn: number, framesOut: number): void;
}

const engine = loadEngine() as Promise<Wasm>;
const BLOCK = 1024;

/** Change speed without changing pitch, and pitch without changing speed. */
export async function stretch(input: Float32Array[], sampleRate: number, rate: number, semitones: number): Promise<Float32Array<ArrayBuffer>[]> {
  const m = await engine;
  const channels = input.length;
  const frames = input[0]!.length;
  m._presetDefault(channels, sampleRate);
  m._reset();
  const ahead = m._inputLatency();
  const behind = m._outputLatency();
  const size = Math.max(ahead + behind, Math.ceil(BLOCK * rate) + 1);
  const at = m._setBuffers(channels, size);
  const memory = () => new Float32Array(m.HEAP8.buffer, at, size * channels * 2);
  m._setTransposeSemitones(semitones, 8000 / sampleRate);

  const feed = (from: number, count: number) => {
    const heap = memory();
    input.forEach((data, c) => {
      const to = heap.subarray(c * size, c * size + count).fill(0);
      const a = Math.max(0, from);
      const b = Math.min(frames, from + count);
      if (b > a) to.set(data.subarray(a, b), a - from);
    });
  };

  const total = Math.round(frames / rate);
  const output = input.map(() => new Float32Array(total));
  feed(-behind, ahead + behind);
  m._seek(ahead + behind, rate);
  for (let done = 0; done < total + behind; done += BLOCK) {
    const a = Math.round(done * rate);
    const b = Math.round((done + BLOCK) * rate);
    feed(ahead + a, b - a);
    m._process(b - a, BLOCK);
    // The first `behind` frames that come out belong before the beginning.
    const heap = memory();
    const from = Math.max(0, behind - done);
    const to = Math.min(BLOCK, total + behind - done);
    if (to > from) output.forEach((out, c) => out.set(heap.subarray((channels + c) * size + from, (channels + c) * size + to), done + from - behind));
  }
  return output;
}
