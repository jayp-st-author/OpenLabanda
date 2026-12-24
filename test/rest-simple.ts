/** The rest measured the simple way: whole renders one after the other, on one thread. The real one in src/import/rest.ts has to come to the same. */
import type { Id, Mastering, MixRest, Project } from '../src/model/types.ts';
import { digest } from '../src/model/ops.ts';
import { fft, twiddles } from '../src/engine/fft.ts';
import type { GraphDeps } from '../src/engine/graph.ts';
import { BANDS, binBands, createMastering, type Shares } from '../src/engine/mastering.ts';
import { renderProject } from '../src/engine/offline.ts';
import { pacer } from '../src/engine/pacer.ts';
import type { AudioSource } from '../src/engine/regions.ts';
import { addShares, describeTrack, MIXER } from '../src/engine/rest.ts';
import { prepareWorklets } from '../src/engine/worklet.ts';
import { encodeWav } from '../src/export/wav.ts';

/** Frames for which a share holds; also the length of the spectra, so each block needs only one. */
const BLOCK = 2048;
/** Frames at both ends of a block that fade, or its edges would sound like treble. */
const TAPER = 128;
/** Every how many blocks a track is held against the finished mix. */
const CHECK = 3;
/** What even a track that sounds the same adds to the rest, because mastering and compression aren't exact. */
const ALWAYS = 0.02;

type Sides = [Float32Array, Float32Array] & { of: AudioBuffer };
/** Holds on to the buffer as well, because the audio library of the tests frees the memory of both together. */
const sides = (of: AudioBuffer): Sides => (
  Object.assign([of.getChannelData(0), of.getChannelData(of.numberOfChannels > 1 ? 1 : 0)] as [Float32Array, Float32Array], { of })
);

/** The mix behind its mastering but before the limiter, where the rest joins it. */
async function mastered(dry: AudioBuffer, mastering: Mastering): Promise<AudioBuffer> {
  const { sampleRate, length } = dry;
  const ctx = new OfflineAudioContext(2, length + 2 * BLOCK, sampleRate);
  await prepareWorklets(ctx);
  const node = createMastering(ctx, { ...mastering, learned: { ...mastering.learned!, ceiling: 1e4 } });
  const source = new AudioBufferSourceNode(ctx, { buffer: dry });
  source.connect(node.input);
  node.output.connect(ctx.destination);
  source.start();
  const out = await ctx.startRendering();
  const late = Math.round(node.latency * sampleRate);
  const cut = new AudioBuffer({ length, numberOfChannels: 2, sampleRate });
  for (const c of [0, 1]) cut.copyToChannel(out.getChannelData(c).subarray(late, late + length), c);
  return cut;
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
    read(sound: Sides, from: number, { re, im }: Spectrum): boolean {
      const [l, r] = sound;
      let any = false;
      for (let i = 0; i < BLOCK; i++) {
        const a = l[from + i] ?? 0;
        const b = r[from + i] ?? 0;
        if (a !== 0 || b !== 0) any = true;
        re[i] = a * window[i]!;
        im[i] = b * window[i]!;
      }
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

export interface RestOptions {
  /** Our mix before mastering, if it is there already. */
  dry?: AudioBuffer;
  deps?: GraphDeps;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

/** Songs that have nothing to do with each other stay below this. The original app can play a loud track quite differently in its mix than in its own file, which leaves less than 0.4. */
const SAME_SONG = 0.1;

/**
 * `project` is the song as it was imported, with all its sounds loaded; `mix` the finished mix. Null when the
 * two have too little in common.
 */
export async function measureRest(project: Project, audio: AudioSource, mix: AudioBuffer, options: RestOptions = {}): Promise<{ rest: MixRest; file: Blob } | null> {
  const { deps, onProgress = () => {}, signal } = options;
  const { sampleRate } = mix;
  const { delay, masterVolume } = project.exactMix!;
  const learned = project.mastering?.preset === 'learned' && !project.mastering.bypass ? project.mastering : null;
  const only = { includeMaster: false, tail: 0, sampleRate, deps, signal };
  const dry = options.dry ?? await renderProject(project, audio, only);
  onProgress(0.2);
  const before = sides(dry);
  const ours = sides(learned ? await mastered(dry, learned) : dry);
  const finished = sides(mix);
  onProgress(0.4);

  const breathe = pacer();
  const rest = async () => { await breathe(); signal?.throwIfAborted(); };
  const shift = Math.round(delay * sampleRate);
  const length = mix.length - shift;
  const file = new AudioBuffer({ length, numberOfChannels: 2, sampleRate });
  let peak = 1e-9;
  let [mineSquared, theirsSquared, product] = [1e-12, 1e-12, 0];
  const left = finished.map((theirs, c) => {
    const mine = ours[c]!;
    const out = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      const [t, m] = [theirs[i + shift]! / masterVolume, mine[i] ?? 0];
      const v = t - m;
      out[i] = v;
      mineSquared += m * m;
      theirsSquared += t * t;
      product += t * m;
      if (Math.abs(v) > peak) peak = Math.abs(v);
    }
    return out;
  });
  if (product / Math.sqrt(mineSquared * theirsSquared) < SAME_SONG) return null;
  left.forEach((out, c) => file.copyToChannel(out.map((v) => v / peak), c));

  const solo = project.tracks.some((t) => t.solo);
  const heard = project.tracks.filter((t) => (t.solo || (!solo && !t.muted)) && (t.playback === 'exact' || t.regions.length));
  const blocks = Math.ceil(length / BLOCK);
  const stride = BANDS * 2;
  const { spectrum, read, common } = analyser(sampleRate);
  const [track, theirs] = [spectrum(), spectrum()];
  const [power, both] = [new Float64Array(stride), new Float64Array(stride)];
  /** How much louder mastering makes each band of each block, so tracks can be held against the finished mix. */
  const gains = new Float32Array(blocks * stride);
  const [dryPower, ourPower] = [new Float64Array(stride), new Float64Array(stride)];
  for (let b = 0; b < blocks; b += CHECK) {
    await rest();
    if (!read(before, b * BLOCK, track) || !read(ours, b * BLOCK, theirs)) continue;
    common(track, track, dryPower);
    common(theirs, theirs, ourPower);
    for (let i = 0; i < stride; i++) gains[b * stride + i] = Math.sqrt(ourPower[i]! / Math.max(1e-12, dryPower[i]!));
  }

  const parts: Float32Array[] = [];
  for (const [n, t] of heard.entries()) {
    const alone = sides(await renderProject(project, audio, { ...only, end: length / sampleRate, onlyTracks: [t.id] }));
    const level = new Float32Array(blocks * stride);
    const [there, meant] = [new Float64Array(stride), new Float64Array(stride)];
    for (let b = 0; b < blocks; b++) {
      await rest();
      if (!read(alone, b * BLOCK, track)) continue;
      common(track, track, power);
      level.set(power, b * stride);
      if (b % CHECK || !read(finished, b * BLOCK + shift, theirs)) continue;
      common(track, theirs, both);
      for (let i = 0; i < stride; i++) {
        const g = gains[b * stride + i]! * masterVolume;
        there[i]! += both[i]! * g;
        meant[i]! += power[i]! * g * g;
      }
    }
    // Sound that isn't in the finished mix the way we play it leaves twice its power in the rest: theirs and ours.
    const unlike = there.map((v, i) => ALWAYS + 2 * (1 - Math.min(1, Math.max(0, v / Math.max(1e-12, meant[i]!)))));
    for (let i = 0; i < level.length; i++) level[i]! *= unlike[i % stride]!;
    parts.push(level);
    onProgress(0.4 + (0.6 * (n + 1)) / heard.length);
  }

  const tracks = parts.length;
  const data = new Uint8Array(blocks * stride * tracks);
  /** Whose each band was last. What rings on there after our own tracks are silent is theirs as well. */
  const last = new Uint8Array(stride * tracks);
  for (let b = 0; b < blocks; b++) {
    await rest();
    for (let i = 0; i < stride; i++) {
      const p = b * stride + i;
      // Blocks fade into each other, so a little of the neighbours counts as well.
      const near = (x: Float32Array) => x[p]! + 0.25 * ((x[p - stride] ?? 0) + (x[p + stride] ?? 0));
      let sum = 0;
      for (const x of parts) sum += near(x);
      // Below about -115 dB there is nothing to go by.
      if (sum > 1e-6) parts.forEach((x, t) => { last[i * tracks + t] = Math.round((255 * near(x)) / sum); });
    }
    data.set(last, b * stride * tracks);
  }
  const shares: Shares = { tracks, block: BLOCK, data };
  const assetId: Id = `rest-${digest(`${project.id} ${project.exactMix!.assetId} ${project.exactMix!.signature} ${MIXER}`)}`;
  return {
    file: addShares(encodeWav(file, 16), shares),
    rest: { assetId, mixer: MIXER, gain: peak, mastered: !!learned, tracks: heard.map((t) => describeTrack(t, project, sampleRate)) },
  };
}
