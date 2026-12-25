/** Voice Cleaner: noise, room echo and tone in one step, all in the same spectrum, so it takes no longer than one of them. */
import { defineWorklet } from '../engine/worklet.ts';
import { audioParam, effect, flag, glide, num } from './kit.ts';
import { noiseFrames, noiseRemover } from './noise.ts';

/**
 * Room echo. In every band the sound can fall no faster than the room lets it, so the fastest clean falls heard so far tell
 * how long the room rings (`ring`, seconds for 60 dB). The loudest that was there until a tenth of a second ago must then
 * still be ringing now, that much softer. Where there is hardly more than that, nobody is singing any more, and it is turned
 * down. A new sound is far above what is left of the old one, so attacks pass.
 *
 * Tone. The average of what was sung in eight bands is compared with that of a balanced voice, over some seconds, and only
 * part of the difference is made up for. Below the voice, rumble is taken out.
 */
const processor = `${noiseRemover}
const BACK = Math.round(0.1 * sampleRate / H), LONG = Math.round(0.23 * sampleRate / H), HOPS = H / sampleRate;
// Bands for the decay, half an octave wide from 100 Hz.
const ROOMS = 14, roomOf = Float64Array.from({ length: B + 1 }, (_, i) => Math.min(ROOMS - 1, Math.max(0, 2 * Math.log2(Math.max(1, i) * sampleRate / N / 100))));
const TONES = [125, 250, 500, 1000, 2000, 4000, 8000, 12000];
// dB in each of those octaves, of speech and singing on average, a little brighter than from a distance.
const BALANCED = [-4, 0, 0, -5, -9, -11, -15, -21];
const toneOf = Float64Array.from({ length: B + 1 }, (_, i) => {
  const hz = Math.max(1, i) * sampleRate / N;
  let j = 0;
  while (j < TONES.length - 2 && hz > TONES[j + 1]) j++;
  return j + Math.min(1, Math.max(0, Math.log2(hz / TONES[j]) / Math.log2(TONES[j + 1] / TONES[j])));
});
registerProcessor('ol-cleaner', class extends NoiseRemover {
  static get parameterDescriptors() { return clocked({ amount: 0, sensitivity: 0.5, release: 55, echo: 0, tone: 0 }); }
  constructor() {
    super();
    this.past = Array.from({ length: BACK + 1 }, () => new Float64Array(B + 1));
    this.falls = Array.from({ length: LONG }, () => new Float64Array(ROOMS));
    this.dryness = new Float64Array(B + 1); this.calm = new Float64Array(B + 1); this.loudest = new Float64Array(B + 1);
    this.ring = new Float64Array(ROOMS); this.sums = new Float64Array(ROOMS); this.sure = new Float64Array(ROOMS); this.top = new Float64Array(ROOMS); this.kept = new Float64Array(ROOMS);
    this.average = new Float64Array(TONES.length); this.now = new Float64Array(TONES.length); this.curve = new Float64Array(TONES.length);
    this.forget();
  }
  idle(p) { return p.amount[0] < 0.00001 && p.echo[0] < 0.00001 && p.tone[0] < 0.00001; }
  forget() {
    for (const x of this.past) x.fill(0);
    for (const x of this.falls) x.fill(-200);
    // Until it knows better, a small and well damped room.
    this.ring.fill(0.25); this.sure.fill(0); this.top.fill(-200); this.dryness.fill(1); this.calm.fill(0); this.loudest.fill(0); this.average.fill(0); this.curve.fill(0); this.count = 0; this.heard = 0;
    // Frames that still hold sound from before the jump.
    this.stale = N / H;
  }
  shape(p, power, active) {
    // Nothing is learned from them, or a passage would sound different after each place it is reached from.
    if (this.stale > 0) { this.stale--; this.age = 0; this.also.fill(1); return; }
    this.count++;
    this.room(p.echo[0], power);
    this.balance(p.tone[0], power, active);
    const echo = p.echo[0] > 0, tone = p.tone[0];
    for (let i = 0; i <= B; i++) {
      let gain = echo ? this.dryness[i] : 1;
      if (tone > 0) {
        const at = toneOf[i], j = Math.min(TONES.length - 2, Math.floor(at)), hz = i * sampleRate / N;
        gain *= 10 ** ((this.curve[j] + (at - j) * (this.curve[j + 1] - this.curve[j])) / 20) * (hz < 70 ? 10 ** (-tone * Math.min(24, (70 - hz) * 0.8) / 20) : 1);
      }
      this.also[i] = gain;
    }
  }
  /** How long the room rings, from ${'`falls`'}: the level of each band over the last 0.23 s. */
  listen(power) {
    const { sums, falls, ring, sure, top } = this;
    sums.fill(0);
    for (let i = 1; i <= B; i++) sums[Math.round(roomOf[i])] += power[i];
    const row = falls[this.count % LONG];
    for (let r = 0; r < ROOMS; r++) {
      row[r] = 10 * Math.log10(sums[r] + 1e-7);
      const was = falls[(this.count + LONG - 4) % LONG][r];
      top[r] = Math.max(row[r], top[r] - 5 * HOPS);
      // Nothing that rings falls this fast from where it was loud, so here is no echo to speak of. Further down it may be a cut.
      const drop = was - row[r];
      if (drop > 25) { if (was > top[r] - 20) { ring[r] = Math.min(ring[r], 240 * HOPS / drop); sure[r] = Math.max(1, sure[r]); } continue; }
      let y = 0, xy = 0, xx = 0, yy = 0;
      for (let k = 0; k < LONG; k++) {
        const v = falls[(this.count + 1 + k) % LONG][r], t = k - (LONG - 1) / 2;
        y += v; xy += t * v; xx += t * t; yy += v * v;
      }
      const slope = xy / xx, all = yy / LONG - (y / LONG) ** 2, straight = slope * slope * xx / LONG;
      // A fall that is nearly straight; where it ends in noise it bends. Rooms ring between a tenth of a second and some seconds.
      if (slope > -0.2 || straight < 0.85 * all || row[r] < -45) continue;
      const seconds = Math.min(3, 60 * HOPS / -slope);
      // The first few count most.
      sure[r] = Math.min(12, sure[r] + 1);
      ring[r] += (seconds - ring[r]) / sure[r];
    }
  }
  room(echo, power) {
    const { calm, loudest, dryness } = this, now = this.past[this.count % (BACK + 1)], then = this.past[(this.count + 1) % (BACK + 1)];
    this.listen(power);
    const least = 10 ** (-24 * echo / 20);
    // Neighbours ring about as long, and some bands are heard falling more often than others.
    for (let r = 0; r < ROOMS; r++) {
      let sum = 0.25, all = 1;
      for (let q = 0; q < ROOMS; q++) { const w = this.sure[q] / (1 + (q - r) ** 2); sum += w * this.ring[q]; all += w; }
      // Falls are steepest where the direct sound has just ended, so a room rings a little longer than they say. Not in the
      // bass, where a wrong guess would thin the voice.
      this.kept[r] = 6 * HOPS * all / (sum * (r < 3 ? 1 : 1.25));
    }
    for (let i = 0; i <= B; i++) {
      const l = Math.max(0, i - 1), h = Math.min(B, i + 1);
      // A ringing room flutters from moment to moment, and only its average falls evenly.
      calm[i] += ((3 * power[i] + 2 * (power[l] + power[h]) + power[Math.max(0, i - 2)] + power[Math.min(B, i + 2)]) / 9 - calm[i]) * 0.5;
      const r = Math.min(ROOMS - 2, Math.floor(roomOf[i])), fall = this.kept[r] + (roomOf[i] - r) * (this.kept[r + 1] - this.kept[r]);
      now[i] = loudest[i] = Math.max(calm[i], loudest[i] * 10 ** -fall);
      if (echo <= 0) { dryness[i] = 1; continue; }
      // dB above what must still be ringing, and how many it would be while a note is held.
      const x = 10 * Math.log10((calm[i] + 1e-12) / (then[i] + 1e-12)) + 10 * fall * BACK, held = 10 * fall * BACK;
      const low = Math.min(3, 0.35 * held), high = Math.min(6, 0.8 * held);
      const open = Math.min(1, Math.max(0, (x - low) / (high - low))), goal = least + (1 - least) * open * open * (3 - 2 * open);
      dryness[i] += (goal - dryness[i]) * (goal > dryness[i] ? 0.8 : 0.5);
    }
  }
  balance(tone, power, active) {
    const { now, average, curve } = this;
    now.fill(0);
    let all = 0;
    for (let i = 1; i <= B; i++) if (i * sampleRate / N > 85) { now[Math.round(toneOf[i])] += power[i]; all += power[i]; }
    // Only while somebody sings, or the noise in the pauses would count.
    if (active && all > 0.0004 * N * N) {
      this.heard++;
      const part = Math.max(1 / this.heard, HOPS / 3);
      for (let j = 0; j < now.length; j++) average[j] += (now[j] / all - average[j]) * part;
    }
    const middle = 10 * Math.log10(average[1] + average[2] + 1e-9) - 3;
    // Nothing for the first moment, then more and more sure of itself.
    const sure = Math.min(1, this.heard * HOPS / 1.5) * tone;
    for (let j = 0; j < now.length; j++) {
      const off = BALANCED[j] - (10 * Math.log10(average[j] + 1e-9) - middle);
      // Small differences are what makes a voice its own. Where next to nothing was recorded, more of it would only be noise.
      const want = off > 25 ? 0 : Math.sign(off) * Math.max(0, Math.abs(off) - 2) * 0.6;
      curve[j] += (Math.min(5, Math.max(-7, want)) * sure - curve[j]) * 0.03;
    }
  }
});`;
defineWorklet('ol-cleaner', processor);

export const voiceCleaner = effect({
  id: 'voice-cleaner', name: 'Voice Cleaner', category: 'dynamics', bandlab: [],
  about: 'Takes noise and room echo out of a voice and balances its tone, all in one.',
  params: [num('amount', 'Amount', 0, 1, 0.7), flag('noise', 'Noise', true), flag('echo', 'Room Echo', true), flag('tone', 'Tone', true)],
  build(g) {
    const node = g.worklet('ol-cleaner');
    const set = (param: string, part: string, most: number) => (at: number) => glide(audioParam(node, param), g.b(part) ? most * g.n('amount') : 0, at);
    const parts = { noise: set('amount', 'noise', 24), echo: set('echo', 'echo', 1), tone: set('tone', 'tone', 1) };
    return {
      input: node, output: node, latency: noiseFrames / g.ctx.sampleRate,
      on: { ...parts, amount: (at) => Object.values(parts).forEach((part) => part(at)) },
    };
  },
});
