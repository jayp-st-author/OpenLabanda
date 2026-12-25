/**
 * The original app's render of a track, after a change to effects that are already in it.
 *
 * Our effects never sound quite like the original ones, so playing the whole track through them would change much more
 * than the knob that was turned. Instead our own sound of it goes through them twice: as they were set when the render was
 * made, and as they are now. What the change does to it is a gain for every moment and frequency, and the render is
 * filtered by that. Without a change the gain is 1 everywhere, and the render comes out as it went in.
 *
 * An equaliser also shifts the phase, and a drive can turn the sound upside down. So the render is turned by the angle
 * between the two as well, as far as they clearly match. Where they don't, as with a chorus or a reverb, there is no
 * such angle, and it stays as it is.
 *
 * What sweeps, like a chorus, cuts notches into the sound that wander. Where ours has one, "now" is far louder than "then",
 * but the render has its own elsewhere and would get too loud. So over 0.7 seconds, an octave up and down and both sides
 * together, the render only gets as much louder as ours does. What would be too much is taken from the frequencies that
 * were made louder. A longer time would be a little more exact, but the sound would depend on where playing began.
 *
 * A gain can't make sound where there is none, like a longer reverb after the render's has died away. So it only goes
 * up to MOST; what is still missing then comes from our own sound.
 */
import { fft, twiddles } from './fft.ts';
import { defineWorklet } from './worklet.ts';

const SIZE = 2048;
const HOP = 512;
const MOST = 4;
type Pair = readonly [Float64Array, Float64Array];
/** How far the power of a bin is averaged with its neighbours', as a part of its frequency, or the gains would flutter. */
const REACH = 0.06;
/** How much of the window before counts, for the same reason. */
const MEMORY = 0.5;
/** The bands in which the loudness is kept in balance: how many in an octave, to how many on each side, and for how many windows. */
const BANDS = 3;
const NEAR = 3;
const LONG = 60;
/** Of the peak, for the size of a bin that can't be heard any more. Two sounds below that count as the same. */
const HUSH = 1e-5;
/** What the peak falls by in a second, and to at the least. */
const FALL = 0.5;
const LEAST = 1e-3;
/** -140 dB. What rings on below that is silence, so that long tails cost nothing. */
const SILENT = 1e-7;

// All four are also pasted into the worklet as text, so they may only use what is inside them.

/**
 * What one side has in each bin, averaged into `sides`: the power then and now, and the two multiplied, whose angle is
 * the one between them. `was` and `is` are the spectra of both sides: left as their real part, right as the imaginary
 * one. `sums` is room to work in.
 */
function follow([tr, ti]: Pair, [nr, ni]: Pair, right: boolean, reach: Int32Array, memory: number, sums: Float64Array, sides: Float64Array): void {
  const size = tr.length, bins = size / 2 + 1;
  for (let k = 0; k < bins; k++) {
    const m = (size - k) % size, i = k * 4;
    const a = right ? ti[k]! + ti[m]! : tr[k]! + tr[m]!, b = right ? tr[m]! - tr[k]! : ti[k]! - ti[m]!;
    const c = right ? ni[k]! + ni[m]! : nr[k]! + nr[m]!, d = right ? nr[m]! - nr[k]! : ni[k]! - ni[m]!;
    sums[i + 4] = sums[i]! + (a * a + b * b) / 4;
    sums[i + 5] = sums[i + 1]! + (c * c + d * d) / 4;
    sums[i + 6] = sums[i + 2]! + (c * a + d * b) / 4;
    sums[i + 7] = sums[i + 3]! + (d * a - c * b) / 4;
  }
  for (let k = 0; k < bins; k++) {
    const from = Math.max(0, k - reach[k]!), to = Math.min(bins, k + reach[k]! + 1), part = (1 - memory) / (to - from);
    for (let j = 0; j < 4; j++) {
      const v = (sums[to * 4 + j]! - sums[from * 4 + j]!) * part + sides[k * 4 + j]! * memory;
      // Taking one sum from another leaves a trace of what is louder. Tiny numbers would slow everything down.
      sides[k * 4 + j] = Math.abs(v) < 1e-30 || (j < 2 && v < 0) ? 0 : v;
    }
  }
}

/**
 * What makes "then" sound like "now" in each bin, into `change`: a gain and an angle, as one complex number, and how much
 * is to come from our own sound. False when that is nothing.
 */
function compare(sides: Float64Array, hush: number, most: number, change: Float64Array): boolean {
  const last = sides.length - 4;
  let any = false;
  for (let i = 0; i <= last; i += 4) {
    const then = sides[i]! + hush, now = sides[i + 1]! + hush, both = Math.sqrt(then * now);
    const x = sides[i + 2]! / both, y = sides[i + 3]! / both;
    // Their length says how clearly the two match, from 0 to 1. The less they do, the more it is pulled to no angle at all.
    const real = x + Math.max(0, 1 - Math.sqrt(x * x + y * y)), length = Math.sqrt(real * real + y * y);
    // The lowest and the highest bin have no angle.
    const plain = length < 1e-9 || i === 0 || i === last;
    const c = plain ? (real < 0 ? -1 : 1) : real / length, s = plain ? 0 : y / length;
    const gain = Math.sqrt(now / then), g = Math.min(gain, most);
    change[i] = g * c;
    change[i + 1] = g * s;
    let more = 0;
    if (gain > most) {
      // As much as makes both together as loud as "now". Sounds that match add up to more than others.
      const part = most / gain, along = (x * c + y * s) * part;
      more = Math.sqrt(Math.max(0, along * along + 1 - part * part)) - along;
    }
    change[i + 2] = more;
    if (gain !== 1 || c !== 1) any = true;
  }
  return any;
}

/**
 * Add up one side of this window in bands, into `now`: five numbers for each, which are the power of our sound then and now,
 * of the render, of what comes out, and as much of that as isn't made louder. `edges` are the first bins of the bands, and
 * `sums` is what `follow` left there.
 */
function weigh(sums: Float64Array, [rr, ri]: Pair, right: boolean, change: Float64Array, edges: Int32Array, now: Float64Array): void {
  const size = rr.length;
  for (let b = 0, p = 0; p < now.length; b++, p += 5) {
    const from = edges[b]!, to = edges[b + 1]!;
    now[p]! += sums[to * 4]! - sums[from * 4]!;
    now[p + 1]! += sums[to * 4 + 1]! - sums[from * 4 + 1]!;
    for (let k = from; k < to; k++) {
      const m = (size - k) % size, i = k * 4;
      const x = right ? ri[k]! + ri[m]! : rr[k]! + rr[m]!, y = right ? rr[m]! - rr[k]! : ri[k]! - ri[m]!, power = (x * x + y * y) / 4;
      const gain = change[i]! ** 2 + change[i + 1]! ** 2, out = gain * power + change[i + 2]! ** 2 * (sums[i + 5]! - sums[i + 1]!);
      now[p + 2]! += power;
      now[p + 3]! += out;
      if (gain <= 1) now[p + 4]! += out;
    }
  }
}

/** Take back what makes the render louder than ours says. `past` has what `weigh` found in each of the last windows. */
function balance(past: Float64Array, hush: number, edges: Int32Array, near: number, changes: Float64Array[]): void {
  const bands = edges.length - 1, all = new Float64Array(bands * 5);
  for (let i = 0; i < past.length; i++) all[i % all.length]! += past[i]!;
  for (let b = 0; b < bands; b++) {
    let then = hush, now = hush, render = hush, out = hush, rest = 0;
    for (let i = Math.max(0, b - near) * 5; i < Math.min(bands, b + near + 1) * 5; i += 5) {
      then += all[i]!;
      now += all[i + 1]!;
      render += all[i + 2]!;
      out += all[i + 3]!;
      rest += all[i + 4]!;
    }
    const meant = (render * now) / then;
    if (meant >= out) continue;
    const part = Math.sqrt(Math.max(0, meant - rest) / Math.max(hush, out - rest));
    for (const change of changes) {
      for (let i = edges[b]! * 4; i < edges[b + 1]! * 4; i += 4) {
        const gain = change[i]! ** 2 + change[i + 1]! ** 2;
        if (gain <= 1) continue;
        // What was hardly made louder is hardly taken back either, or the change would reach where nothing was edited.
        const by = Math.max(part, 1 / gain ** 2);
        for (let j = 0; j < 3; j++) change[i + j]! *= by;
      }
    }
  }
}

defineWorklet('ol-guide', `
const fft = ${fft.toString()};
const twiddles = ${twiddles.toString()};
const follow = ${follow.toString()};
const compare = ${compare.toString()};
const weigh = ${weigh.toString()};
const balance = ${balance.toString()};
const SIZE = ${SIZE}, HOP = ${HOP}, HALF = SIZE / 2;
registerProcessor('ol-guide', class extends AudioWorkletProcessor {
  /** How many frames after a multiple of HOP windows end. */
  static get parameterDescriptors() { return [{ name: 'grid', defaultValue: 0, minValue: 0, maxValue: HOP - 1, automationRate: 'k-rate' }]; }
  constructor({ processorOptions: { waits } }) {
    super();
    // Four numbers for each bin.
    const stereo = (make) => [make(), make()], bins = () => new Float64Array((HALF + 1) * 4), wave = () => new Float64Array(SIZE);
    let ring = SIZE * 2;
    while (ring < SIZE * 2 + Math.max(...waits)) ring *= 2;
    this.mask = ring - 1;
    this.waits = waits;
    this.t = twiddles(SIZE);
    this.window = wave().map((_, i) => Math.sin(Math.PI * i / SIZE));
    this.reach = new Int32Array(HALF + 1).map((_, k) => Math.max(1, Math.round(k * ${REACH})));
    this.sums = stereo(() => new Float64Array((HALF + 2) * 4));
    // Without what is below the third bin: it goes with that one.
    const edges = [0];
    for (let k = 3; k <= HALF; k++) if (Math.round(${BANDS} * Math.log2(k / 2)) > Math.round(${BANDS} * Math.log2((k - 1) / 2))) edges.push(k);
    this.edges = Int32Array.from([...edges, HALF + 1]);
    // For every band of the last windows, five numbers. This one has its place at \`turn\`.
    this.past = new Float64Array(edges.length * 5 * ${LONG});
    this.turn = 0;
    // The render, our own sound then and now, and as much of that as is heard by itself.
    this.in = waits.map(() => stereo(() => new Float64Array(ring)));
    this.out = stereo(() => new Float64Array(ring));
    // How much of the windows each frame has got. When they move to other places, some get more.
    this.got = new Float64Array(ring);
    this.spectra = waits.map(() => [wave(), wave()]);
    this.sides = stereo(bins);
    this.changes = stereo(bins);
    this.top = 0;
    this.port.onmessage = ({ data }) => { if (!data) this.dead = true; };
  }
  /** Get the spectrum of one input in the last SIZE frames before \`end\` ready. Gives its peak, or 0 for silence. */
  read(input, end) {
    const { window, mask } = this, [re, im] = this.spectra[input], [l, r] = this.in[input];
    let peak = 0;
    for (let i = 0; i < SIZE; i++) {
      const p = (end - SIZE + i) & mask, a = l[p], b = r[p];
      peak = Math.max(peak, a, -a, b, -b);
      re[i] = a * window[i];
      im[i] = b * window[i];
    }
    if (peak < ${SILENT}) {
      re.fill(0);
      im.fill(0);
      return 0;
    }
    fft(re, im, this.t.cos, this.t.sin);
    return peak;
  }
  frame(end) {
    const { window, mask, sides, changes, out, reach, sums, t } = this;
    const [, was, is] = this.spectra, peak = this.read(1, end), heard = this.read(2, end) || peak;
    this.top = Math.max(peak, this.top * ${FALL} ** (HOP / sampleRate), ${LEAST});
    const hush = (this.top * SIZE * ${HUSH}) ** 2;
    let any = false;
    for (const c of [0, 1]) {
      if (!heard) { sides[c].fill(0); continue; }
      follow(was, is, c === 1, reach, ${MEMORY}, sums[c], sides[c]);
      if (compare(sides[c], hush, ${MOST}, changes[c])) any = true;
    }
    const { got } = this;
    for (let i = 0; i < SIZE; i++) got[(end - SIZE + i) & mask] += window[i] * window[i];
    const { edges, past } = this, row = past.length / ${LONG};
    this.turn = (this.turn + 1) % ${LONG};
    const weights = past.subarray(this.turn * row, (this.turn + 1) * row).fill(0);
    if (!any) {
      for (let i = 0; i < SIZE; i++) {
        const p = (end - SIZE + i) & mask, w = window[i] * window[i];
        for (const c of [0, 1]) out[c][p] += this.in[0][c][p] * w;
      }
      return;
    }
    const [re, im] = this.spectra[0], [xr, xi] = is, [l, r] = changes;
    const there = this.read(0, end);
    for (const c of [0, 1]) weigh(sums[c], this.spectra[0], c === 1, changes[c], edges, weights);
    balance(past, hush, edges, ${NEAR}, changes);
    let lacks = false;
    for (let i = 2; i < l.length; i += 4) if (l[i] || r[i]) { lacks = true; break; }
    if (!there && !lacks) return;
    // What is heard by itself is there already.
    if (lacks && this.read(3, end)) {
      const [or, oi] = this.spectra[3];
      for (let i = 0; i < SIZE; i++) { xr[i] -= or[i]; xi[i] -= oi[i]; }
    }
    for (let k = 0; k <= HALF; k++) {
      const m = (SIZE - k) % SIZE, i = k * 4;
      // Left and right are the even and the odd part of the one complex signal.
      const sr = (l[i] + r[i]) / 2, si = (l[i + 1] + r[i + 1]) / 2, dr = (l[i] - r[i]) / 2, di = (l[i + 1] - r[i + 1]) / 2;
      const kr = re[k], ki = im[k], nr = re[m], ni = im[m];
      re[k] = kr * sr - ki * si + nr * dr + ni * di;
      im[k] = ki * sr + kr * si - ni * dr + nr * di;
      if (m !== k) {
        re[m] = nr * sr + ni * si + kr * dr - ki * di;
        im[m] = ni * sr - nr * si - ki * dr - kr * di;
      }
      if (!lacks) continue;
      const u = (l[i + 2] + r[i + 2]) / 2, v = (l[i + 2] - r[i + 2]) / 2;
      re[k] += xr[k] * u + xr[m] * v;
      im[k] += xi[k] * u - xi[m] * v;
      if (m !== k) {
        re[m] += xr[m] * u + xr[k] * v;
        im[m] += xi[m] * u - xi[k] * v;
      }
    }
    fft(im, re, t.cos, t.sin);
    for (let i = 0; i < SIZE; i++) {
      const p = (end - SIZE + i) & mask, w = window[i] / SIZE;
      out[0][p] += re[i] * w;
      out[1][p] += im[i] * w;
    }
  }
  process(inputs, [output], { grid }) {
    if (this.dead) return false;
    const n = output[0].length, at = currentFrame, { mask, waits, out, got } = this;
    // Each arrives earlier than the last by its wait, and is written that much further on.
    inputs.forEach((x, j) => {
      for (const c of [0, 1]) {
        const from = x[c] || x[0], to = this.in[j][c];
        for (let i = 0; i < n; i++) to[(at + waits[j] + i) & mask] = from && Number.isFinite(from[i]) ? from[i] : 0;
      }
    });
    const after = Math.round(grid[0]);
    for (let end = (Math.floor((at - after) / HOP) + 1) * HOP + after; end <= at + n; end += HOP) this.frame(end);
    const own = this.in[3];
    for (let i = 0; i < n; i++) {
      const p = (at - SIZE + i) & mask;
      for (const c of [0, 1]) {
        // Those from before it began got nearly nothing, and would only get their rounding made loud.
        output[c][i] = out[c][p] / Math.max(1, got[p]) + own[c][p];
        out[c][p] = 0;
      }
      got[p] = 0;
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
  /**
   * Song second `songTime` of the render arrives at context time `at`. Windows are always taken at the same places of the song,
   * so that it sounds the same wherever playing begins, and however late other tracks make it.
   */
  sync(at: number, songTime: number): void;
  /** Forget that from `at` on. */
  cancel(at: number): void;
  dispose(): void;
}

/** `waits` are the seconds that each input is to be held back for all of them to meet. */
export function createGuide(ctx: BaseAudioContext, waits: [render: number, then: number, now: number, own: number]): GuideNode {
  const node = new AudioWorkletNode(ctx, 'ol-guide', {
    numberOfInputs: 4, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { waits: waits.map((s) => Math.round(s * ctx.sampleRate)) },
  });
  const grid = node.parameters.get('grid')!;
  return {
    node, latency: SIZE / ctx.sampleRate,
    sync(at, songTime) {
      const off = Math.round(at * ctx.sampleRate) - Math.round(songTime * ctx.sampleRate);
      grid.setValueAtTime(((off % HOP) + HOP) % HOP, Math.max(0, at));
    },
    cancel: (at) => { grid.cancelScheduledValues(Math.max(0, at)); },
    dispose() {
      node.disconnect();
      node.port.postMessage(null);
    },
  };
}
