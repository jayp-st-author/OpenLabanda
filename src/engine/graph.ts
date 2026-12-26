/**
 * The mixer: one builder for listening and exporting. See "Signal path of a track" in docs/architecture.md.
 *
 *   clips + instrument -> auto pitch -> effects -+
 *   original render (-> guide) ------------------+-> gate (mute/solo) -> volume -> pan -> mastering -> master -+-> out
 *                                                                    \-> send -> bus effects -> return ^      |
 *   the original app's finished mix, heard instead of the tracks while nothing has changed ------------------+
 *
 * The song's own fade-out comes last, at `out` while playing; a render gets it when it is done, see offline.ts.
 * Where effects in a render have been changed, the guide plays the difference they make on it; see guide.ts.
 * After a change, what that mix has besides our tracks (the rest, see rest.ts) joins them in the mastering step.
 */
import type { EffectEnv, EffectNode } from '../effects/types.ts';
import type { InstrumentDef, InstrumentNode } from '../instruments/types.ts';
import type { AudioRegion, AutomationPoint, AutoPitch, Bus, Chain, Effect, ExactMix, Id, MixRest, Project, Track, TrackKind } from '../model/types.ts';
import { lane } from '../model/types.ts';
import { addedTo, alone, automationAt, clamp, isAudible, isGuided, isOn, mixesAdded, regionEnd, soundOf, straightPoints, usableMix } from '../model/ops.ts';
import { buildChain } from '../effects/chain.ts';
import { createAutoPitch, tuningShape } from '../effects/autopitch.ts';
import { type Hear, isMeasured, measureLeft } from './added.ts';
import { neededAssets } from './audio-store.ts';
import { fallbackInstrument, instrumentById } from '../instruments/registry.ts';
import { endOf, FADE, isPieced, isUncut, isWhole, levelAt, oursOfNote, ownLevel, piecesOf, stillOf } from './kept.ts';
import { createGuide, type GuideNode } from './guide.ts';
import { createMatch, matchOf, type MatchNode } from './match.ts';
import { createMastering, type Kept, type MasteringNode, type Shares } from './mastering.ts';
import { takeOut } from './memory.ts';
import { addVoices, balance, type Piece, type Voice as Plain } from './plain.ts';
import { addClip, addRegionAudio, clipOf, envelope, frameAt, laneValues, needsStretch, regionNotes, struckAt, type AudioSource, type Clip } from './regions.ts';
import { keptParts, restEnd, UNMASTERED } from './rest.ts';
import { covers, forgetStretched, joinSpans, keepSpans, spanOf, spansFor, stretched, type Span } from './stretch.ts';
import { prepareWorklets } from './worklet.ts';

export interface EffectChain {
  input: AudioNode;
  output: AudioNode;
  setMix(v: number, at?: number): void;
  node(effectId: Id): EffectNode | undefined;
  /** Song second `songTime` reaches `input` at context time `at`, for effects that move with the beat. */
  sync?(at: number, songTime: number): void;
  /** Forget changes planned for `at` or later; what has been applied stays. */
  cancel?(at: number): void;
  latency: number;
  dispose(): void;
}

/** The sound-making parts, replaceable in tests. */
export interface GraphDeps {
  buildChain(ctx: BaseAudioContext, effects: Effect[], fxMix: number, env: EffectEnv): EffectChain;
  createAutoPitch(ctx: BaseAudioContext, settings: AutoPitch, bpm?: number): EffectNode & { update(settings: AutoPitch): void; cancel?(at: number): void };
  instrumentById(id: string): InstrumentDef | undefined;
  fallbackInstrument(kind: TrackKind): InstrumentDef;
  /** At least the part of the source that `span` asks for, in its place in the whole. */
  stretched(source: AudioBuffer, span: Span): Promise<Clip>;
}

export const realDeps: GraphDeps = { buildChain, createAutoPitch, instrumentById, fallbackInstrument, stretched };

export interface GraphOptions {
  deps?: GraphDeps;
  /** See `Player.buffer`. */
  buffer?: number;
  /** Build only these tracks. */
  onlyTracks?: Id[];
  /** Apply mastering and the master volume; on unless set to false. */
  includeMaster?: boolean;
  /**
   * For a render, where nothing changes on the way: leave out what can't be heard, and add tracks without
   * effects up right here. That takes a fraction of the time that nodes for each of them do.
   */
  render?: boolean;
  /**
   * For a render in parts, see offline.ts. `only` builds some of the tracks and gives their direct sound and what
   * they send to each bus in channels of their own. `without` builds everything else, for `join` to bring the parts
   * in; its tracks are as late as the parts are.
   */
  part?: { only: ReadonlySet<Id> } | { without: ReadonlySet<Id>; latency: number };
}

export interface Level { peak: number; rms: number }
export interface SpectrumReading { bins: Float32Array; sampleRate: number }

/** Seconds a fader takes to reach a new value, and a restarted track to fade over. */
const GLIDE = 0.015;
const CROSSFADE = 0.005;
/** Seconds to change between the finished mix and the tracks. */
const MIX_FADE = 0.01;
/** How far ahead a live change is placed, so there is time to prepare it. */
const LEAD = 0.03;
/** Step of automation that can't ramp by itself. */
const STEP = 0.01;
/** Browsers process sound in blocks this long; sources starting on one pass their samples unchanged. */
export const QUANTUM = 128;
/**
 * Silent frames every buffer ends with. When a buffer is over, Chromium can repeat the block before its end for
 * the rest of that block and two more, on top of whatever plays next, which clicks. With two whole blocks of
 * silence at the end, wherever in a block that is, all it can repeat is silence. One silent frame is not enough.
 */
export const SILENT_END = 2 * QUANTUM;
const MAX_CHUNK = 10;

const pitchOn = (t: Track): AutoPitch | null => (t.autoPitch && !t.autoPitch.bypass ? t.autoPitch : null);
const lanePoints = (t: Pick<Track, 'automation'>, key: string): AutomationPoint[] | undefined => (t.automation[key]?.length ? straightPoints(key, t.automation[key]) : undefined);

/** Nothing but recorded sound going through the mixer. */
export const isPlain = (t: Track): boolean => !isGuided(t) && (isWhole(t) ? !addedTo(t).some(isOn) : t.kind === 'audio' && !t.effects.length && !pitchOn(t));
/** Sends that do something. Imported songs have many that are turned all the way down. */
export const openSends = (t: Track) => t.sends.filter((s) => s.level > 0 || lanePoints(t, lane.send(s.busId)));

/** The buses a render of these tracks needs. One that is turned down stays silent, because nothing can move it. */
export const heardBuses = ({ buses }: Project, tracks: Track[]): Bus[] => buses.filter((b) => b.returnLevel > 0 && tracks.some((t) => openSends(t).some((s) => s.busId === b.id)));

/** Whether automation moves settings of its effects. */
const hasSteps = (t: Track): boolean => t.effects.some((e) => Object.keys(t.automation).some((k) => k.startsWith(lane.effect(e.id, '')) && lanePoints(t, k)));

/** When the last sound of the song is written, without what effects let ring. */
export function projectEnd(project: Project): number {
  const ends = project.tracks.flatMap((t) => {
    const clips = t.regions.filter((r) => !r.muted).map(regionEnd);
    const length = t.playback === 'exact' && t.exact && project.assets[t.exact.assetId]?.duration;
    if (!length) return clips;
    const render = piecesOf(t).flatMap((x) => (x.shift === null ? [] : Math.min(x.to, length + x.shift)));
    return isUncut(t) ? render : [...render, ...clips];
  });
  return ends.reduce((a, b) => Math.max(a, b), 0);
}

/** How open the song's fade-out is this long before the end. The same straight line as the fades of clips. */
export const fadeLevel = (left: number, seconds: number): number => clamp(left / seconds, 0, 1);

const loadedClip = (audio: AudioSource, id: Id): Clip | undefined => {
  const clip = audio.clip?.(id);
  if (clip) return clip;
  const buffer = audio.get(id);
  return buffer && clipOf(buffer);
};

/** A finished mix that can be played. */
export interface FinishedMix {
  mix: ExactMix;
  clip: Clip;
  /** When it ends on the timeline. */
  end: number;
}

/** The original app's finished mix, if there is one for these options and it is loaded, usable right now or not. */
function finishedMix({ exactMix: mix }: Project, audio: AudioSource, options: Pick<GraphOptions, 'onlyTracks' | 'includeMaster'>): FinishedMix | null {
  // Made with its fader all the way down, it is silent.
  if (!mix || !(mix.masterVolume > 0) || options.onlyTracks || options.includeMaster === false) return null;
  const clip = loadedClip(audio, mix.assetId);
  return clip ? { mix, clip, end: clip.length / clip.sampleRate - mix.delay } : null;
}

/** The finished mix when that is what you hear, or null when you hear the tracks. */
export const heardMix = (...args: Parameters<typeof finishedMix>): FinishedMix | null => (usableMix(args[0]) ? finishedMix(...args) : null);

function glide(param: AudioParam, value: number, now: number, seconds = GLIDE): void {
  param.cancelScheduledValues(now);
  param.setValueAtTime(param.value, now);
  param.linearRampToValueAtTime(value, now + seconds);
}

/** Stay until what comes instead can be heard, then fade out. */
function leave(param: AudioParam, now: number): void {
  const level = param.value;
  param.cancelScheduledValues(now);
  param.setValueAtTime(level, now);
  param.setValueAtTime(level, now + LEAD);
  param.linearRampToValueAtTime(0, now + LEAD + CROSSFADE);
}
/** Milliseconds after which anything that left is silent and can be taken apart. */
const GONE = 100;

/** Milliseconds after which a meter that nobody reads is taken out. */
const UNWATCHED = 2000;

/** Analysers nobody needs just now. Browsers keep half a megabyte for every one ever made until the context is closed, so they are used again. */
const spareTaps = new WeakMap<BaseAudioContext, AnalyserNode[]>();
const giveBack = (tap: AnalyserNode): void => {
  const spare = spareTaps.get(tap.context);
  if (spare) spare.push(tap); else spareTaps.set(tap.context, [tap]);
};

class Meter {
  private readonly split: ChannelSplitterNode | null = null;
  private readonly from: AudioNode[];
  private readonly taps: AnalyserNode[];
  private readonly data = new Float32Array(2048);
  private asked = performance.now();
  /** Until then the analysers still have sound from where they were before. */
  private readonly old: number;

  /** Reads one stereo node, or a node for each side. */
  constructor(...from: AudioNode[]) {
    this.from = from;
    const { context } = from[0]!;
    if (from.length === 1) from[0]!.connect(this.split = context.createChannelSplitter(2));
    this.old = spareTaps.get(context)?.length ? context.currentTime + (this.data.length + 256) / context.sampleRate : -1;
    this.taps = [0, 1].map((c) => {
      const tap = spareTaps.get(context)?.pop() ?? context.createAnalyser();
      tap.fftSize = this.data.length;
      if (this.split) this.split.connect(tap, c); else from[c]!.connect(tap);
      return tap;
    });
  }

  get unwatched(): boolean { return performance.now() - this.asked > UNWATCHED; }

  drop(): void {
    this.from.forEach((node, c) => node.disconnect(this.split ?? this.taps[c]!));
    this.split?.disconnect();
    this.taps.forEach(giveBack);
  }

  /** The louder side of the last 46 ms. */
  read(): Level {
    this.asked = performance.now();
    const level = { peak: 0, rms: 0 };
    if (this.taps[0]!.context.currentTime < this.old) return level;
    for (const tap of this.taps) {
      tap.getFloatTimeDomainData(this.data);
      let sum = 0;
      for (const v of this.data) {
        level.peak = Math.max(level.peak, Math.abs(v));
        sum += v * v;
      }
      level.rms = Math.max(level.rms, Math.sqrt(sum / this.data.length));
    }
    return level;
  }
}

/** Live frequency picture for one effect's output. Held only while a visible EQ card asks for it. */
class SpectrumTap {
  readonly ownerId: Id;
  readonly effectId: Id;
  private source: AudioNode | null = null;
  private tap: AnalyserNode | null = null;
  private readonly bins = new Float32Array(1024);

  constructor(ownerId: Id, effectId: Id) {
    this.ownerId = ownerId;
    this.effectId = effectId;
  }

  attach(source: AudioNode | null): void {
    if (source === this.source) return;
    if (this.source && this.tap) try { this.source.disconnect(this.tap); } catch {}
    this.source = source;
    if (!source) return;
    if (!this.tap) {
      this.tap = source.context.createAnalyser();
      this.tap.fftSize = this.bins.length * 2;
      this.tap.smoothingTimeConstant = 0.8;
      this.tap.minDecibels = -90;
      this.tap.maxDecibels = 0;
    }
    source.connect(this.tap);
  }

  read(): SpectrumReading | null {
    if (!this.tap || !this.source) return null;
    this.tap.getFloatFrequencyData(this.bins);
    return { bins: this.bins, sampleRate: this.tap.context.sampleRate };
  }

  drop(): void {
    if (this.source && this.tap) try { this.source.disconnect(this.tap); } catch {}
    this.source = null;
    this.tap = null;
  }
}

/** One track's part of the mixer. As few nodes as possible, because each one costs time in every track. */
class Strip {
  readonly input: GainNode;
  readonly gate: GainNode;
  readonly fader: GainNode;
  readonly sends = new Map<Id, { node: GainNode; bus: BusStrip }>();
  private meter: Meter | null = null;
  readonly shape: string;
  /**
   * Effects that are in the original app's render, and those that it goes through as well. `after` is how many seconds later
   * sound gets there than to `input`. The ones with `was` are set as in the render, for a changed one to be compared with.
   */
  readonly chains: { chain: EffectChain; after: number; was?: Chain }[] = [];
  /** The one that has the wet/dry mix. */
  private mixing: EffectChain | null = null;
  private readonly matches: MatchNode[] = [];
  autoPitch: ReturnType<GraphDeps['createAutoPitch']> | null = null;
  instrument: InstrumentNode | null = null;
  /** Only where the original render is heard in some places: closes our own sound there. */
  own: GainNode | null = null;
  /** How many seconds later than to `input` sound gets there. */
  ownAfter = 0;
  /** Where the original render comes in. */
  render: AudioNode;
  /** The same for that. */
  renderAfter = 0;
  /** Plays what a change to the effects in the render does to it. */
  private guide: GuideNode | null = null;
  /** Behind that, and before the effects added since. */
  private late: AudioNode | null = null;
  /** Then keys played by hand need an instrument that doesn't go through that. */
  private keys: InstrumentNode | null = null;
  /** Only tracks that pan get these: even centred, they can alter the last bits of the sound. */
  private sides: { split: ChannelSplitterNode; levels: [GainNode, GainNode]; join: ChannelMergerNode } | null = null;
  /** Only when pan is automated: its `pan` sets the balance; the sound itself doesn't go through it. */
  panner: StereoPannerNode | null = null;
  private panSource: ConstantSourceNode | null = null;
  /** Only where the wet/dry mix is automated. */
  readonly wetDry: { wet: GainNode; dry: GainNode; /** Seconds, as in `chains`. */ after: number; was?: Chain }[] = [];
  /** Whether the gate is open, or opening. */
  open: boolean;
  /** Samples the instrument needs that weren't loaded when it was built. */
  missing: Id[] = [];
  latency = 0;
  private disposed = false;
  readonly graph: Graph;
  track: Track;

  constructor(graph: Graph, track: Track) {
    this.graph = graph;
    this.track = track;
    this.shape = Strip.shapeOf(track, graph.project);
    const { ctx, deps } = graph;
    // Always two channels, so the panner treats a mono recording like the stereo file it may have been.
    const stereo = { channelCount: 2, channelCountMode: 'explicit' } as const;
    this.open = graph.audible(track);
    this.gate = new GainNode(ctx, { ...stereo, gain: this.open ? 1 : 0 });
    this.input = isPlain(track) ? this.gate : new GainNode(ctx, stereo);
    this.render = this.gate;
    this.fader = new GainNode(ctx, { ...stereo, gain: this.start(lane.volume, track.volume) });

    let last: AudioNode = this.input;
    const added = addedTo(track);
    const through = (effects: Effect[], mixes: boolean, was?: Chain) => {
      if (!effects.length) return;
      const from = was ?? track;
      const mix = mixes && lanePoints(from, lane.fxMix);
      const chain = deps.buildChain(ctx, effects, mix || !mixes ? 1 : from.fxMix, { bpm: graph.project.bpm });
      this.chains.push({ chain, after: this.latency, was });
      if (mixes && !was) this.mixing = chain;
      const before = last;
      last.connect(chain.input);
      last = chain.output;
      this.latency += chain.latency;
      if (mix) last = this.blend(before, last, chain.latency, was);
    };
    const matched = () => {
      const match = last !== this.gate && this.match();
      if (match) last = (last.connect(match.input), match.output);
    };
    /** Closes our own sound where the original render is heard. */
    const heard = () => {
      this.ownAfter = this.latency;
      return this.own = new GainNode(ctx, { ...stereo, gain: ownLevel(track)[0]!.value });
    };
    if (!isWhole(track)) {
      const settings = pitchOn(track);
      if (settings) {
        this.autoPitch = deps.createAutoPitch(ctx, settings, graph.project.bpm);
        last.connect(this.autoPitch.input);
        last = this.autoPitch.output;
        this.latency += this.autoPitch.latency;
      }
      if (track.kind !== 'audio') this.instrument = this.newInstrument(this.input);
      const inside = added.length ? track.effects.filter((e) => !added.includes(e)) : track.effects;
      const mixes = !mixesAdded(track);
      if (isGuided(track)) {
        const was = track.exact!.was!;
        // Up to the first difference both ways are one. Not while listening, where any knob may be turned next.
        let same = 0;
        if (graph.options.render && [was, track].every((c) => c.fxMix === 1 && !lanePoints(c, lane.fxMix))) {
          while (same < inside.length && inside[same]!.id === was.effects[same]?.id && soundOf(was, inside[same]!) === soundOf(track, inside[same]!)) same++;
        }
        through(inside.slice(0, same), false);
        const [dry, before] = [last, this.latency];
        through(was.effects.slice(same), true, was);
        matched();
        const [then, thenAfter] = [last, this.latency];
        [last, this.latency] = [dry, before];
        through(inside.slice(same), mixes);
        matched();
        const now = last;
        heard();
        // All meet at the latest of them. The render only comes in then.
        this.renderAfter = Math.max(thenAfter, this.ownAfter);
        this.guide = createGuide(ctx, [0, this.renderAfter - thenAfter, this.renderAfter - this.ownAfter, this.renderAfter - this.ownAfter]);
        this.render = this.guide.node;
        then.connect(this.guide.node, 0, 1);
        now.connect(this.guide.node, 0, 2);
        now.connect(this.own!).connect(this.guide.node, 0, 3);
        this.latency = this.renderAfter + this.guide.latency;
        last = this.late = this.guide.node.connect(new GainNode(ctx, stereo));
      } else {
        through(inside, mixes);
        matched();
        // Without anything on the way to the gate, `mix` does it.
        if (isPieced(track) && last !== this.gate) last = last.connect(heard());
      }
    }
    if (!this.guide) this.renderAfter = this.latency;
    if (added.some(isOn)) {
      if (this.own && !this.guide) this.render = last = last.connect(new GainNode(ctx, stereo));
      through(added, mixesAdded(track));
    }
    if (last !== this.gate) last.connect(this.gate);
    this.gate.connect(this.fader).connect(graph.dry);
    if (lanePoints(track, lane.pan)) this.movePan(this.start(lane.pan, 0));
    else if (track.pan !== 0) this.balanced(track.pan);
    this.setSends(false);
  }

  /** Our own sound at the loudness and tone of the original render, as far as that is known. */
  private match(): MatchNode | null {
    const gains = matchOf(this.track);
    if (!gains) return null;
    const match = createMatch(this.graph.ctx, gains);
    this.matches.push(match);
    return match;
  }

  /** The chain glides to a new wet/dry mix; automation has to follow its line exactly, so it gets its own faders. */
  private blend(dry: AudioNode, wet: AudioNode, latency: number, was?: Chain): AudioNode {
    const { ctx } = this.graph;
    const value = automationAt(lanePoints(was ?? this.track, lane.fxMix)!, 0)!;
    const mix = { wet: new GainNode(ctx, { gain: value }), dry: new GainNode(ctx, { gain: 1 - value }), after: this.latency, was };
    this.wetDry.push(mix);
    const sum = wet.connect(mix.wet).connect(new GainNode(ctx));
    const wait = latency > 0 ? dry.connect(new DelayNode(ctx, { delayTime: latency, maxDelayTime: latency + 0.01 })) : dry;
    wait.connect(mix.dry).connect(sum);
    return sum;
  }

  /** What needs new nodes when it changes. Everything else can be adjusted while playing. */
  static shapeOf(t: Track, p: Project): string {
    const instrument = t.kind === 'audio' ? null : [t.instrument?.id, t.instrument?.pads?.map(({ color: _, ...pad }) => pad)];
    const kinds = (effects: Effect[]) => effects.map((e) => [e.id, e.type, e.bypass]);
    const added = addedTo(t), tuning = pitchOn(t);
    const effects = [kinds(added.some(isOn) ? added : []), !!lanePoints(t, lane.fxMix)];
    if (isWhole(t)) return JSON.stringify(['exact', t.exact!.assetId, instrument, ...(isPlain(t) ? [] : [p.bpm, effects])]);
    return JSON.stringify([isPieced(t) && t.exact!.assetId, isGuided(t), matchOf(t), p.bpm, t.kind, instrument, tuning && tuningShape(tuning), kinds(t.effects), effects]);
  }

  /** Seconds it is held back so that all tracks come out together. */
  get wait(): number { return this.graph.trackLatency - this.latency; }
  /** The running effect as it is set now, or undefined when it is off, unknown or in the original render. */
  effect(id: Id): EffectNode | undefined {
    for (const { chain, was } of this.chains) {
      const node = was ? undefined : chain.node(id);
      if (node) return node;
    }
    return undefined;
  }

  /** Tell the instrument and the effects that timeline second `time` begins at context time `at`. */
  sync(at: number, time: number, unlessBefore = -Infinity): void {
    if (at + this.wait > unlessBefore) {
      this.instrument?.sync(at + this.wait, time);
      this.autoPitch?.sync?.(at + this.wait, time);
    }
    if (at + this.wait + this.renderAfter > unlessBefore) this.guide?.sync(at + this.wait + this.renderAfter, time);
    for (const { chain, after } of this.chains) if (at + this.wait + after > unlessBefore) chain.sync?.(at + this.wait + after, time);
  }

  /** Forget what the effects were told about sound that plays from context time `at` on. */
  cancel(at: number): void {
    this.autoPitch?.cancel?.(at + this.wait);
    this.guide?.cancel(at + this.wait + this.renderAfter);
    for (const { chain, after } of this.chains) chain.cancel?.(at + this.wait + after);
  }

  private start(key: string, value: number): number {
    return automationAt(lanePoints(this.track, key) ?? [], 0) ?? value;
  }

  /** Play a key by hand. A track that plays its original render only gets an instrument when this asks for it. */
  keyDown(pitch: number, velocity: number, at = this.graph.ctx.currentTime, duration: number | null = null): ((at: number) => void) | null {
    if (this.track.kind === 'audio') return null;
    const create = (into: AudioNode) => {
      const match = this.match();
      match?.output.connect(into);
      return this.newInstrument(match?.input ?? into);
    };
    const instrument = this.own ? this.keys ??= create(this.late ?? this.render) : this.instrument ??= create(this.input);
    return instrument.play(pitch, velocity, at, duration);
  }

  /** How long after a moment of the song is scheduled a key has to go down to be heard with it. */
  get keyWait(): number { return this.wait + (this.own ? this.renderAfter + (this.guide?.latency ?? 0) : 0); }

  bend(semitones: number): void {
    (this.own ? this.keys : this.instrument)?.set('bend', semitones);
  }

  private newInstrument(into: AudioNode): InstrumentNode {
    const { ctx, deps, project, audio } = this.graph;
    const ref = this.track.instrument;
    const def = (ref && deps.instrumentById(ref.id)) ?? deps.fallbackInstrument(this.track.kind);
    const instrument = def.create(ctx, ref?.params ?? {}, {
      bpm: project.bpm, pads: ref?.pads ?? [], getAudio: (id) => audio.get(id),
    });
    this.missing = (ref?.pads ?? []).map((p) => p.assetId).filter((id) => !audio.get(id));
    instrument.output.connect(into);
    return instrument;
  }

  /** The two gains that make the balance, put in when the track first pans. */
  private balanced(pan: number): [GainNode, GainNode] {
    if (this.sides) return this.sides.levels;
    const { ctx, dry } = this.graph;
    const [left, right] = balance(pan);
    const levels: [GainNode, GainNode] = [new GainNode(ctx, { gain: left }), new GainNode(ctx, { gain: right })];
    const split = new ChannelSplitterNode(ctx, { numberOfOutputs: 2 });
    const join = new ChannelMergerNode(ctx, { numberOfInputs: 2 });
    this.meter?.drop();
    this.meter = null;
    this.fader.disconnect(dry);
    this.fader.connect(split);
    levels.forEach((level, side) => split.connect(level, side).connect(join, 0, side));
    join.connect(dry);
    this.sides = { split, levels, join };
    return levels;
  }

  /**
   * Let automation move the pan. Two gains can't follow the curve between its points, but panning a constant
   * gives it, sample by sample, to drive them. `at` is when it takes over from a pan that stands still.
   */
  private movePan(pan: number, at?: number): void {
    if (this.panner) return;
    const { ctx } = this.graph;
    const levels = this.balanced(pan);
    this.panner = new StereoPannerNode(ctx, { pan });
    this.panSource = new ConstantSourceNode(ctx, { offset: Math.SQRT2 });
    const curve = new ChannelSplitterNode(ctx, { numberOfOutputs: 2 });
    this.panSource.connect(this.panner).connect(curve);
    levels.forEach(({ gain }, side) => {
      if (at === undefined) gain.value = 0;
      else {
        glide(gain, balance(pan)[side]!, ctx.currentTime, at - ctx.currentTime);
        gain.setValueAtTime(0, at);
      }
      curve.connect(gain, side);
    });
    this.panSource.start(at);
  }

  private setPan(pan: number, now: number): void {
    if (this.panner) glide(this.panner.pan, pan, now);
    else this.balanced(0).forEach(({ gain }, side) => glide(gain, balance(pan)[side]!, now));
  }

  level(): Level {
    this.meter ??= new Meter(...(this.sides?.levels ?? [this.fader]));
    return this.meter.read();
  }

  /** Meters cost time in every block of sound, so only those that are looked at stay. */
  restMeter(): void {
    if (!this.meter?.unwatched) return;
    this.meter.drop();
    this.meter = null;
  }

  /** Match the sends to the track and to the buses there are. New ones fade in when `live`. */
  setSends(live = true): void {
    const wanted = new Map(openSends(this.track).map((s) => [s.busId, s.level]));
    for (const [id, { node, bus }] of this.sends) {
      const there = this.graph.buses.get(id) === bus;
      if (there && wanted.has(id)) continue;
      this.sends.delete(id);
      // A bus that is leaving fades out by itself, and needs its sound until then.
      if (there) glide(node.gain, 0, this.graph.ctx.currentTime, CROSSFADE);
      setTimeout(() => {
        node.disconnect();
        if (!this.disposed) this.fader.disconnect(node);
      }, GONE);
    }
    for (const [id, level] of wanted) {
      const bus = this.graph.buses.get(id);
      if (!bus || this.sends.has(id)) continue;
      const node = new GainNode(this.graph.ctx, { gain: live ? 0 : this.start(lane.send(id), level) });
      if (live) glide(node.gain, this.start(lane.send(id), level), this.graph.ctx.currentTime);
      this.fader.connect(node).connect(bus.input);
      this.sends.set(id, { node, bus });
    }
  }

  /** Apply a change that keeps the shape. */
  update(next: Track, now: number): void {
    const old = this.track;
    this.track = next;
    const free = (key: string) => !lanePoints(next, key);
    const freed = (key: string) => free(key) && !!lanePoints(old, key);

    if (free(lane.volume) && (next.volume !== old.volume || freed(lane.volume))) glide(this.fader.gain, next.volume, now);
    if (lanePoints(next, lane.pan)) this.movePan(old.pan, now + this.graph.lead);
    else if (next.pan !== old.pan || freed(lane.pan)) this.setPan(next.pan, now);
    if (next.sends !== old.sends || next.automation !== old.automation) {
      this.setSends();
      for (const s of next.sends) {
        const node = this.sends.get(s.busId)?.node;
        const before = old.sends.find((x) => x.busId === s.busId);
        if (node && before && free(lane.send(s.busId)) && (s.level !== before.level || freed(lane.send(s.busId)))) glide(node.gain, s.level, now);
      }
    }

    if (this.chains.length) {
      if (hasSteps(old) && (next.effects !== old.effects || next.automation !== old.automation)) {
        // Planned steps know nothing of the new settings. Those of a lane that is gone must not outlast it;
        // others go on until the new ones begin, or a lane would stand still while a knob is turned.
        const gone = next.effects.some((e) => Object.keys(e.params).some((key) => freed(lane.effect(e.id, key))));
        if (gone) for (const { chain } of this.chains) chain.cancel?.(now);
        else this.cancel(now + this.graph.lead);
      }
      if (next.fxMix !== old.fxMix) if (free(lane.fxMix)) this.mixing?.setMix(next.fxMix);
      for (const e of next.effects) {
        const node = this.effect(e.id);
        // Those that are only in the render may come and go.
        const before = old.effects.find((x) => x.id === e.id)?.params;
        for (const [key, value] of node ? Object.entries(e.params) : []) {
          const id = lane.effect(e.id, key);
          if (free(id) && (value !== before?.[key] || freed(id))) node!.set(key, value);
        }
      }
    }
    const settings = pitchOn(next);
    if (settings && settings !== old.autoPitch) this.autoPitch?.update(settings);
    if (this.instrument && next.instrument && next.instrument.params !== old.instrument?.params) {
      const { params } = next.instrument, was = old.instrument?.params ?? {};
      // One that is gone goes back to its usual value.
      for (const key of new Set([...Object.keys(was), ...Object.keys(params)])) {
        if (params[key] !== was[key]) this.instrument.set(key, params[key]);
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.instrument?.dispose();
    this.keys?.dispose();
    this.autoPitch?.dispose();
    this.guide?.dispose();
    for (const part of [...this.chains.map((c) => c.chain), ...this.matches]) part.dispose();
    this.panSource?.stop();
    this.meter?.drop();
    for (const node of [this.input, this.own, this.render, this.late, this.gate, this.fader, this.sides?.split, ...(this.sides?.levels ?? []), this.sides?.join, this.panSource, this.panner, ...[...this.sends.values()].map((s) => s.node)]) node?.disconnect();
  }

  retire(now: number): void {
    leave(this.gate.gain, now);
    setTimeout(() => this.dispose(), GONE);
  }
}

class BusStrip {
  readonly input: GainNode;
  readonly output: GainNode;
  readonly chain: EffectChain | null;
  bus: Bus;

  /** With `now`, it fades in where a bus that leaves at that moment fades out. */
  constructor(graph: Graph, bus: Bus, now?: number) {
    this.bus = bus;
    this.input = new GainNode(graph.ctx, { channelCount: 2, channelCountMode: 'explicit' });
    this.output = new GainNode(graph.ctx, { gain: bus.returnLevel });
    this.chain = bus.effects.length ? graph.deps.buildChain(graph.ctx, bus.effects, 1, { bpm: graph.project.bpm }) : null;
    if (this.chain) {
      this.input.connect(this.chain.input);
      this.chain.output.connect(this.output);
    } else this.input.connect(this.output);
    if (now === undefined) return;
    this.output.gain.setValueAtTime(0, now);
    this.output.gain.setValueAtTime(0, now + LEAD);
    this.output.gain.linearRampToValueAtTime(bus.returnLevel, now + LEAD + CROSSFADE);
  }

  static shapeOf = (b: Bus, p: Project): string => JSON.stringify([p.bpm, b.effects.map((e) => [e.id, e.type, e.bypass])]);

  update(next: Bus, now: number): void {
    if (next.returnLevel !== this.bus.returnLevel) glide(this.output.gain, next.returnLevel, now);
    next.effects.forEach((e, i) => {
      for (const [key, value] of Object.entries(e.params)) {
        if (value !== this.bus.effects[i]!.params[key]) this.chain?.node(e.id)?.set(key, value);
      }
    });
    this.bus = next;
  }

  retire(now: number): void {
    leave(this.output.gain, now);
    setTimeout(() => this.dispose(), GONE);
  }

  dispose(): void {
    this.chain?.dispose();
    this.input.disconnect();
    this.output.disconnect();
  }
}

const silence = (channels: number, frames: number) => Array.from({ length: channels }, () => new Float32Array(frames));

export class Graph {
  readonly ctx: BaseAudioContext;
  readonly deps: GraphDeps;
  /** Seconds ahead at which a change begins, so that the context hasn't passed it by the time all of it is planned. */
  readonly lead: number;
  readonly options: GraphOptions;
  readonly audio: AudioSource;
  readonly dry: GainNode;
  /** Where tracks and buses meet. */
  private readonly sum: GainNode;
  /** From there on, through mastering if the song has any. */
  private route: { mastering: MasteringNode | null; gate: GainNode; shares: Shares | null };
  /** The rest arrives here: left, right and the frame of the song. */
  readonly restInput: GainNode;
  /** What of an imported song's finished mix our tracks lack, once it is loaded. */
  rest: { rest: MixRest; clip: Clip; shares: Shares } | null = null;
  private restKey = '';
  private listening = false;
  private restUntil = 0;
  private disposed = false;
  /** Open while the tracks are what you hear. */
  private readonly live: GainNode;
  readonly master: GainNode;
  /** The finished mix ends up here. It has the master volume built in, so it reaches `out` untouched. */
  readonly finished: GainNode;
  private readonly out: GainNode;
  /** What `out` does: `level`, until it fades out over the `seconds` before context time `end`. */
  private fade = { level: 1, end: Infinity, seconds: 1 };
  /** The finished mix that runs along, heard or not, and what its timing depends on. */
  playable: FinishedMix | null = null;
  private playableKey = '';
  /** Whether the song is just as that mix has it, whatever is heard. */
  private fits = false;
  private finishedLevel = 0;
  private liveLevel = 1;
  /** Called when `mixHeard` changes. */
  onMixHeard: (() => void) | null = null;
  readonly strips = new Map<Id, Strip>();
  readonly buses = new Map<Id, BusStrip>();
  /** Tracks of a render that need no strip, because `Run` adds them up. */
  readonly plain: Track[] = [];
  /** Runs that may still have something to play. */
  readonly runs = new Set<Run>();
  /** What tracks tried to play that isn't loaded or stretched yet. */
  readonly starved = new Map<Id, Set<AudioRegion | 'exact'>>();
  project: Project;
  /** Seconds between when something is scheduled and when it is heard, the same for every track. */
  latency = 0;
  /** The part of `latency` that comes from track effects. */
  trackLatency = 0;
  private busLatency = 0;
  /** Seconds after which tracks and buses reach mastering. */
  get restWait(): number { return this.trackLatency + this.busLatency; }
  /** How the direct sound and each bus reach `sum`: held back by `wait` seconds. */
  private readonly routes = new Map<AudioNode, { wait: number; delay: DelayNode | null }>();
  private masterMeter: Meter | null = null;
  private readonly spectra = new Set<SpectrumTap>();
  private copies = new Map<AudioBuffer, { span: Span; clip: Clip }[]>();
  private tracksFirst = false;
  private held = new Map<string, (at: number) => void>();

  constructor(ctx: BaseAudioContext, project: Project, audio: AudioSource, options: GraphOptions = {}) {
    this.ctx = ctx;
    this.project = project;
    this.audio = audio;
    this.options = options;
    this.deps = options.deps ?? realDeps;
    this.lead = LEAD + (options.buffer ?? 0);
    this.dry = new GainNode(ctx);
    this.sum = new GainNode(ctx);
    this.live = new GainNode(ctx);
    this.master = new GainNode(ctx, { gain: this.masterLevel() });
    this.finished = new GainNode(ctx, { gain: 0 });
    this.out = new GainNode(ctx);
    this.restInput = new GainNode(ctx, { channelCount: 3, channelCountMode: 'explicit', channelInterpretation: 'discrete' });
    this.live.connect(this.master).connect(this.out);
    this.finished.connect(this.out);
    this.findRest();
    this.route = this.openRoute(1);
    const only = options.part && 'only' in options.part ? options.part.only : null;
    const without = options.part && 'without' in options.part ? options.part.without : null;
    const heard = this.tracks();
    const tracks = only ? heard.filter((t) => only.has(t.id)) : heard;
    // The effects of a bus work on all it gets together, so a part leaves them out.
    for (const b of options.render ? heardBuses(project, tracks) : project.buses) this.buses.set(b.id, new BusStrip(this, only ? { ...b, effects: [] } : b));
    if (only) this.separate();
    else this.out.connect(ctx.destination);
    for (const t of tracks) {
      if (without?.has(t.id)) continue;
      if (options.render && isPlain(t)) this.plain.push(t);
      else this.strips.set(t.id, new Strip(this, t));
    }
    this.align();
    this.chooseMix(false);
    this.joinRest();
  }

  /** Put out the direct sound and what each bus gets, two channels each, instead of a mix. */
  private separate(): void {
    const { ctx, dry, buses } = this;
    const all = new ChannelMergerNode(ctx, { numberOfInputs: 2 * (1 + buses.size) });
    [dry, ...[...buses.values()].map((b) => b.input)].forEach((from, i) => {
      const split = new ChannelSplitterNode(ctx, { numberOfOutputs: 2 });
      from.connect(split);
      for (const c of [0, 1]) split.connect(all, c, i * 2 + c);
    });
    all.connect(ctx.destination);
  }

  /** Bring in what a part put out, whose buses were these. Both contexts start at the same moment of the song. */
  join(sound: AudioBuffer, buses: Id[]): void {
    const { ctx } = this;
    const source = new AudioBufferSourceNode(ctx, { buffer: sound });
    const split = new ChannelSplitterNode(ctx, { numberOfOutputs: sound.numberOfChannels });
    source.connect(split);
    // Renders in workers bring in one piece after another.
    source.onended = () => split.disconnect();
    [this.dry, ...buses.map((id) => this.buses.get(id)!.input)].forEach((into, i) => {
      const pair = new ChannelMergerNode(ctx, { numberOfInputs: 2 });
      for (const c of [0, 1]) split.connect(pair, i * 2 + c, c);
      pair.connect(into);
    });
    source.start();
  }

  private masterLevel = (): number => (this.options.includeMaster === false ? 1 : this.project.masterVolume);
  /** Some tracks of a render in parts. What needs the whole mix is left to the last pass. */
  private get isPart(): boolean { return !!this.options.part && 'only' in this.options.part; }
  private mastering = (p: Project) => (this.options.includeMaster === false || this.isPart ? null : p.mastering ?? (this.rest || this.restComes(p) ? UNMASTERED : null));
  /** The step that joins the rest delays the sound. While playing it is there from the start, or the song would jump when the rest arrives. */
  private restComes = ({ exactMix }: Project): boolean => !this.options.render && !!exactMix?.untouched && exactMix.rest !== null;

  private findRest(): void {
    const { audio, options, project: { exactMix } } = this;
    const rest = options.onlyTracks || options.includeMaster === false || this.isPart ? null : exactMix?.rest;
    const shares = rest && audio.shares?.(rest.assetId);
    const clip = shares && loadedClip(audio, rest.assetId);
    if (!clip) this.rest = null;
    else if (this.rest?.clip !== clip || this.rest.rest !== rest) this.rest = { rest, clip, shares };
  }

  /** Keep the rest running in time with the tracks, and tell the mastering step how much of it still belongs to the song. */
  private joinRest(): void {
    const { rest, ctx } = this;
    const key = rest ? `${rest.rest.assetId} ${this.restWait}` : '';
    if (key !== this.restKey) for (const run of this.runs) run.restartRest(ctx.currentTime + this.lead);
    this.restKey = key;
    this.keepRest();
    if (rest) void this.listen();
  }

  private keptOfRest(): Kept | null {
    const { rest, project } = this;
    return rest && keptParts(project, rest.rest, rest.shares, rest.clip.sampleRate);
  }

  private keepRest(): void {
    const { rest } = this;
    const kept = this.keptOfRest();
    this.restUntil = rest ? restEnd(kept, rest.shares, rest.clip) : 0;
    if (rest) this.route.mastering?.keep(kept);
  }

  /** Measure how much of the original render added and changed effects leave, for the rest to go by. */
  private async listen(): Promise<void> {
    const next = () => (this.disposed ? undefined : this.tracks().find((t) => (
      !isMeasured(t, this.project.bpm) && neededAssets(alone(this.project, t)).every((id) => this.clip(id))
    )));
    // A render has it done before; see renderProject.
    if (this.listening || this.options.render || !next()) return;
    this.listening = true;
    // While a knob is turned, only where it stops matters.
    await new Promise((done) => { setTimeout(done, 200); });
    for (let t = next(); t; t = next()) {
      await measureLeft(this.project, t, this.clip(t.exact!.assetId)!, hearing(this.audio, this.deps));
      if (!this.disposed) this.keepRest();
    }
    this.listening = false;
  }

  private openRoute(level: number): Graph['route'] {
    const settings = this.mastering(this.project);
    const gate = new GainNode(this.ctx, { gain: level });
    const shares = this.rest?.shares ?? null;
    const mastering = settings && createMastering(this.ctx, settings, shares, this.keptOfRest());
    if (mastering) {
      this.sum.connect(mastering.input);
      this.restInput.connect(mastering.input, 0, 1);
      mastering.output.connect(gate);
    } else this.sum.connect(gate);
    gate.connect(this.live);
    return { mastering, gate, shares };
  }

  /** The rest between two timeline frames, with the frames themselves as a third channel. */
  restBetween(from: number, to: number): Float32Array<ArrayBuffer>[] | null {
    const { rest } = this;
    const sound = rest && this.whole(rest.clip, 0, from, to);
    if (!sound) return null;
    for (const data of sound) for (let i = 0; i < data.length; i++) data[i]! *= rest.rest.gain;
    return [sound[0]!, sound[1] ?? sound[0]!, new Float32Array(to - from).map((_, i) => from + i)];
  }

  /** Put mastering in or take it out. The old way stays open until sound has come through the new one. */
  private reroute(now: number): void {
    const { mastering, gate } = this.route;
    this.route = this.openRoute(0);
    // On a busy computer a new mastering step begins a little later than it was asked to.
    const ready = now + (this.route.mastering ? this.route.mastering.latency + this.lead : 0);
    const level = gate.gain.value;
    gate.gain.cancelScheduledValues(now);
    for (const [param, from, to] of [[gate.gain, level, 0], [this.route.gate.gain, 0, 1]] as const) {
      param.setValueAtTime(from, now);
      param.setValueAtTime(from, ready);
      param.linearRampToValueAtTime(to, ready + MIX_FADE);
    }
    setTimeout(() => {
      // Taking the whole mixer apart has undone these already.
      if (!this.disposed) {
        this.sum.disconnect(mastering?.input ?? gate);
        if (mastering) this.restInput.disconnect(mastering.input);
      }
      mastering?.dispose();
      gate.disconnect();
    }, (ready - now) * 1000 + 100);
  }

  /** Keep the finished mix running, in time with the tracks, and let either it or the tracks be heard. */
  private chooseMix(smooth = true): void {
    const now = this.ctx.currentTime;
    // A render knows from the start which of the two it is.
    this.playable = this.options.render && !usableMix(this.project) ? null : finishedMix(this.project, this.audio, this.options);
    const { playable } = this;
    const key = playable ? `${playable.mix.assetId} ${playable.mix.delay} ${this.latency}` : '';
    if (key !== this.playableKey) for (const run of this.runs) run.restartMix(now + this.lead);
    this.playableKey = key;
    this.fits = !!playable && !!usableMix(this.project);
    const heard = !this.tracksFirst && this.fits && playable;
    const level = heard ? this.project.masterVolume / playable.mix.masterVolume : 0;
    const open = heard ? 0 : 1;
    if (!smooth) {
      this.finished.gain.value = level;
      this.live.gain.value = open;
    } else if (level !== this.finishedLevel || open !== this.liveLevel) {
      glide(this.finished.gain, level, now, MIX_FADE);
      glide(this.live.gain, open, now, MIX_FADE);
    }
    const changed = open !== this.liveLevel;
    this.finishedLevel = level;
    this.liveLevel = open;
    if (changed) this.onMixHeard?.();
  }

  /** Hear the tracks even while the finished mix could stand in for them, because it lacks what is played by hand. */
  hearTracks(on: boolean): void {
    if (on === this.tracksFirst) return;
    this.tracksFirst = on;
    this.chooseMix();
  }

  /** Whether the finished mix is what you hear. */
  get mixHeard(): boolean { return this.liveLevel === 0; }

  /** When there is nothing more to hear, without what effects let ring. */
  get end(): number {
    if (this.mixHeard && this.playable) return this.playable.end;
    return Math.max(projectEnd(this.project), this.restUntil);
  }

  /** Where an export of the whole song ends, without what effects let ring. Keys played by hand don't move it. */
  get songEnd(): number {
    if (this.fits) return this.playable!.end;
    const renders = this.project.tracks.filter(isUncut).map((t) => this.clip(t.exact!.assetId));
    return Math.max(projectEnd(this.project), this.restUntil, ...renders.map((c) => (c ? c.length / c.sampleRate : 0)));
  }

  /** Fade the song out where `run` gets to its end, or with `off` leave all of it open. Cheap when nothing has changed. */
  fadeSong(run: Run, off = false): void {
    const { fadeOut = 0 } = this.project;
    const end = off || !(fadeOut > 0) ? 0 : this.songEnd;
    const from = run.at + this.latency;
    // Behind the end there is nothing of the song to fade, only what is played by hand.
    if (run.from >= end) this.setFade({ level: 1, end: Infinity, seconds: 1 }, from);
    else this.setFade({ level: 1, end: run.contextTime(end) + this.latency, seconds: Math.min(fadeOut, end) }, from);
  }

  /** Stay as open as it is now, so that nothing rings on louder than the song was, or go to `level`. */
  holdFade(level = this.fadeAt(this.ctx.currentTime)): void {
    this.setFade({ level, end: Infinity, seconds: 1 });
  }

  // Not read from the node, because Firefox doesn't tell where a ramp has got to.
  private fadeAt = (time: number): number => this.fade.level * fadeLevel(this.fade.end - time, this.fade.seconds);

  /** Go over to another fade, which is right from context time `from` on, or as soon as it can be. */
  private setFade(next: Graph['fade'], from = 0): void {
    const { level, end, seconds } = next;
    if (level === this.fade.level && end === this.fade.end && seconds === this.fade.seconds) return;
    const { gain } = this.out;
    const now = this.ctx.currentTime;
    const at = Math.max(now + GLIDE, from);
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(this.fadeAt(now), now);
    gain.linearRampToValueAtTime(this.fadeAt(at - GLIDE), at - GLIDE);
    this.fade = next;
    gain.linearRampToValueAtTime(this.fadeAt(at), at);
    if (end === Infinity) return;
    if (end - seconds > at) gain.setValueAtTime(level, end - seconds);
    if (end > at) gain.linearRampToValueAtTime(0, end);
  }

  private tracks(): Track[] {
    const { onlyTracks: only, render } = this.options;
    return this.project.tracks.filter((t) => (!only || only.includes(t.id)) && (!render || this.audible(t)));
  }

  audible(track: Track): boolean {
    return isAudible(this.project, track);
  }

  /**
   * Effects may delay the sound. Tracks make up for it by starting early (see `Run`); buses and the
   * direct sound are lined up here. Returns whether the timing of the tracks changed.
   */
  private align(): boolean {
    const { part } = this.options;
    // In whole blocks: instruments and effects do some of their sums once for each, so a delay of half a block that
    // comes with an edited track would change how all others sound.
    const { sampleRate } = this.ctx;
    const blocks = (...seconds: number[]) => (Math.ceil((Math.max(0, ...seconds) * sampleRate) / QUANTUM - 1e-6) * QUANTUM) / sampleRate;
    const track = blocks(part && 'latency' in part ? part.latency : 0, ...[...this.strips.values()].map((s) => s.latency));
    const bus = blocks(...[...this.buses.values()].map((b) => b.chain?.latency ?? 0));
    const changed = track !== this.trackLatency || bus !== this.busLatency;
    this.trackLatency = track;
    this.busLatency = bus;
    this.latency = track + bus + (this.route.mastering?.latency ?? 0);
    const route = (from: AudioNode, wait: number) => {
      const old = this.routes.get(from);
      // A new delay starts out empty, which is a gap in what is playing.
      if (old?.wait === wait) return;
      if (old) from.disconnect();
      old?.delay?.disconnect();
      const delay = wait > 0 ? new DelayNode(this.ctx, { delayTime: wait, maxDelayTime: wait + 0.01 }) : null;
      (delay ? from.connect(delay) : from).connect(this.sum);
      this.routes.set(from, { wait, delay });
    };
    route(this.dry, bus);
    for (const b of this.buses.values()) route(b.output, bus - (b.chain?.latency ?? 0));
    return changed;
  }

  /** Move to a new version of the project, touching only what differs. */
  update(project: Project): void {
    const old = this.project;
    if (project === old) return;
    this.project = project;
    const now = this.ctx.currentTime;
    const restart = new Set<Id>();
    const relane = new Set<Id>();
    const newBuses = new Set<BusStrip>();
    const { trackLatency } = this;
    let rebuilt = false;

    if (project.buses !== old.buses || project.bpm !== old.bpm) {
      for (const [id, strip] of this.buses) {
        const next = project.buses.find((b) => b.id === id);
        if (next && BusStrip.shapeOf(next, project) === BusStrip.shapeOf(strip.bus, old)) strip.update(next, now);
        else {
          strip.retire(now);
          this.buses.delete(id);
          this.routes.delete(strip.output);
          rebuilt = true;
        }
      }
      for (const b of project.buses) {
        if (this.buses.has(b.id)) continue;
        const bus = new BusStrip(this, b, now);
        this.buses.set(b.id, bus);
        newBuses.add(bus);
        for (const s of this.strips.values()) if (lanePoints(s.track, lane.send(b.id))) relane.add(s.track.id);
        rebuilt = true;
      }
      for (const s of this.strips.values()) s.setSends();
    }

    const tracks = new Map(this.tracks().map((t) => [t.id, t]));
    for (const [id, strip] of this.strips) {
      if (tracks.has(id)) continue;
      this.strips.delete(id);
      this.starved.delete(id);
      for (const run of this.runs) run.drop(id, now);
      strip.retire(now);
      rebuilt = true;
    }
    for (const t of tracks.values()) {
      const strip = this.strips.get(t.id);
      if (strip && strip.shape === Strip.shapeOf(t, project)) {
        const before = strip.track;
        if (t === before) continue;
        strip.update(t, now);
        if (!isWhole(t) && (t.regions !== before.regions || t.exact !== before.exact)) restart.add(t.id);
        else if (t.automation !== before.automation || t.sends !== before.sends || (t.effects !== before.effects && hasSteps(t))) relane.add(t.id);
      } else {
        this.replace(t, now);
        restart.add(t.id);
        rebuilt = true;
      }
    }
    for (const s of this.strips.values()) {
      const open = this.audible(s.track);
      if (open !== s.open) glide(s.gate.gain, open ? 1 : 0, now, CROSSFADE);
      s.open = open;
    }
    if (project.masterVolume !== old.masterVolume) glide(this.master.gain, this.masterLevel(), now);
    this.findRest();
    const mastering = this.mastering(project);
    if (!!mastering !== !!this.route.mastering || (this.rest?.shares ?? null) !== this.route.shares) {
      this.reroute(now);
      rebuilt = true;
    } else if (mastering && mastering !== this.mastering(old)) this.route.mastering!.update(mastering);
    if (rebuilt && this.align()) for (const id of this.strips.keys()) restart.add(id);
    // Sound reaches the buses at another time when the tracks' latency changes.
    const unsynced = trackLatency === this.trackLatency ? newBuses : this.buses.values();
    for (const bus of unsynced) {
      bus.chain?.cancel?.(now + this.lead);
      for (const run of this.runs) run.syncBus(bus, now + this.lead);
    }
    this.refresh(restart, relane);
    if (rebuilt) for (const tap of this.spectra) tap.attach(this.effectOutput(tap.ownerId, tap.effectId));
    this.joinRest();
    this.chooseMix();
  }

  private replace(track: Track, now: number): void {
    this.strips.get(track.id)?.retire(now);
    this.strips.set(track.id, new Strip(this, track));
  }

  /** Reschedule what tracks play from here on. */
  private refresh(restart: ReadonlySet<Id>, relane: ReadonlySet<Id> = new Set()): void {
    const at = this.ctx.currentTime + this.lead;
    for (const id of restart) {
      this.starved.delete(id);
      this.strips.get(id)?.instrument?.stopAll();
    }
    for (const id of new Set([...restart, ...relane])) {
      // Lanes of all runs share the same faders and effects, so clear them once and let every run write its part.
      this.releaseLanes(id);
      this.strips.get(id)?.cancel(at);
      for (const run of this.runs) run.restart(id, at, restart.has(id));
    }
  }

  /** Forget automation still to come, staying at the current values. */
  releaseLanes(id: Id): void {
    const strip = this.strips.get(id);
    if (!strip) return;
    const now = this.ctx.currentTime;
    for (const { param } of this.lanes(strip)) {
      param.cancelScheduledValues(now);
      param.setValueAtTime(param.value, now);
    }
  }

  /** The faders a track's automation moves, with the points they follow. */
  lanes(strip: Strip): Lane[] {
    const { track, fader, panner, sends, wetDry, own } = strip;
    // Faders sit behind the effects, so they are late by all of the track latency.
    const all: [AudioParam | undefined, AutomationPoint[] | undefined, late?: number][] = [
      [own?.gain, own ? ownLevel(track) : undefined, strip.wait + strip.ownAfter],
      [fader.gain, lanePoints(track, lane.volume)],
      [panner?.pan, lanePoints(track, lane.pan)],
      ...wetDry.flatMap(({ wet, dry, after, was }): [AudioParam, AutomationPoint[], number][] => {
        const points = lanePoints(was ?? track, lane.fxMix) ?? [];
        return [[wet.gain, points, strip.wait + after], [dry.gain, points.map((p) => ({ ...p, value: 1 - p.value })), strip.wait + after]];
      }),
      ...[...sends].map(([id, { node }]): [AudioParam, AutomationPoint[] | undefined] => [node.gain, lanePoints(track, lane.send(id))]),
    ];
    return all.flatMap(([param, points, late = this.trackLatency]) => (param && points ? [{ param, points, late }] : []));
  }

  /**
   * Make the stretched copies the project needs, then bring in tracks that were waiting for audio.
   * Call it before the first `schedule` and whenever audio has been loaded or clips have changed.
   */
  async prepare(): Promise<void> {
    const project = this.project;
    keepCopies(project, this.audio);
    const regions = this.stretchedRegions();
    const wanted = new Map<AudioBuffer, Span[]>();
    for (const { r } of regions) {
      const source = this.audio.get(r.assetId);
      if (source && !wanted.has(source)) wanted.set(source, this.spans(r.assetId, source));
    }
    let failed: unknown;
    const copies: typeof this.copies = new Map();
    for (const [source, spans] of wanted) {
      const kept = new Set<{ span: Span; clip: Clip }>();
      for (const span of spans) {
        const old = this.copies.get(source)?.find((c) => covers(c.span, span));
        try {
          kept.add(old ?? { span, clip: await this.deps.stretched(source, span) });
        } catch (e) {
          failed ??= e;
        }
        // Edited meanwhile: whoever did it calls again.
        if (project !== this.project) return;
      }
      copies.set(source, [...kept]);
    }
    const before = regions.map(({ r }) => this.regionClip(r));
    const sources = new Set([...this.copies.keys(), ...copies.keys()]);
    this.copies = copies;
    for (const source of sources) forgetStretched(source, new Set(copies.get(source)?.map((c) => c.clip)));
    // Two copies of the same sound differ in phase, so a clip can't go from one to the other half-way.
    this.arrived(regions.filter(({ r }, i) => before[i] && before[i] !== this.regionClip(r)).map(({ id }) => id));
    if (failed) throw failed;
  }

  /** Let everything play whose audio has been loaded since it was missed, and start the `others` again. */
  arrived(others: Id[] = []): void {
    const now = this.ctx.currentTime;
    const ready = (x: AudioRegion | 'exact', id: Id) => (x === 'exact' ? this.clip(this.strips.get(id)!.track.exact!.assetId) : this.regionClip(x));
    const waiting = new Set([...others, ...[...this.starved].filter(([id, lacks]) => [...lacks].some((x) => ready(x, id))).map(([id]) => id)]);
    for (const [id, strip] of this.strips) {
      if (!strip.missing.some((asset) => this.audio.get(asset))) continue;
      this.replace(strip.track, now);
      waiting.add(id);
    }
    if (waiting.size) this.refresh(waiting);
    const { rest } = this;
    this.findRest();
    if (rest && this.rest === rest) void this.listen();
    if (this.rest !== rest) {
      if ((this.rest?.shares ?? null) !== this.route.shares) this.reroute(now);
      if (this.align()) this.refresh(new Set(this.strips.keys()));
      this.joinRest();
    }
    this.chooseMix();
  }

  clip = (id: Id): Clip | undefined => loadedClip(this.audio, id);

  /** The audio a region plays from, or undefined while it isn't ready. */
  private regionClip(r: AudioRegion): Clip | undefined {
    if (!needsStretch(r)) return this.clip(r.assetId);
    const source = this.audio.get(r.assetId);
    if (!source) return undefined;
    const span = spanOf(r, source);
    if (!span) return { channels: [new Float32Array()], sampleRate: source.sampleRate, length: 0, segments: [] };
    const copies = this.copies.get(source) ?? [];
    const joined = this.spans(r.assetId, source).find((s) => covers(s, span));
    const made = (joined && copies.find((c) => covers(c.span, joined))) ?? copies.find((c) => covers(c.span, span))
      // While notes are being tuned, it goes on with the tuning it had.
      ?? copies.find((c) => covers({ ...c.span, edits: span.edits }, span));
    return made?.clip ?? (span.edits && span.rate === 1 && !span.semitones ? this.clip(r.assetId) : undefined);
  }

  private stretchedRegions(): { id: Id; r: AudioRegion }[] {
    return stretchedIn(this.tracks());
  }

  /** The parts of a recording to stretch. Clips that share or adjoin sound get one copy, or a split would be heard. */
  private spans(asset: Id, source: AudioBuffer): Span[] {
    return spansFor(source, this.stretchedRegions().flatMap(({ r }) => (r.assetId === asset ? spanOf(r, source) ?? [] : [])));
  }

  private lack(id: Id, what: AudioRegion | 'exact'): void {
    if (!this.starved.has(id)) this.starved.set(id, new Set());
    this.starved.get(id)!.add(what);
  }

  /** The recorded sound of a track between two timeline frames; null when there is none. */
  mix(track: Track, from: number, to: number): Float32Array<ArrayBuffer>[] | null {
    if (!isWhole(track)) {
      const own = this.clips(track, from, to);
      return isPieced(track) && isPlain(track) ? this.kept(track, from, to, own) : own;
    }
    const clip = this.clip(track.exact!.assetId);
    if (!clip) this.lack(track.id, 'exact');
    return clip ? this.whole(clip, 0, from, to) : null;
  }

  /** What an edited track still plays of the original render. Our own sound of it joins in where that is silent, if given. */
  kept(track: Track, from: number, to: number, own: Float32Array<ArrayBuffer>[] | null = null, pieces = piecesOf(track)): Float32Array<ArrayBuffer>[] | null {
    const { sampleRate } = this.ctx;
    const frames = to - from;
    let out = own;
    if (own) {
      const level = laneValues(ownLevel(track), from, frames, sampleRate);
      for (const data of own) for (let i = 0; i < frames; i++) data[i]! *= level[i]!;
    }
    const clip = this.clip(track.exact!.assetId);
    if (!clip) this.lack(track.id, 'exact');
    for (const piece of clip ? pieces : []) {
      if (piece.shift === null) continue;
      const a = Math.max(from, Math.floor((piece.from - FADE) * sampleRate));
      const b = Math.min(to, Math.ceil(endOf(piece) * sampleRate));
      const sound = b > a && this.whole(clip!, -piece.shift, a, b);
      if (!sound) continue;
      out ??= silence(sound.length, frames);
      if (out.length < sound.length) out = [out[0]!, out[0]!.slice()];
      out.forEach((data, c) => {
        const more = sound[c] ?? sound[0]!;
        for (let i = 0, k = a - from; i < more.length; i++) if (more[i] !== 0) data[k + i]! += more[i]! * levelAt(piece, (a + i) / sampleRate);
      });
    }
    return out;
  }

  private clips(track: Track, from: number, to: number): Float32Array<ArrayBuffer>[] | null {
    const sampleRate = this.ctx.sampleRate;
    const parts: { r: AudioRegion; clip: Clip }[] = [];
    for (const r of track.regions) {
      if (r.type !== 'audio' || r.muted || r.start * sampleRate >= to || regionEnd(r) * sampleRate <= from) continue;
      const clip = this.regionClip(r);
      if (clip) parts.push({ r, clip });
      else this.lack(track.id, r);
    }
    if (!parts.length) return null;
    const channels = silence(parts.some((p) => p.clip.channels.length > 1) ? 2 : 1, to - from);
    for (const { r, clip } of parts) addRegionAudio({ channels, from, sampleRate }, r, clip);
    return channels;
  }

  /** What a track plays between two timeline frames, as it is stored where possible. Only `own` ones may be given away or changed. */
  pieces(t: Track, from: number, to: number, own = false): Piece[] {
    const render = isWhole(t) ? this.clip(t.exact!.assetId) : undefined;
    if (render?.sampleRate !== this.ctx.sampleRate) {
      const channels = this.mix(t, from, to);
      return channels ? [{ at: 0, channels }] : [];
    }
    // Most of an imported song is this, so it goes without a copy, and without its silences.
    return render.segments.filter((s) => s.at < to && s.at + s.frames > from).map((s) => {
      const [first, end] = [Math.max(from, s.at), Math.min(to, s.at + s.frames)];
      const [a, b] = [first - s.at + s.from, end - s.at + s.from];
      return { at: first - from, channels: render.channels.map((data) => (own ? data.slice(a, b) : data.subarray(a, b))) };
    });
  }

  /** What `addVoices` needs for `plainMix`. */
  voices(from: number, to: number, busId: Id | null, own = false): Plain[] {
    // The last track first, like the audio library of the tests, so it comes to the same samples there.
    return this.plain.toReversed().flatMap((t): Plain[] => {
      const send = openSends(t).find((s) => s.busId === busId);
      if (busId !== null && !send) return [];
      const level = send && Math.fround(send.level);
      return [{
        pieces: this.pieces(t, from, to, own), volume: Math.fround(t.volume), isSend: !!send,
        steady: level !== undefined ? [level, level] : t.pan === 0 ? [1, 1] : balance(t.pan),
        levels: lanePoints(t, lane.volume), moves: lanePoints(t, send ? lane.send(send.busId) : lane.pan),
      }];
    });
  }

  /** The table for the whole numbers in `pieces`. One store has one for each sample rate. */
  get values(): Float32Array | undefined {
    for (const t of this.plain) {
      const values = isWhole(t) && this.clip(t.exact!.assetId)?.values;
      if (values) return values;
    }
    return undefined;
  }

  /** The `plain` tracks between two timeline frames, behind their faders, or for a bus: behind their sends as well. */
  plainMix(from: number, to: number, busId: Id | null): Float32Array<ArrayBuffer>[] | null {
    return addVoices(this.voices(from, to, busId), from, to - from, this.ctx.sampleRate, this.values);
  }

  /** A recording that starts `skip` seconds into it at timeline 0; null where it is silent. */
  whole(clip: Clip, skip: number, from: number, to: number): Float32Array<ArrayBuffer>[] | null {
    const sampleRate = this.ctx.sampleRate;
    const frame = (n: number) => (n / clip.sampleRate - skip) * sampleRate;
    if (!clip.segments.some((s) => frame(s.at) < to + 1 && frame(s.at + s.frames) > from - 1)) return null;
    const channels = silence(clip.channels.length, to - from);
    addClip({ channels, from, sampleRate }, clip, frameAt(-skip, sampleRate), Infinity, -skip);
    return channels;
  }

  /**
   * Play the project from timeline second `from` at context time `at`, cutting everything off at `until`.
   * Sound comes out `latency` seconds later than asked. Schedules what begins before `ahead`, by default
   * everything; keep calling `advance` on the result to go on. `fade` it in when it takes over from a run
   * that stops at that moment.
   */
  schedule(from: number, at: number, until = Infinity, ahead = Math.min(until, Math.max(from, this.end)), fade = false): Run {
    const run = new Run(this, from, at, until, fade);
    this.runs.add(run);
    run.advance(run.contextTime(ahead));
    return run;
  }

  /** Play a key until `noteOff`. False when the track has no instrument to play it. */
  noteOn(trackId: Id, pitch: number, velocity: number): boolean {
    this.noteOff(trackId, pitch);
    const release = this.strips.get(trackId)?.keyDown(pitch, velocity);
    if (release) this.held.set(`${trackId}:${pitch}`, release);
    return !!release;
  }

  get keysHeld(): boolean { return this.held.size > 0; }

  noteOff(trackId: Id, pitch: number): void {
    const key = `${trackId}:${pitch}`;
    this.held.get(key)?.(this.ctx.currentTime);
    this.held.delete(key);
  }

  /** Pitch wheel, in semitones. */
  bend(trackId: Id, semitones: number): void {
    this.strips.get(trackId)?.bend(semitones);
  }

  level(id: Id | 'master'): Level {
    if (id === 'master') return (this.masterMeter ??= new Meter(this.out)).read();
    return this.strips.get(id)?.level() ?? { peak: 0, rms: 0 };
  }

  restMeters(): void {
    for (const strip of this.strips.values()) strip.restMeter();
  }

  private effectOutput(ownerId: Id, effectId: Id): AudioNode | null {
    const strip = this.strips.get(ownerId);
    if (strip) return strip.effect(effectId)?.output ?? strip.fader;
    const bus = this.buses.get(ownerId);
    if (bus) return bus.chain?.node(effectId)?.output ?? bus.output;
    return null;
  }

  /** Creates an analyser on one effect's output until `stop()` is called. Zero cost when not watched. */
  watchSpectrum(ownerId: Id, effectId: Id): { read(): SpectrumReading | null; stop(): void } {
    const tap = new SpectrumTap(ownerId, effectId);
    tap.attach(this.effectOutput(ownerId, effectId));
    this.spectra.add(tap);
    return {
      read: () => tap.read(),
      stop: () => { this.spectra.delete(tap); tap.drop(); },
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const tap of this.spectra) tap.drop();
    this.spectra.clear();
    for (const s of this.strips.values()) s.dispose();
    for (const b of this.buses.values()) b.dispose();
    this.route.mastering?.dispose();
    for (const n of [this.dry, this.sum, this.restInput, this.route.gate, this.live, this.master, this.finished, this.out, ...[...this.routes.values()].map((r) => r.delay)]) n?.disconnect();
  }
}

/** What automation moves smoothly. Sound gets there `late` seconds after it is due. */
interface Lane { param: AudioParam; points: AutomationPoint[]; late: number }

/** Recorded sound of a run that has been scheduled so far. */
interface Stream {
  gain: GainNode;
  sources: Set<AudioBufferSourceNode>;
  /** Timeline second it (re)started at. */
  since: number;
  /** The same as context time, and whether it fades in from there. */
  start: number;
  fade: boolean;
  /** Seconds it is held back, so that everything comes out together. */
  wait: number;
  /** Next context frame that needs audio. */
  frame: number;
  /** The sound between two timeline frames, or null for silence. */
  read(from: number, to: number): Float32Array<ArrayBuffer>[] | null;
}

/** What one track of a run has scheduled so far. */
interface Voice extends Stream {
  /** What an edited track still plays of the original render, past its own effects. */
  kept: Stream | null;
  /** Next timeline second that needs notes. */
  notes: number;
  ramps: (Lane & { next: number })[];
  /** Next timeline second that needs steps. */
  stepTime: number;
  steps: { points: AutomationPoint[]; last: number | undefined; set(value: number, at: number): void }[];
}

/** One uninterrupted stretch of playback. A loop is a chain of these. */
export class Run {
  readonly from: number;
  readonly at: number;
  readonly until: number;
  /** Context time up to which everything is scheduled. */
  scheduled: number;
  private readonly graph: Graph;
  private readonly rate: number;
  private readonly voices = new Map<Id, Voice>();
  /** The plain tracks of a render, one stream for the direct sound and one for each bus. */
  private readonly plain: Stream[] = [];
  private finished: Stream | null = null;
  private rest: Stream | null = null;

  constructor(graph: Graph, from: number, at: number, until: number, fade = false) {
    this.graph = graph;
    this.rate = graph.ctx.sampleRate;
    // Both clocks start on a whole sample, so every sample of the song has one of the context's.
    this.from = Math.round(from * this.rate) / this.rate;
    this.at = Math.round(at * this.rate) / this.rate;
    this.until = until;
    this.scheduled = this.at;
    for (const strip of graph.strips.values()) this.begin(strip, this.from, fade);
    if (graph.plain.length) {
      for (const [id, into] of [[null, graph.dry] as const, ...[...graph.buses].map(([id, bus]) => [id, bus.input] as const)]) {
        this.plain.push(this.open(into, this.from, graph.trackLatency, fade, (a, b) => graph.plainMix(a, b, id)));
      }
    }
    for (const bus of graph.buses.values()) this.syncBus(bus, this.at);
    // On the first play from zero, use the scheduling lead to hear the mastering delay before beat one.
    // Seeking, repeating a loop and replacing a run must start at the aligned timeline position.
    const lead = !graph.options.render && this.from === 0 && !fade && !graph.runs.size && graph.mixHeard && graph.playable
      ? Math.min(graph.playable.mix.delay, Math.max(0, this.at + graph.latency - graph.ctx.currentTime)) : 0;
    this.beginMix(this.from - lead, fade);
    this.beginRest(this.from, fade);
  }

  contextTime = (time: number): number => this.at + time - this.from;
  timelineTime = (contextTime: number): number => this.from + contextTime - this.at;
  /** Context time at which this run is over. */
  get end(): number { return this.contextTime(this.until); }

  private open(into: AudioNode, since: number, wait: number, fade: boolean, read: Stream['read']): Stream {
    const start = this.contextTime(since) + wait;
    const gain = new GainNode(this.graph.ctx);
    if (fade) {
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(1, start + CROSSFADE);
    }
    gain.connect(into);
    return { gain, sources: new Set(), since, start, fade, wait, read, frame: Math.floor(Math.round(start * this.rate) / QUANTUM) * QUANTUM };
  }

  /** Tell a bus where the song is, from context time `from` on. */
  syncBus(bus: BusStrip, from: number): void {
    if (from >= this.end) return;
    const at = Math.max(this.at, from);
    bus.chain?.sync?.(at + this.graph.trackLatency, this.timelineTime(at));
  }

  private begin(strip: Strip, since: number, fade: boolean): void {
    strip.sync(this.contextTime(since), since);
    this.voices.set(strip.track.id, {
      ...this.open(strip.input, since, strip.wait, fade, (from, to) => this.graph.mix(strip.track, from, to)),
      kept: strip.own && this.open(strip.render, since, strip.wait + strip.renderAfter, fade, (from, to) => this.graph.kept(strip.track, from, to)),
      notes: since, ...this.beginLanes(strip, since, fade),
    });
  }

  private beginMix(since: number, fade: boolean): void {
    const { playable, finished, latency } = this.graph;
    this.finished = playable && this.open(finished, since, latency, fade, (from, to) => this.graph.whole(playable.clip, playable.mix.delay, from, to));
  }

  /** The rest meets the tracks where mastering begins. */
  private beginRest(since: number, fade: boolean): void {
    const { rest, restInput, restWait } = this.graph;
    this.rest = rest && this.open(restInput, since, restWait, fade, (from, to) => this.graph.restBetween(from, to));
  }

  private beginLanes(strip: Strip, since: number, smooth: boolean): Pick<Voice, 'ramps' | 'steps' | 'stepTime'> {
    const { track } = strip;
    const start = this.contextTime(since);
    const ramps: Voice['ramps'] = [];
    for (const { param, points, late } of this.graph.lanes(strip)) {
      const value = automationAt(points, since)!;
      if (smooth) param.linearRampToValueAtTime(value, start + late);
      else param.setValueAtTime(value, start + late);
      const next = points.findIndex((p) => p.time > since);
      ramps.push({ param, points, late, next: next < 0 ? points.length : next });
    }
    const steps: Voice['steps'] = [];
    for (const { chain, after, was } of strip.chains) {
      const from = was ?? track;
      for (const e of from.effects) {
        const node = chain.node(e.id);
        for (const key of Object.keys(from.automation)) {
          const head = lane.effect(e.id, '');
          const points = node && key.startsWith(head) && lanePoints(from, key);
          if (points) steps.push({ points, last: undefined, set: (v, at) => node.set(key.slice(head.length), v, at + after) });
        }
      }
    }
    return { ramps, steps, stepTime: since };
  }

  /** Schedule everything that begins before this context time. */
  advance(contextTime: number): void {
    const to = Math.min(contextTime, this.end);
    if (to <= this.scheduled) return;
    this.scheduled = to;
    for (const [id, voice] of this.voices) {
      const strip = this.graph.strips.get(id);
      if (strip) this.fill(strip, voice);
    }
    for (const stream of this.plain) this.playAudio(stream);
    if (this.finished) this.playAudio(this.finished);
    if (this.rest) this.playAudio(this.rest);
  }

  private fill(strip: Strip, voice: Voice): void {
    const time = Math.min(this.until, this.timelineTime(this.scheduled));
    this.playAudio(voice);
    if (voice.kept) this.playAudio(voice.kept);
    this.playNotes(strip, voice, time);
    this.playLanes(voice, time, strip.wait);
  }

  private playAudio(voice: Stream): void {
    const { ctx } = this.graph;
    const { rate } = this;
    // Context frame of timeline frame 0.
    const zero = Math.round(this.at * rate) + Math.round(voice.wait * rate) - Math.round(this.from * rate);
    const first = Math.round(voice.since * rate);
    const last = Math.round(this.until * rate);
    const target = Math.ceil((this.scheduled * rate + Math.round(voice.wait * rate)) / QUANTUM - 1e-6) * QUANTUM;
    while (voice.frame < target) {
      const frames = Math.min(target - voice.frame, Math.ceil((MAX_CHUNK * rate) / QUANTUM) * QUANTUM);
      const origin = voice.frame - zero;
      const from = Math.max(origin, first);
      const to = Math.min(origin + frames, last);
      const channels = to > from ? voice.read(from, to) : null;
      if (channels) {
        // The silent end overlaps the next piece, which starts on time.
        const buffer = ctx.createBuffer(channels.length, frames + SILENT_END, rate);
        channels.forEach((data, c) => buffer.copyToChannel(data, c, from - origin));
        const source = new AudioBufferSourceNode(ctx, { buffer });
        source.connect(voice.gain);
        source.start(voice.frame / rate);
        voice.sources.add(source);
        source.onended = () => {
          voice.sources.delete(source);
          source.disconnect();
        };
      }
      voice.frame += frames;
    }
  }

  private playNotes(strip: Strip, voice: Voice, to: number): void {
    const { instrument, track } = strip;
    // One for live keys must not double the notes in the original render.
    if (!instrument || isWhole(track)) return;
    const wait = strip.wait;
    const chase = voice.notes === voice.since;
    const pieced = isPieced(track) && !isGuided(track);
    for (const r of track.regions) {
      if (r.type !== 'midi' || r.muted || r.start >= to || regionEnd(r) <= voice.notes) continue;
      const level = envelope(r);
      const begins: number[] = [];
      for (const [i, n] of regionNotes(r, { from: voice.notes, to, chase, drums: track.kind === 'drums' }, (begin) => begins.push(begin)).entries()) {
        // Clips share the instrument, so a clip's gain and fades act on how hard its notes are played.
        const velocity = Math.min(1, n.velocity * (level?.(struckAt(r, n.start, begins[i]!)) ?? 1));
        if (!(velocity > 0)) continue;
        const whole = { from: n.start, to: n.start + n.duration };
        // What the render plays must not ring in ours as well. ponytail: with changed effects it does, because all of it is
        // needed to compare; a second instrument for what is heard would end that.
        for (const { from, to: end } of pieced ? oursOfNote(track, whole.from, whole.to) : [whole]) {
          if (from < this.until) instrument.play(n.pitch, velocity, this.contextTime(from) + wait, Math.min(end, this.until) - from);
        }
      }
    }
    voice.notes = to;
  }

  private playLanes(voice: Voice, to: number, wait: number): void {
    for (const r of voice.ramps) {
      const { points, param, late } = r;
      // Always one point past the window, because a ramp is drawn towards its end.
      for (; r.next < points.length; r.next++) {
        const before = points[r.next - 1];
        if (before && before.time >= to) break;
        const p = points[r.next]!;
        if (p.time >= this.until) {
          param.linearRampToValueAtTime(automationAt(points, this.until)!, this.contextTime(this.until) + late);
          r.next = points.length;
          break;
        }
        const at = this.contextTime(p.time) + late;
        if (before?.time === p.time) param.setValueAtTime(p.value, at);
        else param.linearRampToValueAtTime(p.value, at);
      }
    }
    if (!voice.steps.length) return;
    // Moment by moment, not lane by lane: setting one knob makes an effect apply the others' latest values too.
    for (; voice.stepTime < to; voice.stepTime += STEP) {
      for (const s of voice.steps) {
        const value = automationAt(s.points, voice.stepTime)!;
        if (value !== s.last) s.set(value, this.contextTime(voice.stepTime) + wait);
        s.last = value;
      }
    }
  }

  /** Start a track again at context time `at`, from what the project says now. */
  restart(id: Id, at: number, content: boolean): void {
    const strip = this.graph.strips.get(id);
    if (!strip || at >= this.end) return;
    const time = Math.max(this.at, Math.round(at * this.rate) / this.rate);
    const since = this.timelineTime(time);
    const playing = time > this.at;
    const voice = this.voices.get(id);
    if (content || !voice) {
      this.drop(id, playing ? time + strip.wait : this.graph.ctx.currentTime);
      this.begin(strip, since, playing);
    } else {
      // Runs yet to begin, or only just begun, may have lost their start along with the old steps.
      strip.sync(this.at, this.from, this.graph.ctx.currentTime - LEAD);
      Object.assign(voice, this.beginLanes(strip, since, playing));
    }
    if (this.scheduled > time) this.fill(strip, this.voices.get(id)!);
  }

  /** The same for the finished mix, when there is another one or its timing has changed. */
  restartMix(at: number): void {
    if (at >= this.end) return;
    const time = Math.max(this.at, Math.round(at * this.rate) / this.rate);
    const playing = time > this.at;
    this.dropMix(playing ? time + this.graph.latency : this.graph.ctx.currentTime);
    this.beginMix(this.timelineTime(time), playing);
    if (this.finished && this.scheduled > time) this.playAudio(this.finished);
  }

  /** And for the rest. */
  restartRest(at: number): void {
    if (at >= this.end) return;
    const time = Math.max(this.at, Math.round(at * this.rate) / this.rate);
    const playing = time > this.at;
    this.dropRest(playing ? time + this.graph.restWait : this.graph.ctx.currentTime);
    this.beginRest(this.timelineTime(time), playing);
    if (this.rest && this.scheduled > time) this.playAudio(this.rest);
  }

  private dropRest(at: number): void {
    if (this.rest) this.fadeOut(this.rest, at);
    this.rest = null;
  }

  private dropMix(at: number): void {
    if (this.finished) this.fadeOut(this.finished, at);
    this.finished = null;
  }

  /** Fade a track's recorded sound out at a context time and forget the rest of it. */
  drop(id: Id, at: number): void {
    const voice = this.voices.get(id);
    if (!voice) return;
    this.voices.delete(id);
    this.fadeOut(voice, at);
    // It doesn't go through the effects it already has, so it is as late as they are.
    if (voice.kept) this.fadeOut(voice.kept, at + voice.kept.wait - voice.wait);
  }

  private fadeOut(voice: Stream, at: number): void {
    setTimeout(() => voice.gain.disconnect(), Math.max(0, at - this.graph.ctx.currentTime) * 1000 + GONE);
    if (at < voice.start + 1 / this.rate) {
      // It never gets to start.
      for (const s of voice.sources) s.stop();
      return;
    }
    const { gain } = voice.gain;
    // It may still be fading in.
    const level = voice.fade ? Math.min(1, (at - voice.start) / CROSSFADE) : 1;
    gain.cancelScheduledValues(at);
    if (level < 1) gain.linearRampToValueAtTime(level, at);
    else gain.setValueAtTime(1, at);
    gain.linearRampToValueAtTime(0, at + CROSSFADE);
    for (const s of voice.sources) s.stop(at + CROSSFADE + 0.001);
  }

  /** All of it has been heard. */
  finish(): void {
    for (const stream of [...[...this.voices.values()].flatMap((v) => [v, v.kept]), this.finished, this.rest]) stream?.gain.disconnect();
    this.graph.runs.delete(this);
  }

  /** End this run at a context time. Effects ring out by themselves. */
  stop(at: number): void {
    for (const id of [...this.voices.keys()]) {
      const strip = this.graph.strips.get(id);
      strip?.instrument?.stopAll();
      strip?.cancel(at);
      this.graph.releaseLanes(id);
      this.drop(id, at + (strip?.wait ?? 0));
    }
    for (const bus of this.graph.buses.values()) bus.chain?.cancel?.(at + this.graph.trackLatency);
    this.dropMix(at + this.graph.latency);
    this.dropRest(at + this.graph.restWait);
    this.graph.runs.delete(this);
  }
}

const stretchedIn = (tracks: Track[]): { id: Id; r: AudioRegion }[] => (
  tracks.flatMap((t) => (isWhole(t) ? [] : t.regions.flatMap((r) => (r.type === 'audio' && needsStretch(r) ? [{ id: t.id, r }] : []))))
);

/** Let the stretched copies of an imported song begin where they did when it was untouched; see `spansFor`. */
export function keepCopies({ exactMix }: Project, audio: AudioSource): void {
  const spans = new Map<AudioBuffer, Span[]>();
  for (const { r } of stretchedIn(exactMix?.untouched?.tracks ?? [])) {
    const source = audio.get(r.assetId);
    const span = source && spanOf(r, source);
    if (span) spans.set(source, [...spans.get(source) ?? [], span]);
  }
  for (const [source, list] of spans) keepSpans(source, joinSpans(list));
}

/** Load the audio processors, build the graph and stretch what needs stretching. */
export async function createGraph(ctx: BaseAudioContext, project: Project, audio: AudioSource, options: GraphOptions = {}): Promise<Graph> {
  await prepareWorklets(ctx);
  const graph = new Graph(ctx, project, audio, options);
  await graph.prepare();
  return graph;
}

/** Plays a few seconds of a track by itself, for `measureLeft`. */
export const hearing = (audio: AudioSource, deps: GraphDeps): Hear => async (p, t, from, to) => {
  const { sampleRate } = loadedClip(audio, t.exact!.assetId)!;
  // A second more, for effects that are late.
  const ctx = new OfflineAudioContext(2, Math.round((to - from + 1) * sampleRate), sampleRate);
  const graph = await createGraph(ctx, alone(p, t), audio, { deps, render: true, includeMaster: false });
  const [first, last] = [from, to].map((s) => Math.round(s * sampleRate)) as [number, number];
  const was = graph.kept(t, first, last, null, stillOf(t)) ?? silence(1, last - first);
  graph.schedule(from, 0, to);
  const late = Math.round(graph.latency * sampleRate);
  const out = await takeOut(await ctx.startRendering(), late, last - first);
  graph.dispose();
  return { was, now: [0, 1].map((c) => out.getChannelData(c)) };
};
