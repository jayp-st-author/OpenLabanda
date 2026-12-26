/**
 * The long sums of measuring the rest (see rest.ts), one part of the song at a time. They run in workers, or on the
 * page where there are none, so nothing in here needs Web Audio.
 */
import { matches } from '../engine/compare.ts';
import { fft, twiddles } from '../engine/fft.ts';
import { free as letGo } from '../engine/memory.ts';
import { BANDS, binBands, learnPart, masterSpectrum, plan } from '../engine/mastering.ts';
import { addVoices, joinPieces, type Piece } from '../engine/plain.ts';
import { laneValues } from '../engine/regions.ts';
import { side } from '../engine/rest.ts';
import { encodeWav } from '../export/wav.ts';
import { straightPoints } from '../model/ops.ts';
import { lane, type Mastering, type RestTrack } from '../model/types.ts';

/** Frames for which a share holds; also the length of the spectra, so each block needs only one. */
export const BLOCK = 2048;
/** Frames at both ends of a block that fade, or its edges would sound like treble. */
const TAPER = 128;
/** Every how many blocks a track is held against the finished mix. */
export const CHECK = 3;
/** Blocks in a part, about six seconds: worth sending, and little memory. A multiple of CHECK. */
export const PART = 126;
/** Values for each block: every band, left and right. */
export const STRIDE = BANDS * 2;

/** One side for mono, or left and right. Shorter than its part where the sound ends. */
export type Sound = Float32Array<ArrayBuffer>[];

/** All sounds and tables in what a worker is given, or answers. */
export const soundsIn = (x: unknown): Exclude<ArrayBufferView<ArrayBuffer>, DataView>[] => (
  ArrayBuffer.isView(x) ? [x as Float32Array<ArrayBuffer>] : x && typeof x === 'object' ? Object.values(x).flatMap(soundsIn) : []
);

/** Give the memory of used sounds back at once. Left to the browser, that of all workers adds up to more than everything else. */
export function free(used: ArrayBufferView[]): void {
  for (const x of used) letGo(x.buffer);
}

/** Both sides from a frame on, faded by the window. False when there is only silence. */
function windowed(l: Float32Array, r: Float32Array, from: number, window: Float64Array, re: Float64Array, im: Float64Array): boolean {
  // Looking for sound where there is none takes many times as long as any sum.
  const [first, last] = [Math.max(0, -from), Math.min(BLOCK, l.length - from)];
  let any = false;
  re.fill(0);
  im.fill(0);
  for (let i = first; i < last; i++) {
    const a = l[from + i]!;
    const b = r[from + i]!;
    if (a !== 0 || b !== 0) any = true;
    re[i] = a * window[i]!;
    im[i] = b * window[i]!;
  }
  return any;
}

/** Spectra of one block of stereo sound: left as the real part, right as the imaginary one. */
function analyser(sampleRate: number) {
  const { cos, sin } = twiddles(BLOCK);
  const bins = binBands(sampleRate);
  const window = Float64Array.from({ length: BLOCK }, (_, i) => Math.sin((Math.PI / 2) * Math.min(1, (Math.min(i, BLOCK - 1 - i) + 0.5) / TAPER)) ** 2);
  const spectrum = () => ({ re: new Float64Array(BLOCK), im: new Float64Array(BLOCK) });
  type Spectrum = ReturnType<typeof spectrum>;
  return {
    spectrum,
    /** False when there is only silence. */
    read([l, r = l]: Sound, block: number, { re, im }: Spectrum): boolean {
      const any = windowed(l!, r!, block * BLOCK, window, re, im);
      if (any) fft(re, im, cos, sin);
      return any;
    },
    /** What two spectra have in common in each band: `out[band * 2]` for the left side, one more for the right. */
    common(a: Spectrum, b: Spectrum, out: Float64Array): void {
      out.fill(0);
      for (let k = 1; k < BLOCK / 2; k++) {
        const m = BLOCK - k;
        // Twice the spectra of both sides, taken apart.
        const alr = a.re[k]! + a.re[m]!, ali = a.im[k]! - a.im[m]!, arr = a.im[k]! + a.im[m]!, ari = a.re[m]! - a.re[k]!;
        const blr = b.re[k]! + b.re[m]!, bli = b.im[k]! - b.im[m]!, brr = b.im[k]! + b.im[m]!, bri = b.re[m]! - b.re[k]!;
        const left = alr * blr + ali * bli, right = arr * brr + ari * bri;
        const band = Math.floor(bins[k]!);
        const x = bins[k]! - band;
        out[band * 2]! += left * (1 - x);
        out[band * 2 + 1]! += right * (1 - x);
        if (x) {
          out[band * 2 + 2]! += left * x;
          out[band * 2 + 3]! += right * x;
        }
      }
    },
  };
}

/** Frames from one spectrum to the next while mastering. */
const HOP = 512;

/**
 * What the processor in src/engine/mastering.ts makes of a stretch of sound, without its limiter. That one can only go
 * through a song from start to end.
 */
function master(sampleRate: number, mastering: Mastering) {
  const { cos, sin } = twiddles(BLOCK);
  const bins = binBands(sampleRate);
  const by = plan(mastering, sampleRate);
  const window = Float64Array.from({ length: BLOCK }, (_, i) => Math.sin((Math.PI * i) / BLOCK));
  const [re, im] = [new Float64Array(BLOCK), new Float64Array(BLOCK)];
  const [power, gains] = [new Float64Array(BANDS), new Float64Array(BANDS)];
  // Used again for every part: memory that is thrown away stays taken for a while.
  const longs = () => new Float64Array(PART * BLOCK);
  const [out, sum, made] = [[longs(), longs()] as const, longs(), [0, 1].map(() => new Float32Array(PART * BLOCK))];
  /** `frames` frames from `from` on, good until the next call. What lies around them in `sound` counts as well. */
  return ([l, r = l]: Sound, from: number, frames: number): Sound => {
    for (const data of [...out, sum]) data.fill(0);
    const scale = (2 * HOP) / BLOCK;
    for (let start = HOP - BLOCK; start < frames; start += HOP) {
      const [first, last] = [Math.max(0, -start), Math.min(BLOCK, frames - start)];
      for (let i = first; i < last; i++) sum[start + i]! += window[i]! * window[i]! * scale;
      if (!windowed(l!, r!, from + start, window, re, im)) continue;
      fft(re, im, cos, sin);
      masterSpectrum(re, im, bins, by, power, gains);
      fft(im, re, cos, sin);
      for (let i = first; i < last; i++) {
        const w = window[i]! * (scale / BLOCK);
        out[0][start + i]! += re[i]! * w;
        out[1][start + i]! += im[i]! * w;
      }
    }
    return made.map((data, c) => {
      for (let i = 0; i < frames; i++) data[i] = out[c]![i]! / (sum[i]! || 1);
      return data.subarray(0, frames);
    });
  };
}

/** Where the volume and pan of a track are, and how automation moves them. */
export type Fader = Pick<RestTrack, 'volume' | 'pan' | 'volumes' | 'pans'>;

/** Put a recording through its fader, from a frame of the song on. Writes over it. */
export function faded(sound: Sound, from: number, { volume, pan, volumes, pans }: Fader, sampleRate: number): Sound {
  const values = (points: Fader['volumes']) => (points.length ? laneValues(points, from, sound[0]!.length, sampleRate) : null);
  const [level, place] = [values(straightPoints(lane.volume, volumes)), values(pans)];
  const sides = [sound[0]!, sound[1] ?? new Float32Array(sound[0]!.length)] as const;
  for (const c of [1, 0] as const) {
    const data = sound[c] ?? sound[0]!;
    // Mono needs a second side. That one is made first, while the sound is still as it was.
    const out = sides[c];
    const still = volume * side(pan, c);
    if (!level && !place) for (let i = 0; i < data.length; i++) out[i] = data[i]! * still;
    else for (let i = 0; i < data.length; i++) if (data[i]) out[i] = data[i]! * (level ? level[i]! : volume) * side(place ? place[i]! : pan, c);
  }
  return [...sides];
}

/** What a worker does. Every part of the song stays with one of them, which begins with `mix`. */
export function createParts(sampleRate: number, masterVolume: number, learned: Mastering | null) {
  const { spectrum, read, common } = analyser(sampleRate);
  const mastered = learned && master(sampleRate, learned);
  const [a, b] = [spectrum(), spectrum()];
  /** Of the finished mix, for each block that is checked; null in silence. Half the precision is plenty and half the memory. */
  const finished = new Map<number, ({ re: Float32Array; im: Float32Array } | null)[]>();
  const left = new Map<number, Sound>();
  return {
    add: addVoices,
    offsets: matches,
    learn: learnPart,
    mix(part: number, sound: Sound): void {
      finished.set(part, Array.from({ length: PART / CHECK }, (_, n) => (
        read(sound, n * CHECK, a) ? { re: Float32Array.from(a.re), im: Float32Array.from(a.im) } : null
      )));
    },
    /**
     * Take our mix, mastered, away from the finished one. `dry` is ours before that, from `lead` frames ahead of the
     * part until as far behind it. `gains` is how much louder mastering makes each band of each checked block, so
     * tracks can be held against the finished mix.
     */
    subtract(part: number, frames: number, [tl, tr = tl]: Sound, dry: Sound, lead: number) {
      const there = Math.max(0, Math.min(PART * BLOCK, dry[0]!.length - lead));
      const before = dry.map((data) => data.subarray(lead, lead + PART * BLOCK));
      const ours = mastered ? mastered(dry, lead, there) : before;
      const [ml, mr = ml] = ours;
      let peak = 1e-9;
      let [mineSquared, theirsSquared, product] = [0, 0, 0];
      left.set(part, [[tl!, ml!] as const, [tr!, mr!] as const].map(([theirs, mine]) => {
        const out = new Float32Array(frames);
        for (let i = 0; i < frames; i++) {
          const t = theirs[i]! / masterVolume;
          const m = i < there ? mine[i]! : 0;
          const v = t - m;
          out[i] = v;
          mineSquared += m * m;
          theirsSquared += t * t;
          product += t * m;
          if (Math.abs(v) > peak) peak = Math.abs(v);
        }
        return out;
      }));
      const gains = new Float32Array((PART / CHECK) * STRIDE);
      const [dryPower, ourPower] = [new Float64Array(STRIDE), new Float64Array(STRIDE)];
      for (let n = 0; n < PART / CHECK; n++) {
        if (!read(before, n * CHECK, a) || !read(ours, n * CHECK, b)) continue;
        common(a, a, dryPower);
        common(b, b, ourPower);
        for (let i = 0; i < STRIDE; i++) gains[n * STRIDE + i] = Math.sqrt(ourPower[i]! / Math.max(1e-12, dryPower[i]!));
      }
      return { peak, mineSquared, theirsSquared, product, gains };
    },
    /** What `subtract` left, as a WAV file in which `peak` is full level. */
    file(part: number, peak: number): Blob {
      const sound = left.get(part)!;
      for (const data of sound) for (let i = 0; i < data.length; i++) data[i]! /= peak;
      left.delete(part);
      // Workers have no AudioBuffer. These are all that is read of one.
      const buffer = { length: sound[0]!.length, numberOfChannels: 2, sampleRate, getChannelData: (c: number) => sound[c]! };
      const file = encodeWav(buffer as unknown as AudioBuffer, 16);
      free(sound);
      return file;
    },
    /**
     * How loud a track is by itself in each block, and in the checked ones how much of that is in the finished mix.
     * With a `fader`, the sound hasn't been through it yet. Whole numbers play as `values` say.
     */
    track(part: number, pieces: Piece[], frames: number, fader?: Fader, values?: Float32Array) {
      const alone = joinPieces(pieces, frames, values);
      const sound = fader ? faded(alone, part * PART * BLOCK, fader, sampleRate) : alone;
      const level = new Float32Array(PART * STRIDE);
      const [power, both] = [new Float64Array((PART / CHECK) * STRIDE), new Float64Array((PART / CHECK) * STRIDE)];
      const sums = new Float64Array(STRIDE);
      for (let block = 0; block < PART; block++) {
        if (!read(sound, block, a)) continue;
        common(a, a, sums);
        level.set(sums, block * STRIDE);
        const theirs = block % CHECK ? null : finished.get(part)![block / CHECK];
        if (!theirs) continue;
        power.set(sums, (block / CHECK) * STRIDE);
        b.re.set(theirs.re);
        b.im.set(theirs.im);
        common(a, b, sums);
        both.set(sums, (block / CHECK) * STRIDE);
      }
      free([...alone, ...sound]);
      return { level, power, both };
    },
  };
}
export type Parts = ReturnType<typeof createParts>;
