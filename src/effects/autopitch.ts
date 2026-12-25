import type { AutoPitch, ParamValue } from '../model/types.ts';
import type { EffectNode } from './types.ts';
import { buildChain } from './chain.ts';
import { audioParam, glide, Graph, series } from './kit.ts';
import { AUTOPITCH_FRAMES, tuneFrames } from './processors.ts';

export interface AutoPitchNode extends EffectNode {
  update(settings: AutoPitch): void;
}

const clean = (v: number | undefined, fallback: number, from = 0, to = 1) => (Number.isFinite(v) ? Math.min(to, Math.max(from, v!)) : fallback);
const WAYS = ['natural', 'tight', 'gentle'];
const hasVoices = (s: AutoPitch) => !!(s.voices?.length || s.octave || s.formant);
const isPlain = (s: AutoPitch) => !hasVoices(s) && !s.colour?.length;

/** What needs a new node when it changes. Everything else can be updated while it plays. */
export const tuningShape = (s: AutoPitch): string => (isPlain(s) ? '' : JSON.stringify([hasVoices(s), s.colour]));

/**
 * Vocal tuning. Finds the sung pitch, pulls it to the nearest note of the scale, and leaves
 * breaths, consonants and noise exactly as they were. Harmonies, another size of voice and the effects
 * of a character come after that, and only exist where they are asked for. The delay is the same however these
 * are set, bypass included, so nothing shifts in time while you compare.
 */
export function createAutoPitch(ctx: BaseAudioContext, settings: AutoPitch, bpm = 120): AutoPitchNode {
  const g = new Graph(ctx, bpm, {});
  const node = g.worklet('ol-autopitch');
  const plain = isPlain(settings);
  const tuned = AUTOPITCH_FRAMES / ctx.sampleRate;
  // With clocks of its own, because sound gets there later.
  const later = new Graph(ctx, bpm, {});
  const harmony = hasVoices(settings) ? later.worklet('ol-harmony') : null;
  const sung = tuned + (harmony ? tuneFrames(ctx.sampleRate) / ctx.sampleRate : 0);
  const colour = settings.colour?.length ? buildChain(ctx, settings.colour.map((e, i) => ({ id: String(i), bypass: false, ...e })), 1, { bpm }) : null;
  const latency = sung + (colour?.latency ?? 0);
  const input = plain ? node : g.gain(), output = plain ? node : g.gain();
  const wet = g.gain(), dry = g.gain();
  if (!plain) {
    series(input, node, ...(harmony ? [harmony] : []));
    const last = harmony ?? node;
    if (colour) { last.connect(colour.input); colour.output.connect(wet); } else last.connect(wet);
    wet.connect(output);
    series(input, g.delay(latency, latency + 0.1), dry, output);
  }

  const step = (to: AudioWorkletNode, name: string, value: number, at: number) => {
    if (at < 0) audioParam(to, name).value = value;
    else audioParam(to, name).setValueAtTime(value, at);
  };
  // Saved settings may be incomplete; without a scale every note is allowed.
  const maskOf = (now: AutoPitch) => (now.scale ?? []).filter(Number.isFinite).reduce((mask, s) => mask | (1 << (((s % 12) + 12) % 12)), 0) || 4095;
  const tonicOf = (now: AutoPitch) => (Number.isFinite(now.tonic) ? now.tonic : 0);
  const tune = (now: AutoPitch, at: number) => {
    const mix = now.bypass ? 0 : clean(now.mix, 1);
    glide(audioParam(node, 'mix'), plain ? mix : 1, at, 0.0001);
    glide(audioParam(node, 'strength'), clean(now.strength, 0.5), at);
    step(node, 'tonic', tonicOf(now), at);
    step(node, 'scale', maskOf(now), at);
    step(node, 'way', Math.max(0, WAYS.indexOf(now.way ?? '')), at);
    glide(audioParam(node, 'vibrato'), clean(now.vibrato, 0), at);
    if (!plain) { glide(wet.gain, mix, at); glide(dry.gain, 1 - mix, at); }
  };
  const sing = (now: AutoPitch, at: number) => {
    if (!harmony) return;
    const set = (name: string, value: number) => glide(audioParam(harmony, name), value, at);
    const formant = clean(now.formant, 0, -5, 5);
    step(harmony, 'tonic', ((tonicOf(now) % 12) + 12) % 12, at);
    step(harmony, 'scale', maskOf(now), at);
    step(harmony, 'size', 2 ** (formant / 12), at);
    // A voice of another size takes the place of the original, except where there is no pitch to go by.
    set('dry', formant ? 0 : 1);
    step(harmony, 'breath', formant ? 1 : 0, at);
    const { voices = [], octave } = now;
    // Two steps only make a third where a scale has seven notes. See `mode` in voices.ts.
    const steps = maskOf(now).toString(2).replaceAll('0', '').length === 7 ? 0 : 2;
    const parts = [
      { mode: 1, interval: 0, level: formant ? 1 : 0, pan: 0, spread: 0 },
      ...[0, 1].map((i) => ({ mode: steps, interval: 2, level: 0, pan: 0, ...voices[i], spread: 0.3 })),
      { mode: 1, interval: octave?.up ? 12 : -12, level: octave?.level ?? 0, pan: 0, spread: 0 },
    ];
    parts.forEach((v, i) => {
      step(harmony, `mode${i + 1}`, v.mode, at);
      step(harmony, `interval${i + 1}`, clean(v.interval, 0, -12, 12), at);
      set(`level${i + 1}`, clean(v.level, 0));
      set(`pan${i + 1}`, clean(v.pan, 0, -1, 1));
      set(`spread${i + 1}`, v.spread);
    });
  };
  // Each graph takes back its own plans, so each remembers what it was set to.
  const following = (graph: Graph, apply: (now: AutoPitch, at: number) => void) => {
    let now = settings;
    apply(now, -1);
    return (next: (was: AutoPitch) => AutoPitch, at?: number) => graph.plan((from) => {
      const was = now;
      graph.onUndo(() => { now = was; });
      now = next(was);
      apply(now, from);
    }, at);
  };
  const changes = [following(g, tune), following(later, sing)];
  return {
    input,
    output,
    latency,
    update: (next) => changes.forEach((change) => change(() => next)),
    set(key: string, value: ParamValue, at?: number) {
      if (key === 'bypass' || (key in settings && key !== 'scale' && typeof value === 'number')) {
        changes.forEach((change) => change((was) => ({ ...was, [key]: key === 'bypass' ? Boolean(value) : value }), at));
      }
    },
    sync(at, songTime) {
      g.sync(at, songTime);
      if (harmony) later.sync(at + tuned, songTime);
      colour?.sync(at + sung, songTime);
    },
    cancel(at) {
      g.cancel(at);
      later.cancel(at + tuned);
      colour?.cancel(at + sung);
    },
    dispose() {
      g.dispose();
      later.dispose();
      colour?.dispose();
    },
  };
}
