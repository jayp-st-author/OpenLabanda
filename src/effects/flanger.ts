import { audioParam, effect, glide, num } from './kit.ts';
import { base } from './processors.ts';
import { defineWorklet } from '../engine/worklet.ts';

/** A short, moving delay with signed feedback. The right side's cycle can run ahead of the left's. */
defineWorklet('ol-flanger', `${base}
registerProcessor('ol-flanger', class extends Base {
  static get parameterDescriptors() {
    return clocked({ rate: 0.4, offset: 0, depth: 0.5, manual: 0.004, feedback: 0.35, spread: 90, mix: 0.5 });
  }
  constructor() {
    super();
    this.size = Math.ceil(sampleRate * 0.04) + 2;
    this.lines = [new Float32Array(this.size), new Float32Array(this.size)];
    this.w = 0; this.still = this.size;
  }
  process([main], [out], p) {
    if (this.dead) return false;
    const start = this.clock(p), sr = sampleRate, rate = p.rate[0], offset = p.offset[0], manual = p.manual[0];
    const travel = Math.min(manual * 0.8, 0.006) * p.depth[0], feedback = p.feedback[0], mix = p.mix[0];
    const frames = out[0].length;
    this.still = silent(main) ? this.still : 0;
    // Everything has died away and nothing comes in.
    if (this.still >= this.size) { this.w = (this.w + frames) % this.size; return true; }
    let loud = false;
    for (let i = 0; i < frames; i++) {
      const phase = (start + i) / sr * rate + offset;
      for (let c = 0; c < out.length; c++) {
        const from = main[c] || main[0], x = from ? ok(from[i]) : 0;
        const seconds = Math.max(0.00002, manual + travel * Math.sin(2 * Math.PI * (phase + c * p.spread[0] / 360)));
        const at = (this.w - seconds * sr + this.size * 2) % this.size, whole = Math.floor(at), f = at - whole;
        const line = this.lines[c], wet = line[whole] * (1 - f) + line[(whole + 1) % this.size] * f;
        const v = line[this.w] = quiet(x + wet * feedback);
        if (v !== 0) loud = true;
        out[c][i] = x * (1 - mix) + wet * mix;
      }
      this.w = (this.w + 1) % this.size;
    }
    this.still = loud ? 0 : this.still + frames;
    return true;
  }
});`);

export const flanger = effect({
  id: 'flanger', name: 'Flanger', category: 'modulation', bandlab: [],
  about: 'Moving comb-filter sweeps, from a gentle jet to a metallic ring.',
  params: [
    num('rate', 'Rate', 0.01, 10, 0.4, 'Hz', 'log'), num('depth', 'Depth', 0, 1, 0.5),
    num('manual', 'Manual', 0.0001, 0.02, 0.004, 's', 'log'), num('feedback', 'Feedback', -0.95, 0.95, 0.35),
    num('spread', 'Stereo Spread', 0, 180, 90, '°'), num('mix', 'Mix', 0, 1, 0.5),
  ],
  build(g) {
    const node = g.worklet('ol-flanger');
    const tempo = g.tempo(node);
    return {
      input: node, output: node,
      on: {
        rate: (at) => tempo(g.n('rate'), at),
        'depth manual feedback spread mix': (at) => {
          for (const key of ['depth', 'manual', 'feedback', 'spread', 'mix']) glide(audioParam(node, key), g.n(key), at, 0.02);
        },
      },
    };
  },
});
