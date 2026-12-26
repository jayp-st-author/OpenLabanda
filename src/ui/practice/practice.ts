/**
 * Practising a stretch of the open song: slower, round and round, without one of its tracks. It has its own way to the
 * speakers and only reads the song, so there is nothing to put back afterwards.
 */
import { create } from 'zustand';
import { makeClicks } from '../../engine/clicks.ts';
import { projectEnd } from '../../engine/graph.ts';
import { inWords } from '../../engine/memory.ts';
import { type Mix, mixOf, MOST, type Round, roundOf, type Stretch } from '../../engine/practice.ts';
import { barLength, clamp } from '../../model/ops.ts';
import { useStudio } from '../../model/store.ts';
import type { Id, Project } from '../../model/types.ts';
import { song } from '../actions.ts';
import { countLength } from '../format.ts';
import { isRecording } from '../inputs.ts';
import { stopAll, usePads } from '../looper/play.ts';
import { useMetronome } from '../metronome.ts';
import { audio, player, syncPlayer, transport, useTransportState } from '../session.ts';
import { stopListening } from '../sounds/listen.ts';

export const SLOWEST = 0.25;
/** How much faster each round is, if wanted. Also the step of the slider. */
export const STEP = 0.05;
/** Shorter ones would come round before the next is ready. */
const SHORTEST = 0.25;
/** Seconds between asking for a sound and hearing it. */
const LEAD = 0.05;
/** Milliseconds a slider has to rest before its value is worked out. */
const REST = 150;

/** How much of the work is over once the mix is there. */
const RENDERED = 0.8;

export const faster = (speed: number): number => Math.min(1, Math.round((speed + STEP) * 100) / 100);

// --- Which stretch --------------------------------------------------------------------------

export const barsOf = (p: Project): number => Math.max(1, Math.ceil(projectEnd(p) / barLength(p) - 1e-6));
/** So many bars from one on, counted from 0, as far as the song and the longest stretch allow. */
export function barsFrom(p: Project, first: number, count: number): Stretch {
  const bar = barLength(p), all = barsOf(p);
  const from = clamp(Math.round(first), 0, all - 1);
  const start = from * bar, most = Math.max(1, Math.floor(MOST / bar + 1e-6));
  return { start, end: Math.min((from + clamp(Math.round(count), 1, Math.min(most, all - from))) * bar, start + MOST) };
}
/** Four bars with the playhead in the second, or as near to that as the song allows. */
export function aroundPlayhead(p: Project, position: number): Stretch {
  const first = Math.floor(position / barLength(p) + 1e-6) - 1;
  return barsFrom(p, clamp(first, 0, Math.max(0, barsOf(p) - 4)), 4);
}
/** The song's own loop, or null when it is too short to practise. */
export const loopOf = ({ loop: { start, end } }: Project): Stretch | null => (end - start >= SHORTEST ? { start, end: Math.min(end, start + MOST) } : null);

// --- What somebody chose --------------------------------------------------------------------

interface Practice {
  speed: number;
  stretch: Stretch;
  /** The track somebody plays themselves. */
  muted: Id | null;
  /** Each round is a little faster than the one before. */
  faster: boolean;
  countIn: boolean;
  step: 'idle' | 'preparing' | 'playing';
  /** How much of what was chosen last is ready, 0..1, or null when all of it is. Until then the choice before it plays. */
  ready: number | null;
  /** The speed that is heard, which isn't the chosen one after a few faster rounds. */
  heard: number;
  error: string;
}
const fresh = (): Practice => {
  const p = song();
  return {
    speed: 0.75, stretch: (p.loop.enabled && loopOf(p)) || aroundPlayhead(p, transport.position()),
    muted: null, faster: false, countIn: true, step: 'idle', ready: null, heard: 0.75, error: '',
  };
};
export const usePractice = create<Practice>(fresh);

// --- Playing --------------------------------------------------------------------------------

interface Placed extends Round { speed: number; source: AudioBufferSourceNode; /** Context time of the beginning of the stretch, also when it was entered later. */ at: number; done: boolean }
/** Rounds in a row, always one more than is heard. */
interface Chain { mix: Mix; stretch: Stretch; out: GainNode; rounds: Placed[]; clicks: AudioBufferSourceNode[]; /** The next round is being made. */ busy: boolean; over: boolean }

let chain: Chain | null = null;
/** Counts starts and stops, so what took long can tell that nobody wants it any more. */
let request = 0;
/** A speed was chosen that isn't played yet. */
let newSpeed = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let made: { project: Project; stretch: Stretch; muted: Id | null; mix: Promise<Mix>; cancel: AbortController } | null = null;

function forget(): void {
  made?.cancel.abort(new Error('Cancelled.'));
  made = null;
}
/** The mix of the stretch, rendered only when the song, the stretch or the muted track is another one. */
function mixNow(): Promise<Mix> {
  const project = song(), { stretch, muted } = usePractice.getState();
  if (made && made.project === project && made.stretch === stretch && made.muted === muted) return made.mix;
  forget();
  const cancel = new AbortController();
  const mix = syncPlayer().then(() => mixOf(project, audio, stretch, muted, {
    signal: cancel.signal,
    // It may go on after Stop, for the next Start.
    onProgress: (ready) => { if (made?.cancel === cancel && usePractice.getState().ready !== null) usePractice.setState({ ready: ready * RENDERED }); },
  }));
  const mine = made = { project, stretch, muted, mix, cancel };
  mix.catch(() => { if (made === mine) made = null; });
  return mix;
}

/** With `into`, in seconds of the song, it is entered there. Otherwise it fades in just before its beginning. */
function place(c: Chain, { buffer, lead, seconds }: Round, speed: number, at: number, into = 0): void {
  const source = new AudioBufferSourceNode(player.ctx, { buffer });
  source.connect(c.out);
  if (into) source.start(at + into / speed, lead + into / speed);
  else source.start(at - lead);
  const placed: Placed = { buffer, lead, seconds, speed, source, at, done: false };
  c.rounds.push(placed);
  const tell = () => usePractice.setState({ heard: (c.rounds.find((r) => !r.done) ?? placed).speed });
  tell();
  // The end of a sound is told also to a page in the background, where timers sleep.
  source.onended = () => {
    if (c.over) return;
    placed.done = true;
    // The last one stays, because the next follows it.
    while (c.rounds.length > 1 && c.rounds[0]!.done) c.rounds.shift();
    tell();
    void follow(c);
  };
}

/** Put rounds behind the last until one is waiting. */
async function follow(c: Chain): Promise<void> {
  if (c.busy) return;
  c.busy = true;
  try {
    while (!c.over && c.rounds.filter((r) => !r.done).length < 2) {
      const last = c.rounds.at(-1)!;
      const speed = usePractice.getState().faster ? faster(last.speed) : last.speed;
      const round = speed === last.speed ? last : await roundOf(c.mix, c.stretch, speed);
      if (c.over) return;
      place(c, round, speed, Math.max(last.at + last.seconds, player.ctx.currentTime + LEAD));
    }
  } catch (e) {
    if (!c.over) failed(e);
  } finally { c.busy = false; }
}

function end(c: Chain, at = player.ctx.currentTime): void {
  c.over = true;
  c.out.gain.cancelScheduledValues(at);
  c.out.gain.setTargetAtTime(0, at, 0.005);
  for (const s of [...c.clicks, ...c.rounds.map((r) => r.source)]) s.stop(at + 0.05);
  setTimeout(() => c.out.disconnect(), (at - player.ctx.currentTime + 0.1) * 1000);
}

/** One bar of clicks in the tempo that follows. Returns when it is over. */
function countIn(c: Chain, speed: number, now: number): number {
  const p = song(), { start } = c.stretch, beat = countLength(p), bar = barLength(p);
  const at = now + bar / speed;
  const { sound, volume } = useMetronome.getState();
  const clicks = makeClicks(player.ctx, sound);
  const level = new GainNode(player.ctx, { gain: volume });
  level.connect(c.out);
  // On the beats of the song, also when the stretch begins between two.
  for (let n = Math.ceil((start - bar) / beat - 1e-6); n * beat < start - 1e-6; n++) {
    const source = new AudioBufferSourceNode(player.ctx, { buffer: n % p.timeSignature[0] === 0 ? clicks.accent : clicks.beat });
    source.connect(level);
    source.start(Math.max(now, at + (n * beat - start) / speed));
    c.clicks.push(source);
  }
  return at;
}

/** Work out what is chosen and play it. What plays goes on until that is ready, and is taken over where it is by then. */
async function begin(): Promise<void> {
  const mine = ++request;
  const s = usePractice.getState(), { stretch } = s;
  // A round that has become faster stays so when something else was chosen.
  const speed = chain && !newSpeed ? s.heard : s.speed;
  usePractice.setState({ error: '', ready: 0, ...(!chain && { step: 'preparing' }) });
  try {
    const mix = await mixNow();
    if (mine !== request) return;
    usePractice.setState({ ready: RENDERED });
    const round = await roundOf(mix, stretch, speed);
    if (mine !== request) return;
    const { ctx } = player;
    const now = ctx.currentTime + LEAD;
    const since = chain && placeAt(chain, now) - chain.stretch.start;
    const into = chain?.stretch === stretch ? since! : 0;
    // Still counting in, it counts anew.
    const goesOn = since !== null && since >= 0;
    if (chain) end(chain, now);
    const out = new GainNode(ctx, { gain: goesOn ? 0 : 1 });
    out.connect(ctx.destination);
    const c: Chain = chain = { mix, stretch, out, rounds: [], clicks: [], busy: false, over: false };
    // Another one may have been chosen since, and waits for its turn.
    if (usePractice.getState().speed === s.speed) newSpeed = false;
    if (goesOn) {
      out.gain.setValueAtTime(0, now);
      out.gain.linearRampToValueAtTime(1, now + 0.01);
      place(c, round, speed, now - into / speed, into);
    } else place(c, round, speed, usePractice.getState().countIn ? countIn(c, speed, now) : now);
    usePractice.setState({ step: 'playing', ready: null });
    void follow(c);
  } catch (e) { if (mine === request) failed(e); }
}

/** The second of the song that sounds at a context time. During the count-in it lies before the stretch. */
function placeAt({ rounds, stretch }: Chain, time: number): number {
  const r = rounds.findLast((x) => x.at <= time) ?? rounds[0];
  return r ? Math.min(stretch.end, stretch.start + (time - r.at) * r.speed) : stretch.start;
}
/** What is heard right now, in seconds of the song. */
export const practicePosition = (): number => {
  const { stretch } = usePractice.getState();
  return chain ? Math.max(chain.stretch.start, placeAt(chain, player.ctx.currentTime - player.outputLatency)) : stretch.start;
};

function failed(e: unknown): void {
  stopPractice();
  usePractice.setState({ error: (inWords(e, 'There isn\'t enough free memory to practise this. Your song is safe.') as Error).message });
}

export function startPractice(): void {
  if (isRecording() || usePads.getState().recording !== 'off') {
    usePractice.setState({ error: 'Stop recording first, then start again.' });
    return;
  }
  stopPractice();
  // One thing at a time.
  if (useTransportState.getState().playing) transport.stop();
  stopListening();
  stopAll();
  // The browser wants this in the click itself.
  void player.unlock().catch(console.debug);
  void begin();
}
export function stopPractice(): void {
  request++;
  clearTimeout(timer);
  if (chain) end(chain);
  chain = null;
  usePractice.setState((s) => ({ step: 'idle', ready: null, heard: s.speed }));
}
/** Choose something else, also while it plays. */
export function setPractice(change: Partial<Pick<Practice, 'speed' | 'stretch' | 'muted' | 'faster' | 'countIn'>>): void {
  usePractice.setState(change);
  if ('speed' in change) newSpeed = true;
  const { step, speed } = usePractice.getState();
  if (step === 'idle') { usePractice.setState({ heard: speed, error: '' }); return; }
  if (!('speed' in change || 'stretch' in change || 'muted' in change)) return;
  clearTimeout(timer);
  timer = setTimeout(() => void begin(), REST);
}

/** As if nobody had been here: the next time begins with the loop or the playhead of then. */
export function enterPractice(): void {
  leavePractice();
  usePractice.setState(fresh());
}
export function leavePractice(): void {
  stopPractice();
  forget();
}

useTransportState.subscribe((s) => { if (usePractice.getState().step !== 'idle' && (s.playing || s.recording || s.padTake)) stopPractice(); });
useStudio.subscribe((s, old) => { if (s.project.id !== old.project.id) leavePractice(); });
