/**
 * The original app's render of a track, after a change to effects that are already in it.
 *
 * Our effects never sound quite like the original ones, so playing the whole track through them would change much more
 * than the knob that was turned. Instead our own sound of it goes through them twice: as they were set when the render was
 * made, and as they are now. What the change does to it is a gain for every moment and frequency, and the render is
 * filtered by that. Without a change the gain is 1 everywhere, and the render comes out as it went in.
 *
 * A gain can't make sound where there is none, like a longer reverb after the render's has died away. So it only goes
 * up to MOST; what is still missing then comes from our own sound.
 */
import { fft, twiddles } from './fft.ts';
import { defineWorklet } from './worklet.ts';

const SIZE = 2048;
const HOP = 512;
const MOST = 4;
/** How far the power of a bin is averaged with its neighbours', as a part of its frequency, or the gains would flutter. */
const REACH = 0.06;
/** How much of the window before counts, for the same reason. */
const MEMORY = 0.5;
/** Of the peak, for the size of a bin that can't be heard any more. Two sounds below that count as the same. */
const HUSH = 1e-5;
/** What the peak falls by in a second, and to at the least. */
const FALL = 0.5;
const LEAST = 1e-3;

// Both are also pasted into the worklet as text, so they may only use what is inside them.

/**
 * The power of one side in each bin, averaged into `power`, from the spectrum of both: left as its real part, right as
 * the imaginary one. `sums` is room to work in.
 */
function follow(re: Float64Array, im: Float64Array, right: boolean, reach: Int32Array, memory: number, sums: Float64Array, power: Float64Array): void {
  const size = re.length, bins = size / 2 + 1;
  for (let k = 0; k < bins; k++) {
    const m = (size - k) % size;
    const a = right ? im[k]! + im[m]! : re[k]! + re[m]!, b = right ? re[m]! - re[k]! : im[k]! - im[m]!;
    sums[k + 1] = sums[k]! + (a * a + b * b) / 4;
  }
  for (let k = 0; k < bins; k++) {
    const from = Math.max(0, k - reach[k]!), to = Math.min(bins, k + reach[k]! + 1);
    // Taking one sum from another leaves a trace of what is louder. Tiny numbers would slow everything down.
    const p = Math.max(0, sums[to]! - sums[from]!) / (to - from) * (1 - memory) + power[k]! * memory;
    power[k] = p < 1e-30 ? 0 : p;
  }
}

/** The gain of each bin that makes `then` as loud as `now`, and how much is to come from our own sound. False without any of that. */
function compare(then: Float64Array, now: Float64Array, hush: number, most: number, gains: Float64Array, more: Float64Array): boolean {
  let any = false;
  for (let k = 0; k < then.length; k++) {
    const g = Math.sqrt((now[k]! + hush) / (then[k]! + hush));
    gains[k] = Math.min(g, most);
    more[k] = g > most ? Math.sqrt(1 - (most / g) ** 2) : 0;
    if (g !== 1) any = true;
  }
  return any;
}

defineWorklet('ol-guide', `
const fft = ${fft.toString()};
const twiddles = ${twiddles.toString()};
const follow = ${follow.toString()};
const compare = ${compare.toString()};
const SIZE = ${SIZE}, HOP = ${HOP}, HALF = SIZE / 2;
registerProcessor('ol-guide', class extends AudioWorkletProcessor {
  constructor({ processorOptions: { waits } }) {
    super();
    const stereo = (make) => [make(), make()], bins = () => new Float64Array(HALF + 1), wave = () => new Float64Array(SIZE);
    let ring = SIZE * 2;
    while (ring < SIZE * 2 + Math.max(...waits)) ring *= 2;
    this.mask = ring - 1;
    this.waits = waits;
    this.t = twiddles(SIZE);
    this.window = wave().map((_, i) => Math.sin(Math.PI * i / SIZE));
    this.reach = new Int32Array(HALF + 1).map((_, k) => Math.max(1, Math.round(k * ${REACH})));
    this.sums = new Float64Array(HALF + 2);
    // The render, our own sound then and now, and as much of that as is heard by itself.
    this.in = waits.map(() => stereo(() => new Float64Array(ring)));
    this.out = stereo(() => new Float64Array(ring));
    this.spectra = waits.map(() => [wave(), wave()]);
    this.then = stereo(bins);
    this.now = stereo(bins);
    this.gains = stereo(bins);
    this.more = stereo(bins);
    this.top = 0;
    this.at = 0;
    /** Frames until all that has arrived is out again. */
    this.busy = 0;
    this.port.onmessage = ({ data }) => { if (!data) this.dead = true; };
  }
  /** Spectrum of one input in the last SIZE frames before \`end\`. */
  read(input, end) {
    const { window, mask } = this, [re, im] = this.spectra[input], [l, r] = this.in[input];
    for (let i = 0; i < SIZE; i++) {
      const p = (end - SIZE + i) & mask;
      re[i] = l[p] * window[i];
      im[i] = r[p] * window[i];
    }
    fft(re, im, this.t.cos, this.t.sin);
    return this.spectra[input];
  }
  frame(end) {
    const { window, mask, then, now, gains, more, out, reach, sums, t } = this;
    const was = this.read(1, end), is = this.read(2, end);
    let peak = 0;
    for (const data of this.in[1]) for (let i = 0; i < SIZE; i++) peak = Math.max(peak, Math.abs(data[(end - SIZE + i) & mask]));
    this.top = Math.max(peak, this.top * ${FALL} ** (HOP / sampleRate), ${LEAST});
    const hush = (this.top * SIZE * ${HUSH}) ** 2;
    let any = false;
    for (const c of [0, 1]) {
      follow(was[0], was[1], c === 1, reach, ${MEMORY}, sums, then[c]);
      follow(is[0], is[1], c === 1, reach, ${MEMORY}, sums, now[c]);
      if (compare(then[c], now[c], hush, ${MOST}, gains[c], more[c])) any = true;
    }
    // Overlapping windows add up to SIZE / HOP / 2.
    const scale = 2 * HOP / SIZE;
    if (!any) {
      for (let i = 0; i < SIZE; i++) {
        const p = (end - SIZE + i) & mask, w = window[i] * window[i] * scale;
        for (const c of [0, 1]) out[c][p] += this.in[0][c][p] * w;
      }
      return;
    }
    const [re, im] = this.read(0, end), [xr, xi] = is;
    const [gl, gr] = gains, [ml, mr] = more;
    // What is heard by itself is there already.
    if (ml.some(Boolean) || mr.some(Boolean)) {
      const [or, oi] = this.read(3, end);
      for (let i = 0; i < SIZE; i++) { xr[i] -= or[i]; xi[i] -= oi[i]; }
    }
    for (let k = 0; k <= HALF; k++) {
      const m = (SIZE - k) % SIZE;
      // Left and right are the even and the odd part of the one complex signal.
      const s = (gl[k] + gr[k]) / 2, d = (gl[k] - gr[k]) / 2, u = (ml[k] + mr[k]) / 2, v = (ml[k] - mr[k]) / 2;
      const kr = re[k], ki = im[k], nr = re[m], ni = im[m];
      re[k] = kr * s + nr * d + xr[k] * u + xr[m] * v;
      im[k] = ki * s - ni * d + xi[k] * u - xi[m] * v;
      if (m !== k) {
        re[m] = nr * s + kr * d + xr[m] * u + xr[k] * v;
        im[m] = ni * s - ki * d + xi[m] * u - xi[k] * v;
      }
    }
    fft(im, re, t.cos, t.sin);
    for (let i = 0; i < SIZE; i++) {
      const p = (end - SIZE + i) & mask, w = window[i] * scale / SIZE;
      out[0][p] += re[i] * w;
      out[1][p] += im[i] * w;
    }
  }
  process(inputs, [output]) {
    if (this.dead) return false;
    const n = output[0].length, { at, mask, waits, out } = this;
    if (inputs.some((x) => x.length)) this.busy = mask + 1 + SIZE;
    else if (this.busy <= 0) { this.at += n; return true; }
    this.busy -= n;
    // Each arrives earlier than the last by its wait, and is written that much further on.
    inputs.forEach((x, j) => {
      for (const c of [0, 1]) {
        const from = x[c] || x[0], to = this.in[j][c];
        for (let i = 0; i < n; i++) to[(at + waits[j] + i) & mask] = from && Number.isFinite(from[i]) ? from[i] : 0;
      }
    });
    this.at = at + n;
    for (let end = (Math.floor(at / HOP) + 1) * HOP; end <= this.at; end += HOP) this.frame(end);
    const own = this.in[3];
    for (let i = 0; i < n; i++) {
      const p = (at - SIZE + i) & mask;
      for (const c of [0, 1]) {
        output[c][i] = out[c][p] + own[c][p];
        out[c][p] = 0;
      }
    }
    return true;
  }
});
`);

export interface GuideNode {
  /** Its inputs: the render, our own sound then and now, and our own as far as it is heard instead of the render. */
  node: AudioNode;
  /** Seconds. */
  latency: number;
  dispose(): void;
}

/** `waits` are the seconds that each input is to be held back for all of them to meet. */
export function createGuide(ctx: BaseAudioContext, waits: [render: number, then: number, now: number, own: number]): GuideNode {
  const node = new AudioWorkletNode(ctx, 'ol-guide', {
    numberOfInputs: 4, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { waits: waits.map((s) => Math.round(s * ctx.sampleRate)) },
  });
  return {
    node, latency: SIZE / ctx.sampleRate,
    dispose() {
      node.disconnect();
      node.port.postMessage(null);
    },
  };
}
