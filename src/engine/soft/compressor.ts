/**
 * The compressor of the browsers. The specification leaves its curves and timing open, but Chromium, Firefox and Safari
 * share one, by Google and Apple (BSD licence); this takes the same steps with the same numbers, so that an export
 * sounds like playing.
 */
import { AudioNode, BLOCK, silence, type NodeOptions } from './core.ts';
import type { OfflineAudioContext } from './context.ts';

const { fround } = Math;
const toDb = (v: number) => 20 * Math.log10(v);
const toLevel = (db: number) => 10 ** (0.05 * db);

/** Frames between decisions how fast to go. */
const DIVISION = 32;
const RING = 1024;
/** Polynomial through the four points where a release lasts 9, 16, 42 and 98 % of its time, from strong reduction to none. */
const POINTS = [0.09, 0.16, 0.42, 0.98];
const CURVE = [
  [0.9999999999999998, 1.8432219684323923e-16, -1.9373394351676423e-16, 8.824516011816245e-18],
  [-1.5788320352845888, 2.3305837032074286, -0.9141194204840429, 0.1623677525612032],
  [0.5334142869106424, -1.272736789213631, 0.9258856042207512, -0.18656310191776226],
  [0.08783463138207234, -0.1694162967925622, 0.08588057951595272, -0.00429891410546283],
  [-0.042416883008123074, 0.1115693827987602, -0.09764676325265872, 0.028494263462021576],
].map((row) => row.reduce((sum, v, i) => sum + v * POINTS[i]!, 0)) as [number, number, number, number, number];

export class DynamicsCompressorNode extends AudioNode {
  readonly threshold = this.param(-24, -100, 0, true);
  readonly knee = this.param(30, 0, 40, true);
  readonly ratio = this.param(12, 1, 20, true);
  readonly attack = this.param(0.003, 0, 1, true);
  readonly release = this.param(0.25, 0, 1, true);
  private readonly rings = [new Float32Array(RING), new Float32Array(RING)] as const;
  private readonly ahead = Math.floor(fround(0.006) * this.context.sampleRate);
  private readonly known = [NaN, NaN, NaN];
  /** The curve: linear up to `low`, bent until `high`, then a line again. */
  private low = 0;
  private high = 0;
  private bend = 0;
  private highDb = 0;
  private highOutDb = 0;
  private makeup = 1;
  /** How much the level asks to be turned down, and by how much it is. */
  private wanted = 0;
  private level = 1;
  private deepest = -1;
  private idle = Infinity;

  constructor(ctx: OfflineAudioContext, options: NodeOptions & Partial<Record<'threshold' | 'knee' | 'ratio' | 'attack' | 'release', number>> = {}) {
    super(ctx, { channelCountMode: 'clamped-max', ...options });
    for (const key of ['threshold', 'knee', 'ratio', 'attack', 'release'] as const) if (options[key] !== undefined) this[key].value = options[key];
  }

  private kneeAt(x: number, k: number): number { return x < this.low ? x : fround(this.low + fround(1 - Math.exp(-k * (x - this.low))) / k); }

  private shape(x: number): number {
    return x < this.high ? this.kneeAt(x, this.bend) : toLevel(this.highOutDb + (toDb(x) - this.highDb) / this.ratio.data[0]!);
  }

  private tune(threshold: number, knee: number, ratio: number): void {
    const { known } = this;
    if (known[0] === threshold && known[1] === knee && known[2] === ratio) return;
    known[0] = threshold; known[1] = knee; known[2] = ratio;
    this.low = fround(toLevel(threshold));
    this.highDb = threshold + knee;
    this.high = fround(toLevel(this.highDb));
    // Look for the bend that has the slope of the ratio where the knee ends. Rounded as in the original, whose steps are so small that it shows.
    const x = this.high, x2 = fround(x * 1.001), step = fround(fround(toDb(x2)) - fround(toDb(x)));
    let min = 0.1, max = 10000, k = 5;
    for (let i = 0; i < 15; i++) {
      const slope = x < this.low ? 1 : fround(fround(toDb(this.kneeAt(x2, k))) - fround(toDb(this.kneeAt(x, k)))) / step;
      if (slope < 1 / ratio) max = k; else min = k;
      k = fround(Math.sqrt(min * max));
    }
    this.bend = k;
    this.highOutDb = toDb(this.kneeAt(x, k));
    this.makeup = (1 / this.shape(1)) ** 0.6;
  }

  override process(): void {
    const x = this.inputs[0]!.pull();
    const { threshold, knee, ratio, attack, release, rings: [ringL, ringR], ahead, context: { sampleRate, frame } } = this;
    for (const p of this.params) p.tick();
    this.idle = x.silent ? this.idle + BLOCK : 0;
    // Its gain goes on moving in silence, but once it is back at rest nothing is left to do.
    if (this.idle > RING && this.wanted === 1 && this.level === 1) { this.outputs[0]!.bus = silence(2); return; }
    this.tune(threshold.data[0]!, knee.data[0]!, ratio.data[0]!);
    const { low, makeup } = this;
    const l = x.ch[0]!, r = x.ch[1] ?? l;
    const out = this.own.use(2), outL = out.ch[0]!, outR = out.ch[1]!;
    const attackFrames = Math.max(0.001, attack.data[0]!) * sampleRate, releaseFrames = release.data[0]! * sampleRate, detect = 0.0025 * sampleRate;
    const quick = toLevel(2 / detect) - 1;
    let { wanted, level } = this;
    for (let from = 0; from < BLOCK; from += DIVISION) {
      const goal = Math.asin(wanted) / (Math.PI / 2);
      const releasing = goal > level;
      let off = goal === 0 ? (releasing ? -1 : 1) : toDb(level / goal);
      let rate: number;
      if (releasing) {
        this.deepest = -1;
        if (!Number.isFinite(off)) off = -1;
        const t = 0.25 * (Math.min(0, Math.max(-12, off)) + 12);
        rate = toLevel(5 / (releaseFrames * (CURVE[0] + t * (CURVE[1] + t * (CURVE[2] + t * (CURVE[3] + t * CURVE[4]))))));
      } else {
        if (!Number.isFinite(off)) off = 1;
        if (this.deepest === -1 || this.deepest < off) this.deepest = off;
        rate = 1 - (0.25 / Math.max(0.5, this.deepest)) ** (1 / attackFrames);
      }
      for (let i = from; i < from + DIVISION; i++) {
        const a = l[i]!, b = r[i]!, write = (frame + i) & (RING - 1), read = (frame + i - ahead) & (RING - 1);
        ringL[write] = a; ringR[write] = b;
        const peak = Math.max(Math.abs(a), Math.abs(b));
        // Below the knee nothing is turned down.
        const down = peak <= 0.0001 || peak < low ? 1 : this.shape(peak) / peak;
        if (down > wanted) wanted = Math.min(1, wanted + (down - wanted) * (down > 0.794 ? quick : toLevel(Math.max(2, -toDb(down)) / detect) - 1));
        else wanted = down;
        if (!(wanted <= 1)) wanted = 1;
        level = rate < 1 ? level + (goal - level) * rate : Math.min(1, level * rate);
        const gain = level === 1 ? makeup : makeup * Math.sin((Math.PI / 2) * level);
        outL[i] = ringL[read]! * gain; outR[i] = ringR[read]! * gain;
      }
      // As exact as the original keeps them, which also lets them arrive.
      wanted = fround(wanted); level = fround(level);
    }
    this.wanted = wanted;
    this.level = level;
    if (this.idle > RING) this.outputs[0]!.bus = silence(2);
    else this.outputs[0]!.bus = out;
  }
}
