/**
 * What can be done to the sound of the Looper while it plays: a filter, a gate, a stutter and a tape stop.
 *
 * All but the tape stop are effects of the studio, turned by the same numbers here and in the automation of recorded
 * tracks. None of them depends on how loud the sound is, so on each track by itself they do what they did to the sum.
 */
import { buildChain } from '../effects/chain.ts';
import { lerp } from '../effects/kit.ts';
import { clamp, newId } from '../model/ops.ts';
import { type AutomationPoint, type Effect, lane, type ParamValue, type Track } from '../model/types.ts';

/** Both from 0 to 1, from the left and from the bottom. */
export interface Point { x: number; y: number }
export const RATES = ['quarterNote', 'eighthNote', 'eighthNoteTriplet', 'sixteenthNote', 'thirtysecondNote'] as const;
export const REPEATS = ['eighthNote', 'sixteenthNote'] as const;
export interface Held {
  filter: Point | null;
  gate: Point | null;
  stutter: typeof REPEATS[number] | null;
  tape: boolean;
}
export const NOTHING: Held = { filter: null, gate: null, stutter: null, tape: false };

/** Half as wide as the place in the middle where the filter is off. */
const OFF = 0.04;
/** What the filter pad does at a point, or null in the middle. Resonance is in dB. */
export function filterAt({ x, y }: Point): { pass: 'low' | 'high'; frequency: number; q: number } | null {
  const away = (Math.abs(x - 0.5) - OFF) / (0.5 - OFF);
  if (away <= 0) return null;
  const [from, to] = x < 0.5 ? [18000, 100] : [20, 8000];
  return { pass: x < 0.5 ? 'low' : 'high', frequency: from * (to / from) ** Math.min(1, away), q: lerp(0, 15, y) };
}
export const gateAt = ({ x, y }: Point): { rate: typeof RATES[number]; depth: number } => (
  { rate: RATES[clamp(Math.floor(x * RATES.length), 0, RATES.length - 1)]!, depth: y }
);

/** In the order the sound goes through them, set so that they do nothing. A note length can't be automated, so each has its own. */
const PARTS: Record<string, { type: string; params: Record<string, ParamValue> }> = {
  mute: { type: 'gain', params: { gain: 0 } },
  ...Object.fromEntries(REPEATS.map((note) => [`repeat ${note}`, {
    type: 'wide-delay', params: { delayUnitSelection: 'delayTimeBeats', delayTimeBeats: note, spread: 0, hpf: 20, lpf: 20000, feedback: 0, dry: 1, wet: 0 },
  }])),
  low: { type: 'filter', params: { filterType: 'lowpass', frequency: 22000, q: 0 } },
  high: { type: 'filter', params: { filterType: 'highpass', frequency: 10, q: 0 } },
  ...Object.fromEntries(RATES.map((note) => [`gate ${note}`, { type: 'chopper', params: { period: note, depth: 0 } }])),
};
type Moves = Record<string, Record<string, number>>;
/** The settings that are different from those in `PARTS`. */
function movesOf({ filter, gate, stutter }: Held): Moves {
  const moves: Moves = {}, f = filter && filterAt(filter), g = gate && gateAt(gate);
  // The delay always listens, so it has the last notes already: from now on nothing new comes in, and it goes round.
  if (stutter) Object.assign(moves, { mute: { gain: -60 }, [`repeat ${stutter}`]: { feedback: 1, dry: 0, wet: 1 } });
  if (f) moves[f.pass] = { frequency: f.frequency, q: f.q };
  if (g) moves[`gate ${g.rate}`] = { depth: g.depth };
  return moves;
}
const mixOf = (moves: Moves): number => (Object.keys(moves).length ? 1 : 0);

// --- Live -----------------------------------------------------------------------------------

/** From wherever it is, without a click, and in the end exactly there. */
function fade(param: AudioParam, value: number, at: number): void {
  param.cancelScheduledValues(at);
  param.setTargetAtTime(value, at, 0.005);
  param.setValueAtTime(value, at + 0.08);
}

/** The way of the sound through the effects. With nothing held it comes out bit for bit. */
export class LooperEffects {
  readonly input: AudioNode;
  readonly output: GainNode;
  readonly bpm: number;
  private readonly ctx: BaseAudioContext;
  private readonly chain;
  /** Where the way past the tape and the one along it part. */
  private readonly fork: GainNode;
  private readonly past: GainNode;
  private tape: { delay: DelayNode; gain: GainNode } | null = null;
  private moves: Moves;

  constructor(ctx: BaseAudioContext, bpm: number, held: Held) {
    this.ctx = ctx;
    this.bpm = bpm;
    this.moves = movesOf(held);
    const effects = Object.entries(PARTS).map(([id, { type, params }]): Effect => ({ id, type, bypass: false, params: { ...params, ...this.moves[id] } }));
    this.chain = buildChain(ctx, effects, mixOf(this.moves), { bpm });
    this.input = this.chain.input;
    this.fork = new GainNode(ctx);
    this.past = new GainNode(ctx);
    this.output = new GainNode(ctx);
    this.chain.output.connect(this.fork).connect(this.past).connect(this.output);
  }

  /** Song second `time` is context second `at`: the gate keeps to the beat. */
  sync(at: number, time: number): void { this.chain.sync(at, time); }

  change(held: Held, at: number): void {
    const was = this.moves, now = this.moves = movesOf(held);
    for (const id of new Set([...Object.keys(was), ...Object.keys(now)])) {
      for (const key of Object.keys(now[id] ?? was[id]!)) {
        const value = now[id]?.[key] ?? PARTS[id]!.params[key]!;
        if (value !== was[id]?.[key]) this.chain.node(id)!.set(key, value, at);
      }
    }
    if (mixOf(now) !== mixOf(was)) this.chain.setMix(mixOf(now), at);
  }

  /** Slow down evenly from `at` on, and stand still `length` seconds later. */
  stop(at: number, length: number): void {
    this.start(at);
    const { ctx } = this, delay = new DelayNode(ctx, { maxDelayTime: length / 2 + 0.1 }), gain = new GainNode(ctx, { gain: 0 });
    // It never needs what came before `at`, so a new one each time will do.
    this.fork.connect(delay).connect(gain).connect(this.output);
    delay.delayTime.setValueAtTime(0, at);
    const points = Math.ceil(length * 250);
    for (let i = 1; i <= points; i++) delay.delayTime.linearRampToValueAtTime((length / 2) * (i / points) ** 2, at + (length * i) / points);
    fade(this.past.gain, 0, at);
    fade(gain.gain, 1, at);
    // A tape that stands still is silent, and not the last sample for ever.
    gain.gain.setTargetAtTime(0, at + Math.max(0.09, length * 0.8), length * 0.04);
    this.tape = { delay, gain };
  }
  /** Back at full speed, where the loops are by then. */
  start(at: number): void {
    const { tape } = this;
    if (!tape) return;
    this.tape = null;
    fade(tape.gain.gain, 0, at);
    fade(this.past.gain, 1, at);
    // Offline time doesn't follow the clock.
    if (!('startRendering' in this.ctx)) setTimeout(() => { this.fork.disconnect(tape.delay); tape.gain.disconnect(); }, (at - this.ctx.currentTime) * 1000 + 200);
  }

  dispose(): void {
    this.output.disconnect();
    this.chain.dispose();
  }
}

// --- Recording ------------------------------------------------------------------------------

/** From `time` on this was held. */
export interface Change { time: number; held: Held }
/** Seconds the whole chain takes to come in on a track, where automation would otherwise jump. */
const COME_IN = 0.01;

/** What was held between two moments as effects of a track, `shift` seconds later. Without any, nothing. */
export function effectsPlayed(changes: readonly Change[], from: number, to: number, shift: number): Partial<Pick<Track, 'effects' | 'automation'>> {
  const before = changes.findLast((c) => c.time <= from);
  const steps = [...(before ? [{ ...before, time: from }] : []), ...changes.filter((c) => c.time > from && c.time < to), { time: to, held: NOTHING }]
    .map(({ time, held }) => ({ time: time + shift, moves: movesOf(held) }));
  const effects: Effect[] = [], automation: Track['automation'] = {};
  for (const [part, { type, params }] of Object.entries(PARTS)) {
    const moved = steps.find((s) => s.moves[part])?.moves[part];
    if (!moved) continue;
    const id = newId();
    effects.push({ id, type, bypass: false, params: { ...params } });
    for (const key of Object.keys(moved)) {
      automation[lane.effect(id, key)] = line(steps.map((s) => ({ time: s.time, value: s.moves[part]?.[key] ?? params[key] as number })), params[key] as number, 0);
    }
  }
  if (!effects.length) return {};
  automation[lane.fxMix] = line(steps.map((s) => ({ time: s.time, value: mixOf(s.moves) })), 0, COME_IN);
  return { effects, automation };
}
/** Stays at each value until the next one, `slope` seconds in between. */
function line(values: AutomationPoint[], rest: number, slope: number): AutomationPoint[] {
  const points: AutomationPoint[] = [];
  let last = rest;
  for (const { time, value } of values) {
    if (value === last) continue;
    const at = Math.max(time, points.at(-1)?.time ?? -Infinity);
    points.push({ time: at, value: last }, { time: at + slope, value });
    last = value;
  }
  return points;
}
