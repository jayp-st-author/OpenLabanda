import { fft } from '../engine/fft.ts';
import { hann, hzToMidi, powerOfTwo, table, toMono, tuning } from './signal.ts';

// Named as in the Key menu, starting at C.
const MAJOR = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const MINOR = ['Cm', 'C#m', 'Dm', 'D#m', 'Em', 'Fm', 'F#m', 'Gm', 'G#m', 'Am', 'Bbm', 'Bm'];

// How strongly each step above the tonic belongs to a key: Krumhansl's method with Temperley's profiles
// (2007), which tell neighbouring keys apart better than the original listening-test numbers. His minor is
// classical and expects the raised seventh; pop uses the lowered one just as often, so here they weigh the same.
const MAJOR_PROFILE = [0.748, 0.06, 0.488, 0.082, 0.67, 0.46, 0.096, 0.715, 0.104, 0.366, 0.057, 0.4];
const MINOR_PROFILE = [0.712, 0.084, 0.474, 0.618, 0.049, 0.46, 0.105, 0.747, 0.404, 0.067, 0.25, 0.25];

const LOW = 60;
const HIGH = 2000;

/** The key of a song, with the next most likely ones in `others`. No sound gives an empty key and confidence 0. */
export function detectKey(channels: Float32Array[], sampleRate: number): { key: string; confidence: number; others: string[] } {
  const chroma = chromaOf(channels, sampleRate);
  const mean = chroma.reduce((a, b) => a + b, 0) / 12;
  if (!(mean > 0)) return { key: '', confidence: 0, others: [] };

  const ranked = [[MAJOR, MAJOR_PROFILE] as const, [MINOR, MINOR_PROFILE] as const]
    .flatMap(([names, profile]) => names.map((key, tonic) => ({ key, fit: correlation(profile, chroma, tonic) })))
    .sort((a, b) => b.fit - a.fit);
  const [best, next] = [ranked[0]!, ranked[1]!];
  // Drums and noise fill all twelve notes evenly; whatever fits that best means nothing.
  const contrast = Math.sqrt(chroma.reduce((s, v) => s + (v - mean) ** 2, 0) / 12) / mean;
  const confidence = Math.max(0, best.fit) * Math.min(1, contrast / 0.5) * Math.min(1, 0.4 + (best.fit - next.fit) * 4);
  return { key: best.key, confidence, others: ranked.slice(1, 4).map((r) => r.key) };
}

function correlation(profile: readonly number[], chroma: readonly number[], tonic: number): number {
  const mp = profile.reduce((a, b) => a + b, 0) / 12, mc = chroma.reduce((a, b) => a + b, 0) / 12;
  let [pc, pp, cc] = [0, 0, 0];
  for (let i = 0; i < 12; i++) {
    const p = profile[i]! - mp, c = chroma[(i + tonic) % 12]! - mc;
    pc += p * c;
    pp += p * p;
    cc += c * c;
  }
  return cc > 0 ? pc / Math.sqrt(pp * cc) : 0;
}

/** How much of each note, C to B, is in the sound. */
function chromaOf(channels: Float32Array[], sampleRate: number): number[] {
  const { data, rate } = toMono(channels, sampleRate, 8000);
  const size = powerOfTwo(rate * 0.4), half = size / 2;
  const window = hann(size), { cos, sin } = table(size);
  const re = new Float64Array(size), im = new Float64Array(size), level = new Float64Array(half);
  const from = Math.ceil((LOW * size) / rate), to = Math.min(half - 2, Math.floor((HIGH * size) / rate));
  const pitches: number[] = [], weights: number[] = [];
  for (let at = 0; at === 0 || at + half < data.length; at += half) {
    for (let i = 0; i < size; i++) re[i] = (data[at + i] ?? 0) * window[i]!;
    im.fill(0);
    fft(re, im, cos, sin);
    let loudest = 0;
    for (let k = from - 1; k <= to + 1; k++) loudest = Math.max(loudest, level[k] = Math.hypot(re[k]!, im[k]!));
    if (loudest < size * 1e-6) continue;
    for (let k = from; k <= to; k++) {
      const [a, b, c] = [level[k - 1]!, level[k]!, level[k + 1]!];
      if (b < loudest * 0.01 || b < a || b <= c) continue;
      const [la, lb, lc] = [Math.log(a + 1e-12), Math.log(b), Math.log(c + 1e-12)];
      const hz = ((k + (la - lc) / (2 * (la - 2 * lb + lc))) * rate) / size;
      pitches.push(hzToMidi(hz));
      // Every moment counts the same however loud it is; high peaks count less, being mostly overtones of low ones.
      weights.push(b / loudest / (1 + hz / 300));
    }
  }
  const off = tuning(pitches, weights);
  const chroma = new Array<number>(12).fill(0);
  pitches.forEach((p, i) => { chroma[((Math.round(p - off) % 12) + 12) % 12]! += weights[i]!; });
  return chroma;
}
