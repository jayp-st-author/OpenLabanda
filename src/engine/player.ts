/** Live playback: transport, looping, metronome, live keys and meters. */
import type { Id, Project } from '../model/types.ts';
import { barLength } from '../model/ops.ts';
import { Graph, QUANTUM, SILENT_END, realDeps, type GraphDeps, type Level, type Run, type SpectrumReading } from './graph.ts';
import type { AudioStore } from './audio-store.ts';
import { type ClickSound, makeClicks } from './clicks.ts';
import { inWords, isNoMemory } from './memory.ts';
import { prepareWorklets } from './worklet.ts';

/** Seconds kept scheduled. More than the one second that browsers let a background tab sleep. */
const AHEAD = 2;
const TICK_MS = 200;
/** Time between asking for playback and the first sound, to get it all scheduled. */
const LEAD = 0.05;
/** Seconds of sound worked out at once in safe sound. Browsers take the nearest they can do. */
const SAFE = 0.2;
/** Milliseconds a released key may ring before the finished mix is heard again. */
const RING = 3000;
/** Loops shorter than this are ignored. */
const MIN_LOOP = 0.05;

export interface PlayerOptions {
  /** By default a new one at 44.1 kHz. */
  context?: AudioContext;
  deps?: GraphDeps;
  /** Give the device more time to work out the sound. Everything played live answers later. */
  safe?: boolean;
}

export type ClickAccent = 'accent' | 'normal' | 'silent';
/** What the metronome sounds like. Missing accents mean the usual first-beat accent and normal other beats. */
export interface ClickStyle {
  sound: ClickSound;
  /** 1 is as loud as a clip at half scale. */
  volume: number;
  subdivisions: 1 | 2 | 3 | 4;
  accents: readonly ClickAccent[];
}

export class Player {
  readonly ctx: AudioContext;
  readonly safe: boolean;
  /** Seconds that the context works out at once in safe sound, by which its clock can jump at any moment. Otherwise 0, because it is hardly anything. */
  readonly buffer: number;
  /** Called when playback reaches the end of the song by itself. */
  onEnded: (() => void) | null = null;
  /** Called when audio of the song can't be loaded or prepared. Everything else keeps playing. */
  onError: ((error: Error) => void) | null = null;
  /** Called when `heardMix` changes. It starts out false. */
  onHeardMix: ((heard: boolean) => void) | null = null;
  /** Turn off while recording, so playback goes on past the end of the song. */
  stopAtEnd = true;

  private readonly audio: AudioStore;
  private readonly deps: GraphDeps;
  private project: Project | null = null;
  private graph: Graph | null = null;
  private opening: Promise<void> | null = null;
  private runs: Run[] = [];
  /** Where playback starts next, or started last. */
  private from = 0;
  /** The position stays at `from` until the first sound is out. */
  private pinned = false;
  /** Whether the current runs faded in over older ones. */
  private faded = false;
  /** Where each run since `play` began, for `timeAt`. */
  private laps: { at: number; from: number }[] = [];
  private timer: ReturnType<typeof setInterval> | undefined;
  /** Counts play, stop and seek, so a slow start can tell it is no longer wanted. */
  private request = 0;
  private starting = false;

  private clickOn = false;
  private clicks: { source: AudioBufferSourceNode; at: number }[] = [];
  private nextClick = 0;
  private clickRun: Run | undefined;
  /** Context time clicks began at, count-in included. */
  private clicksSince = 0;
  private clickStyle: ClickStyle = { sound: 'click', volume: 1, subdivisions: 1, accents: ['accent'] };
  private clickSounds: ReturnType<typeof makeClicks> | null = null;
  /** Straight to the speakers: clicks are never part of the song, so no export can contain them. */
  private clickOut: GainNode | null = null;
  private previewing: AudioBufferSourceNode | null = null;
  private releasedAt = -Infinity;
  private returning: ReturnType<typeof setTimeout> | undefined;
  private readonly spectra = new Set<{ ownerId: Id; effectId: Id; active: { read(): SpectrumReading | null; stop(): void } | null }>();

  constructor(audio: AudioStore, options: PlayerOptions = {}) {
    this.audio = audio;
    this.deps = options.deps ?? realDeps;
    this.ctx = options.context ?? new AudioContext({ sampleRate: 44100, latencyHint: options.safe ? SAFE : 'interactive' });
    this.safe = options.safe ?? false;
    this.buffer = this.safe ? this.ctx.baseLatency || 0 : 0;
    if (typeof document !== 'undefined') {
      // Browsers keep audio silent until the first click or key press.
      for (const type of ['pointerdown', 'keydown'] as const) {
        document.addEventListener(type, () => void this.unlock(), { capture: true, once: true });
      }
    }
  }

  /** Let the browser play sound. Has to happen in response to a click or key press. */
  async unlock(): Promise<void> {
    if (this.ctx.state !== 'running' && this.ctx.state !== 'closed') await this.ctx.resume();
  }

  get playing(): boolean { return this.starting || this.runs.length > 0; }

  /** Seconds between when the context processes sound and when it is heard. */
  get outputLatency(): number { return this.ctx.outputLatency || this.ctx.baseLatency || 0; }

  /**
   * Context time that is being heard right now. In safe sound the context's clock goes in steps of up to 0.2 seconds, which
   * would show in the playhead and in the timing of played notes, so there the browser says what was heard when.
   */
  get heard(): number {
    const { ctx } = this;
    const stamp = this.safe && ctx.state === 'running' ? ctx.getOutputTimestamp?.() : undefined;
    if (!stamp?.performanceTime) return ctx.currentTime - this.outputLatency;
    const { currentTime } = ctx;
    // Whatever a browser says, it isn't far from what the delay makes it.
    return Math.min(currentTime, Math.max(currentTime - this.outputLatency - 2 * this.buffer, stamp.contextTime! + (performance.now() - stamp.performanceTime) / 1000));
  }

  /** What is being heard right now, in timeline seconds. */
  get position(): number {
    const { heard } = this;
    const before = !this.runs[0] || (this.pinned && heard < this.runs[0].at + this.graph!.latency);
    return before ? this.from : this.timeAt(heard);
  }

  /**
   * Timeline second that left the mixer at a context time, since the last `play` and also after `stop`.
   * During a count-in it counts up to the start.
   */
  timeAt(contextTime: number): number {
    const t = contextTime - (this.graph?.latency ?? 0);
    const lap = this.laps.findLast((l) => l.at <= t) ?? this.laps[0];
    return lap ? lap.from + t - lap.at : this.from;
  }

  private runAt = (t: number): Run | undefined => this.runs.findLast((r) => r.at <= t) ?? this.runs[0];

  /**
   * Show the player a new version of the song. Faders and knobs change without a break; only tracks with
   * different content start over, in place. Resolves when newly needed audio is loaded.
   */
  async setProject(project: Project): Promise<void> {
    const old = this.project;
    this.project = project;
    this.opening ??= prepareWorklets(this.ctx).then(() => {
      this.graph = new Graph(this.ctx, this.project!, this.audio, { deps: this.deps, buffer: this.buffer });
      this.graph.onMixHeard = () => this.onHeardMix?.(this.heardMix);
      if (this.heardMix) this.onHeardMix?.(true);
      for (const s of this.spectra) s.active ??= this.graph.watchSpectrum(s.ownerId, s.effectId);
    });
    if (this.graph) {
      const { latency } = this.graph;
      this.graph.update(project);
      // The loop and the beat are built into what is already scheduled.
      const plan = (p: Project | null) => p && JSON.stringify([p.loop.enabled && p.loop, p.bpm, p.timeSignature]);
      if (this.runs.length && plan(old) !== plan(project)) this.begin();
      else if (this.runs.length && latency !== this.graph.latency) this.clickAgain();
      this.fade();
    } else await this.opening;
    // A quick series of edits only needs the last one loaded.
    if (this.project !== project) return;
    try {
      // The finished mix is the first to be loaded, so it can play while the tracks are still on their way.
      await this.audio.loadProject(project, () => { if (this.project === project) this.graph!.arrived(); });
    } catch (e) {
      this.onError?.(e as Error);
    }
    if (this.project !== project) return;
    try {
      await this.graph!.prepare();
    } catch (e) {
      this.onError?.(inWords(e, 'There isn\'t enough free memory to stretch all clips, so some of them are silent.') as Error);
    }
  }

  /** Start from a timeline position, by default where it stands. `countIn` is in bars. */
  async play(from = this.position, { countIn = 0 } = {}): Promise<void> {
    if (!this.project) return;
    this.preview(null);
    const request = ++this.request;
    this.starting = true;
    this.from = Math.max(0, from);
    try {
      await Promise.all([this.unlock(), this.opening]);
    } finally {
      if (request === this.request) this.starting = false;
    }
    if (request !== this.request) return;
    this.laps = [];
    clearTimeout(this.returning);
    if (!this.graph!.keysHeld) this.graph!.hearTracks(false);
    this.begin(this.from, countIn * barLength(this.project));
  }

  stop(): void {
    this.request++;
    this.starting = false;
    this.from = Math.max(0, this.position);
    this.halt(this.ctx.currentTime);
    this.graph?.holdFade();
    this.letMixReturn();
  }

  seek(time: number): void {
    this.from = Math.max(0, time);
    if (this.runs.length) this.begin(this.from);
  }

  /** Right after `setProject` with a new tempo: go on at the same beat, without a break. Seconds are `k` times as long now. */
  retime(k: number): void {
    this.from *= k;
    if (this.runs.length) this.begin(undefined, 0, k);
  }

  private halt(at: number): void {
    clearInterval(this.timer);
    for (const run of this.runs) run.stop(at);
    this.runs = [];
    this.silenceClicks(this.ctx.currentTime);
  }

  /** Start playback after `wait` seconds of counting in; without a position, seamlessly from what is playing. */
  private begin(from?: number, wait = 0, k = 1): void {
    const graph = this.graph!;
    const { loop } = this.project!;
    if (this.clickOn || wait) this.makeClicks();
    // A few ms later at most, the song gets the place within the blocks that effects work in that it has in an export.
    const { sampleRate } = this.ctx, soon = Math.ceil((this.ctx.currentTime + LEAD + this.buffer) * sampleRate);
    const off = from === undefined || this.runs.length ? 0 : Math.round((from - wait) * sampleRate) - soon;
    const at = (soon + (((off % QUANTUM) + QUANTUM) % QUANTUM)) / sampleRate;
    // The timeline second that belongs at `at`; before the first sound during a count-in.
    const zero = from === undefined ? this.timeAt(at + graph.latency) * k : from - wait;
    const start = from ?? Math.max(zero, at < this.runs[0]!.at ? this.runs[0]!.from * k : 0);
    const length = loop.end - loop.start;
    const loops = loop.enabled && length >= MIN_LOOP;
    // Taking over from sound that is playing, it fades in while that fades out. That sound may also be from
    // before a run that was replaced too soon to begin.
    const fade = start === zero && this.runs.length > 0 && (this.faded || this.runs[0]!.at < at);
    this.faded = fade;
    this.halt(at);
    this.from = start;
    this.pinned = from !== undefined || zero !== start || k !== 1;
    this.laps = this.laps.filter((l) => l.at < at);
    this.runs = [];
    if (!this.sound(() => this.enter(graph.schedule(start, at + start - zero, loops && start < loop.end ? loop.end : Infinity, start, fade)))) return;
    this.clicksSince = at;
    this.clickFrom(at);
    this.timer = setInterval(() => this.sound(() => this.tick()), TICK_MS);
    this.sound(() => this.tick());
  }

  /** Make sound for what comes next. Without memory for it playback ends, says so and returns false, or it would fail again five times a second. */
  private sound(make: () => void): boolean {
    try {
      make();
      return true;
    } catch (e) {
      if (!isNoMemory(e)) throw e;
      this.from = Math.max(0, this.position);
      const now = this.ctx.currentTime;
      this.halt(now);
      // Also the run that was just being made.
      for (const run of [...this.graph!.runs]) run.stop(now);
      this.graph!.holdFade();
      this.letMixReturn();
      this.onEnded?.();
      this.onError?.(inWords(e, 'There isn\'t enough free memory, so playback has stopped.') as Error);
      return false;
    }
  }

  private enter(run: Run): void {
    this.runs.push(run);
    this.laps.push({ at: run.at, from: run.from });
  }

  private tick(): void {
    const { ctx, graph, project } = this;
    if (!graph || !project || !this.runs.length) return;
    const now = ctx.currentTime;
    const last = this.runs.at(-1)!;
    if (last.scheduled < now && last.at < now && last.scheduled > last.at) {
      // The page was held up for so long that the sound ran out: carry on from there.
      this.begin(last.timelineTime(last.scheduled));
      return;
    }
    const horizon = now + AHEAD;
    let run = last;
    run.advance(horizon);
    while (run.end < horizon) {
      run = graph.schedule(project.loop.start, run.end, project.loop.end, project.loop.start);
      run.advance(horizon);
      this.enter(run);
    }
    while (this.runs.length > 1 && this.runs[0]!.end + graph.latency + this.outputLatency < now - 0.1) this.runs.shift()!.finish();
    this.click(horizon);
    graph.restMeters();
    this.fade();

    const { end } = graph;
    if (this.stopAtEnd && run.until === Infinity && this.from < end && this.position >= end) {
      this.halt(now);
      graph.holdFade();
      this.from = end;
      this.letMixReturn();
      this.onEnded?.();
    }
  }

  /** The end of the song fades out as in an export. Not while it loops, and not in a recording, which can go on past the end. */
  private fade(): void {
    const run = this.runs[0];
    if (run) this.graph!.fadeSong(run, this.project!.loop.enabled || !this.stopAtEnd);
  }

  /** Where the song ends, as far as its sounds are loaded. */
  get songEnd(): number { return this.graph?.songEnd ?? 0; }

  // --- Metronome ----------------------------------------------------------------------------

  /** Click on every beat, higher on the first of a bar. Counting in always clicks. */
  get metronome(): boolean { return this.clickOn; }
  set metronome(on: boolean) {
    if (on === this.clickOn) return;
    this.clickOn = on;
    if (this.runs.length) this.clickAgain();
  }

  get clicksLike(): ClickStyle { return this.clickStyle; }
  set clicksLike(next: ClickStyle) {
    const old = this.clickStyle;
    this.clickStyle = next;
    this.clickOut?.gain.setTargetAtTime(next.volume, this.ctx.currentTime, 0.01);
    if (next.sound === old.sound && next.subdivisions === old.subdivisions && next.accents.every((a, i) => a === old.accents[i]) && next.accents.length === old.accents.length) return;
    if (next.sound !== old.sound) this.clickSounds = null;
    if (this.runs.length) this.clickAgain();
  }

  /** Place all clicks still to come anew. */
  private clickAgain(): void {
    this.makeClicks();
    const now = this.ctx.currentTime;
    this.silenceClicks(now);
    // They sound `latency` later than the beat is scheduled.
    this.clickFrom(Math.max(this.clicksSince, now + 0.02 + this.buffer - this.graph!.latency));
    this.click(now + AHEAD);
  }

  /** Seconds between beats. Tempo counts quarter notes; the lower number of the signature says what gets a click. */
  private get beat(): number { return barLength(this.project!) / this.project!.timeSignature[0]; }

  private get clickStep(): number { return this.beat / this.clickStyle.subdivisions; }

  /** Place the next click at or after a context time. */
  private clickFrom(contextTime: number): void {
    this.clickRun = this.runAt(contextTime);
    this.nextClick = Math.ceil(this.clickRun!.timelineTime(contextTime) / this.clickStep - 1e-6);
  }

  private click(horizon: number): void {
    const { clickStep } = this;
    const { subdivisions } = this.clickStyle;
    for (const run of this.runs.slice(Math.max(0, this.runs.indexOf(this.clickRun!)))) {
      if (run !== this.clickRun) {
        this.clickRun = run;
        this.nextClick = Math.ceil(run.from / clickStep - 1e-6);
      }
      for (; this.nextClick * clickStep < run.until - 1e-6; this.nextClick++) {
        const time = this.nextClick * clickStep;
        if (run.contextTime(time) >= horizon) return;
        // Beats before the start of the run are the count-in.
        const countIn = time < run.from - 1e-6;
        if ((!countIn || this.nextClick % subdivisions === 0) && (this.clickOn || countIn)) {
          this.playClick(run.contextTime(time) + this.graph!.latency, this.nextClick);
        }
      }
    }
  }

  /** Before anything is placed in time, so that the first click isn't late. */
  private makeClicks(): void {
    this.clickSounds ??= makeClicks(this.ctx, this.clickStyle.sound);
    if (this.clickOut) return;
    this.clickOut = new GainNode(this.ctx, { gain: this.clickStyle.volume });
    this.clickOut.connect(this.ctx.destination);
  }

  private playClick(at: number, index: number): void {
    const { ctx } = this;
    this.makeClicks();
    const { subdivisions, accents } = this.clickStyle;
    const subdivision = index % subdivisions !== 0;
    const beat = Math.round(index / subdivisions) % this.project!.timeSignature[0];
    const accent = accents[beat] ?? (beat === 0 ? 'accent' : 'normal');
    if (accent === 'silent' && !subdivision) return;
    const buffer = subdivision ? this.clickSounds!.subdivision : this.clickSounds![accent === 'accent' ? 'accent' : 'beat'];
    const source = new AudioBufferSourceNode(ctx, { buffer });
    source.connect(this.clickOut!);
    source.start(Math.max(at, ctx.currentTime));
    const click = { source, at };
    this.clicks.push(click);
    source.onended = () => { this.clicks = this.clicks.filter((c) => c !== click); };
  }

  private silenceClicks(now: number): void {
    for (const c of this.clicks) if (c.at > now) c.source.stop();
    this.clicks = this.clicks.filter((c) => c.at <= now);
  }

  // --- Live sounds --------------------------------------------------------------------------

  /**
   * Whether you hear the original app's finished mix, not the tracks. A key played by hand switches to the
   * tracks, because the mix can't contain it: until playback stops or starts anew, and otherwise until
   * three seconds after the last key is released.
   */
  get heardMix(): boolean { return this.graph?.mixHeard ?? false; }

  noteOn(trackId: Id, pitch: number, velocity: number): void {
    void this.unlock();
    if (!this.graph?.noteOn(trackId, pitch, velocity)) return;
    clearTimeout(this.returning);
    this.openForKeys();
  }

  private openForKeys(): void {
    this.graph!.hearTracks(true);
    // A song that stopped inside its fade-out has left it nearly closed.
    if (!this.playing) this.graph!.holdFade(1);
  }

  /** Play a key at a context time for `duration` seconds. Returns what ends it sooner, or null when nothing plays it. */
  noteAt(trackId: Id, pitch: number, velocity: number, at: number, duration: number): ((at: number) => void) | null {
    void this.unlock();
    const release = this.graph?.strips.get(trackId)?.keyDown(pitch, velocity, at, duration) ?? null;
    if (!release) return null;
    this.openForKeys();
    this.releasedAt = performance.now() + (at + duration - this.ctx.currentTime) * 1000;
    this.letMixReturn();
    return release;
  }

  /** The timeline second with which a key of this track is heard that goes down at a context time. Null while the song stands still. */
  songAt(trackId: Id, at: number): number | null {
    const { graph } = this;
    return graph && this.runs.length ? this.timeAt(at + graph.latency - (graph.strips.get(trackId)?.keyWait ?? 0)) : null;
  }

  noteOff(trackId: Id, pitch: number): void {
    this.graph?.noteOff(trackId, pitch);
    this.releasedAt = performance.now();
    this.letMixReturn();
  }

  private letMixReturn(): void {
    clearTimeout(this.returning);
    if (this.playing || !this.graph || this.graph.keysHeld) return;
    const { graph } = this;
    const rest = this.releasedAt + RING - performance.now();
    if (rest > 0) this.returning = setTimeout(() => graph.hearTracks(false), rest);
    else graph.hearTracks(false);
  }

  /** Pitch wheel, in semitones. */
  bend(trackId: Id, semitones: number): void {
    this.graph?.bend(trackId, semitones);
  }

  /** Play a sound by itself, replacing the one before. Null only stops it. */
  preview(buffer: AudioBuffer | null): void {
    this.previewing?.stop();
    this.previewing = null;
    if (!buffer) return;
    void this.unlock();
    this.previewing = new AudioBufferSourceNode(this.ctx, { buffer: openEnded(buffer) });
    this.previewing.connect(this.ctx.destination);
    this.previewing.start();
  }

  level(id: Id | 'master'): Level {
    return this.graph?.level(id) ?? { peak: 0, rms: 0 };
  }

  /** Watch one effect's live spectrum until `stop()` is called; creates no analyser otherwise. */
  watchSpectrum(ownerId: Id, effectId: Id): { read(): SpectrumReading | null; stop(): void } {
    const entry = { ownerId, effectId, active: this.graph ? this.graph.watchSpectrum(ownerId, effectId) : null };
    this.spectra.add(entry);
    return {
      read: () => entry.active?.read() ?? null,
      stop: () => { this.spectra.delete(entry); entry.active?.stop(); entry.active = null; },
    };
  }

  async dispose(): Promise<void> {
    this.stop();
    clearTimeout(this.returning);
    this.preview(null);
    for (const s of this.spectra) { s.active?.stop(); s.active = null; }
    this.spectra.clear();
    this.graph?.dispose();
    await this.ctx.close();
  }
}

/** The sound with a silent end, so that Chromium can't repeat any of it (see `SILENT_END`). */
function openEnded(buffer: AudioBuffer): AudioBuffer {
  const out = new AudioBuffer({ length: buffer.length + SILENT_END, numberOfChannels: buffer.numberOfChannels, sampleRate: buffer.sampleRate });
  for (let c = 0; c < out.numberOfChannels; c++) out.copyToChannel(buffer.getChannelData(c), c);
  return out;
}
