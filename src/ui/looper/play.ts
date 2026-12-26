/** The Looper at work: what is on its pads, its clock, and writing down what is played. Which loop plays when is worked out in engine/looper.ts. */
import { create } from 'zustand';
import {
  changedFrom, type Clock, contextOf, heardBetween, intoRound, jump, lineAfter, moved, type PadState, press, type StartOn, stateOf, stopFrom, type Stretch, timeOf,
} from '../../engine/looper.ts';
import { type Change, earlyStutterEnds, effectsPlayed, type Held, LooperEffects, NOTHING } from '../../engine/looper-effects.ts';
import { inWords } from '../../engine/memory.ts';
import { prepareWorklets } from '../../engine/worklet.ts';
import { barLength, beatLength } from '../../model/ops.ts';
import { useStudio } from '../../model/store.ts';
import type { Project } from '../../model/types.ts';
import { packs } from '../../sounds/catalogue.ts';
import { isBare, settingFor } from '../../sounds/fit.ts';
import type { Loop, Recording, Sound } from '../../sounds/types.ts';
import { song } from '../actions.ts';
import { plural } from '../format.ts';
import { controller } from '../midi-input.ts';
import { instead, leaving, player, syncPlayer, toast, toastError, transport, useTransportState, useView } from '../session.ts';
import { stopListening } from '../sounds/listen.ts';
import { addFiles, useMine } from '../sounds/mine.ts';
import { addPlayed, type Played, roundFrom, roundsOf } from '../sounds/put.ts';
import { showLooper, useLooper } from './state.ts';
import { type Voice, voiceFor } from './voices.ts';

/** Seconds planned in advance. More than the one second that browsers let a background tab sleep. */
const AHEAD = 2;
const TICK_MS = 25;
/** What begins sooner than this is already on its way out. */
const LEAD = 0.05;
/** Seconds the last notes ring on. */
const RING = 4;
/** In each half: the loops of a pack, and what somebody puts there. */
export const HALF = 8;

// --- Pads -----------------------------------------------------------------------------------

/** `id` stays the same for the same sound in the same place, also when another pack was there in between. */
export interface Pad { id: string; sound: Loop | Recording }
export type RecordState = 'off' | 'first pad' | 'waiting' | 'recording' | 'stopping';
interface State {
  packId: string;
  pads: (Pad | null)[];
  states: Record<string, PadState>;
  recording: RecordState;
  /** The tempo that is played, while the song says another one. */
  bpm: number | null;
  /** The stutter that is held doesn't get into the recording. */
  stutterLeftOut: boolean;
}
const padsOf = (packId: string): Pad[] => packs.find((p) => p.id === packId)!.sounds.slice(0, HALF).map((sound) => ({ id: `pack ${sound.id}`, sound: sound as Loop }));
const atFirst = (): State => ({ packId: packs[0]!.id, pads: [...padsOf(packs[0]!.id), ...Array<null>(HALF).fill(null)], states: {}, recording: 'off', bpm: null, stutterLeftOut: false });
export const usePads = create<State>(atFirst);

/** What played before ends as if its pad had been pressed. */
function setPads(pads: (Pad | null)[], packId = usePads.getState().packId): void {
  const kept = new Set(pads.map((p) => p?.id));
  const gone = usePads.getState().pads.flatMap((p) => (p && !kept.has(p.id) ? [p.id] : []));
  usePads.setState({ pads, packId });
  for (const id of gone) pending.delete(id);
  if (clock) plan(stopFrom(stretches, line(), gone)); else rest();
}
export function choosePack(packId: string): void {
  if (packId !== usePads.getState().packId) setPads([...padsOf(packId), ...usePads.getState().pads.slice(HALF)], packId);
}
export function openPack(packId: string): void {
  choosePack(packId);
  showLooper();
}
export const fitsPad = (sound: Sound): sound is Loop | Recording => sound.type !== 'single';
export function putOnPad(sound: Loop | Recording, index: number): void {
  setPads(usePads.getState().pads.with(index, { id: `${index} ${sound.id}`, sound }));
}
export const emptyPad = (index: number): void => setPads(usePads.getState().pads.with(index, null));
/** Files from the computer become sounds of one's own. The first goes on this pad, the others on empty ones: those after it, then those before. */
export async function filesToPads(files: File[], index: number): Promise<void> {
  const ids = await addFiles(files), { sounds } = useMine.getState(), { pads } = usePads.getState();
  const free = pads.flatMap((p, i) => (i >= HALF && i !== index && !p ? [i] : []));
  const to = [index, ...free.filter((i) => i > index), ...free.filter((i) => i < index)];
  const brought = ids.flatMap((id) => sounds.find((s) => s.id === id) ?? []);
  brought.slice(0, to.length).forEach((sound, i) => putOnPad(sound, to[i]!));
  const left = brought.length - to.length;
  if (left > 0) toast({ text: `There was no empty pad for ${plural(left, 'sound')}. You find ${left > 1 ? 'them' : 'it'} in Sounds, under Your sounds.` });
}
/** On the first empty pad. */
export function addToLooper(sound: Loop | Recording): void {
  const free = usePads.getState().pads.findIndex((p, i) => i >= HALF && !p);
  if (free < 0) { toast({ text: 'All 8 pads for your own choice are full. Take a sound off one of them first.' }); return; }
  putOnPad(sound, free);
  if (useView.getState().size !== 'phone') { showLooper(); return; }
  // There it would cover the sounds somebody is still choosing from.
  toast({ text: `“${sound.name}” is on pad ${free + 1} of the Looper.`, actions: [{ label: 'Open the Looper', run: showLooper }] });
}

// --- The clock ------------------------------------------------------------------------------

/** Null while nothing plays. */
let clock: Clock | null = null;
let stretches: Stretch[] = [];
/** The tempo and key that are played: the song's, or for a song without clips those of the first loop. */
let heard: Pick<Project, 'bpm' | 'key'> = { bpm: 120, key: null };
/** What the song said when that was chosen. A tempo or key that somebody sets after that wins. */
let said = heard;
function hear(next: typeof heard): void {
  const { bpm, key } = song();
  heard = next;
  said = { bpm, key };
}
const voices = new Map<string, Voice>();
/** Voices that only ring out, and until which context time. */
let ringing: { voice: Pick<Voice, 'dispose'>; until: number }[] = [];
/** Pads whose sound is still being made ready, the first one pressed first. */
const pending = new Map<string, symbol>();
let timer: ReturnType<typeof setInterval> | undefined;

let out: GainNode | null = null;
const level = (): number => useLooper.getState().volume * song().masterVolume;
let effects: LooperEffects | null = null;
function letRing(old: LooperEffects, seconds: number): void {
  old.end(now() + seconds - 0.1);
  ringing.push({ voice: old, until: now() + seconds });
}
/** Its own way to the speakers, so that nothing of it gets into the song or an export. */
function output(): AudioNode {
  if (!out) {
    out = new GainNode(player.ctx, { gain: level() });
    out.connect(player.ctx.destination);
  }
  if (effects?.bpm !== heard.bpm) {
    // What still rings goes through the old ones.
    if (effects) letRing(effects, RING);
    effects = new LooperEffects(player.ctx, heard.bpm, useHeld.getState());
    effects.output.connect(out);
    if (clock) effects.sync(clock.at, clock.time);
    if (useHeld.getState().tape) effects.stop(now(), bar() / 2);
  }
  return effects.input;
}
const turn = (): void => { out?.gain.setTargetAtTime(level(), player.ctx.currentTime, 0.01); };
useLooper.subscribe((s, old) => { if (s.volume !== old.volume) turn(); });

const playedSong = (): Project => ({ ...song(), ...heard });
const bar = (): number => barLength(playedSong());
const now = (): number => player.ctx.currentTime;
/** The next moment at which something can begin or end. */
const line = (on: StartOn = useLooper.getState().startOn): number => lineAfter(timeOf(clock!, now() + LEAD), on, beatLength(playedSong()), bar());
/** Where the bar at or after the playhead begins, at the tempo that is played. */
const barOfPlayhead = (): number => Math.ceil(transport.position() / barLength(song()) - 1e-6) * bar();
/** Whether there are bars of the song to go along with. One without clips has no beat yet: the first loop brings it. */
const follows = (): boolean => player.songAt('', now()) !== null && !isBare(song().tracks);

function startClock(): void {
  const { sampleRate } = player.ctx;
  const at = Math.ceil((now() + LEAD) * sampleRate) / sampleRate;
  clock = { at, time: follows() ? player.timeAt(at) : barOfPlayhead() };
  effects?.sync(clock.at, clock.time);
  for (const v of voices.values()) v.done = -Infinity;
  timer ??= setInterval(tick, TICK_MS);
}

/** Go along when the song starts, is moved, or its loop goes round. */
function follow(): void {
  // Right after a new tempo, the song still goes on in the old one for a moment.
  if (!clock || !follows() || now() < clock.at) return;
  const { sampleRate } = player.ctx;
  const at = Math.round(now() * sampleRate) / sampleRate, time = player.timeAt(at);
  if (Math.abs(time - timeOf(clock, at)) < 1e-7) return;
  const { by, fits } = jump(clock, at, time, bar());
  const waits = rec && rec.from! > timeOf(clock, at);
  // What was played so far is in one line up to here.
  if (rec && !waits && (by || !fits)) finish(timeOf(clock, at));
  stretches = moved(stretches, by);
  for (const v of voices.values()) v.done += by;
  clock = { at, time };
  effects?.sync(at, time);
  if (waits) { rec = { from: line('bar'), to: Infinity, shift: 0 }; changes = [heldBefore()]; }
  if (fits) return;
  const soon = now() + LEAD;
  for (const v of voices.values()) { v.cut(soon); v.done = timeOf(clock, soon); }
}

/** Another tempo or key: everything stays at its beat and goes on in the new one. */
function retune(): void {
  if (!clock) return;
  const { bpm, key, tracks } = song(), old = heard;
  hear({ bpm: isBare(tracks) && bpm === said.bpm ? old.bpm : bpm, key: key === said.key ? old.key : key });
  if (heard.bpm === old.bpm && heard.key === old.key) return;
  const at = now() + LEAD, k = old.bpm / heard.bpm;
  clock = { at, time: timeOf(clock, at) * k };
  stretches = moved(stretches, 0, k);
  if (rec) rec = { from: rec.from === null ? null : rec.from * k, to: rec.to * k, shift: rec.shift * k };
  changes = changes.map((c) => ({ ...c, time: c.time * k }));
  for (const [id, was] of [...voices]) {
    was.cut(at);
    retire(id);
    if (stretches.some((s) => s.pad === id && s.to > clock!.time)) {
      // A recording is read again for this, and may be recorded before that is done.
      Object.assign(voice(id, was.sound), { file: was.file, done: clock.time });
    }
  }
  for (const [id, r] of recorded) recorded.set(id, { ...r, round: roundFrom(r.sound, playedSong()) });
}

// --- Playing --------------------------------------------------------------------------------

function voice(id: string, sound: Loop | Recording): Voice {
  let v = voices.get(id);
  if (!v) voices.set(id, v = voiceFor(sound, playedSong(), output()));
  return v;
}
function retire(id: string): void {
  const v = voices.get(id);
  voices.delete(id);
  if (!v) return;
  ringing.push({ voice: v, until: now() + RING });
  timer ??= setInterval(tick, TICK_MS);
}

/** Hand every voice what comes next. */
function fill(): void {
  if (!clock) return;
  const to = timeOf(clock, now()) + AHEAD;
  for (const [id, v] of voices) {
    if (!v.ready) continue;
    // The page was held up for so long that the sound ran out, or a recording has only now been read.
    if (v.done < timeOf(clock, now())) v.done = timeOf(clock, now() + LEAD / 2);
    for (const s of stretches) {
      const from = Math.max(v.done, s.from), end = Math.min(to, s.to);
      if (s.pad === id && end > from) v.fill({ ...v.round, start: s.from, duration: s.to - s.from }, from, end, clock);
    }
    v.done = Math.max(v.done, to);
  }
}

/** From now on this is what plays. Only what changes is touched. */
function plan(next: Stretch[]): void {
  for (const [id, v] of voices) {
    const from = changedFrom(stretches, next, id);
    if (from === Infinity) continue;
    v.cut(contextOf(clock!, from));
    v.done = Math.min(v.done, from);
  }
  stretches = next;
  tick();
}

function tick(): void {
  try {
    retune();
    follow();
    if (rec && clock && timeOf(clock, now()) >= rec.to) finish(rec.to);
    fill();
  } catch (e) {
    // Otherwise it would fail again forty times a second.
    silence();
    toastError(inWords(e, 'There isn\'t enough free memory, so the Looper has stopped.'));
    return;
  }
  rest();
  show();
}

/** Let go of what is over. */
function rest(): void {
  const t = clock ? timeOf(clock, now()) : 0;
  if (!rec) {
    // What is still on its way through the speakers is shown as playing.
    stretches = stretches.filter((s) => s.to > t - player.outputLatency);
    if (!stretches.length) clock = null;
  }
  for (const id of [...voices.keys()]) if (!pending.has(id) && !stretches.some((s) => s.pad === id && s.to > t)) retire(id);
  ringing = ringing.filter(({ voice: v, until }) => { if (until > now()) return true; v.dispose(); return false; });
  if (clock || voices.size || ringing.length) return;
  if (effects && useHeld.getState() === NOTHING) {
    // Even silent they would go on using the processor. What was let go of just now still fades.
    letRing(effects, 0.2);
    effects = null;
    return;
  }
  clearInterval(timer);
  timer = undefined;
}

function show(): void {
  const t = clock ? timeOf(clock, now() - player.outputLatency) : 0;
  const ids = usePads.getState().pads.flatMap((p) => p?.id ?? []);
  const states = Object.fromEntries(ids.map((id) => [id, pending.has(id) ? 'waiting' : stateOf(stretches, id, t)]));
  const recording: RecordState = !rec ? 'off' : rec.from === null ? 'first pad' : t < rec.from ? 'waiting' : rec.to < Infinity ? 'stopping' : 'recording';
  const bpm = clock && heard.bpm !== song().bpm ? heard.bpm : null;
  const stutterLeftOut = !!rec && !!useHeld.getState().stutter && earlyStutterEnds(changes, rec.from ?? Infinity) === Infinity;
  const old = usePads.getState();
  if (recording !== old.recording || bpm !== old.bpm || stutterLeftOut !== old.stutterLeftOut || ids.length !== Object.keys(old.states).length || ids.some((id) => states[id] !== old.states[id])) usePads.setState({ states, recording, bpm, stutterLeftOut });
}

/** 0 to 1: how far into its round a pad is. Null when it doesn't sound. Cheap enough for every frame. */
export function progressOf(id: string): number | null {
  const v = voices.get(id);
  if (!clock || !v) return null;
  const t = timeOf(clock, now() - player.outputLatency);
  const s = stretches.find((x) => x.pad === id && x.from <= t && x.to > t);
  return s ? intoRound(t - s.from, v.round.loopLength) / v.round.loopLength : null;
}

const songRecords = (): boolean => { const { recording, padTake } = useTransportState.getState(); return recording || !!padTake; };
/** The microphone would hear the Looper. */
function mayPlay(): boolean {
  if (songRecords()) toast({ text: 'The Looper rests while the song is being recorded. Stop that recording first.' });
  return !songRecords();
}

/** One drums loop and one bass loop at a time. */
function rivalsOf({ id, sound }: Pad): string[] {
  if (!useLooper.getState().alone || (sound.kind !== 'Drums' && sound.kind !== 'Bass')) return [];
  return stretches.filter((s) => s.pad !== id && voices.get(s.pad)?.sound.kind === sound.kind).map((s) => s.pad);
}

/** Press a pad: it starts, or stops, at the next line. With nothing playing yet it starts at once. */
export async function pressPad(index: number): Promise<void> {
  const pad = usePads.getState().pads[index];
  if (!pad || !mayPlay()) return;
  // Pressed again before it was ready.
  if (pending.delete(pad.id)) { rest(); show(); return; }
  stopListening();
  const plays = stretches.some((s) => s.pad === pad.id && s.to === Infinity);
  if (!plays && !(clock && voices.get(pad.id)?.ready) && !await getReady(pad)) return;
  pending.delete(pad.id);
  const first = !clock;
  if (first) startClock();
  const at = first && !follows() ? clock!.time : line();
  if (rec) {
    keepRound(pad.id);
    rec.from ??= at;
  }
  plan(press(stretches, pad.id, at, rivalsOf(pad)));
}

/** Everything that takes time comes before the clock is read. False when the pad was let go of meanwhile. True leaves it in `pending`, so that nobody takes its place as the first. */
async function getReady({ id, sound }: Pad): Promise<boolean> {
  const mine = Symbol(id);
  let ready = false;
  pending.set(id, mine);
  show();
  try {
    await Promise.all([player.unlock(), prepareWorklets(player.ctx), sound.type === 'audio' && sound.measure?.()]);
    if (pending.get(id) !== mine) return false;
    // Pads pressed together share what the first one brings.
    if (!clock && pending.keys().next().value === id) hear(settingFor(sound, song()));
    else heard = { ...heard, key: heard.key ?? settingFor(sound, song()).key };
    let made: Voice | undefined;
    // Again when another tempo or key came while a recording was read.
    while (pending.get(id) === mine && (!made || made !== voices.get(id))) {
      made = voice(id, sound);
      await made.loaded;
    }
    return ready = pending.get(id) === mine;
  } catch (e) {
    if (pending.get(id) !== mine) return false;
    throw e;
  } finally {
    if (!ready) {
      if (pending.get(id) === mine) pending.delete(id);
      // Kept, it would play in an old tempo the next time, or fail again.
      rest();
      show();
    }
  }
}

export function stopAll(): void {
  letGo();
  pending.clear();
  if (clock) plan(stopFrom(stretches, line()));
  else { rest(); show(); }
}

// --- Effects --------------------------------------------------------------------------------

export const useHeld = create<Held>(() => NOTHING);
/** Hold an effect, move it, or let go of it. */
export function hold(change: Partial<Held>): void {
  const was = useHeld.getState(), next = { ...was, ...change }, at = now();
  const held = next.filter || next.gate || next.stutter || next.tape ? next : NOTHING;
  // As it is, not a copy: `NOTHING` itself says that nothing is held.
  useHeld.setState(held, true);
  effects?.change(held, at);
  if (held.tape && !was.tape) effects?.stop(at, bar() / 2);
  if (!held.tape && was.tape) effects?.start(clock ? contextOf(clock, line('beat')) : at);
  // After a new tempo the one from before is still going round.
  if (!held.stutter && was.stutter) for (const { voice: v } of ringing) if (v instanceof LooperEffects) v.end(at);
  if (rec) { note(held); show(); }
  if (effects && held === NOTHING) timer ??= setInterval(tick, TICK_MS);
}
/** Which fields stay as they are without a hand on them. */
export const useLocks = create(() => ({ filter: false, gate: false }));
/** Let go of everything, Hold included. */
export function letGo(): void {
  useLocks.setState({ filter: false, gate: false });
  hold(NOTHING);
}
/** Let go of what only a hand holds. */
export function handsOff(): void {
  const { filter, gate } = useLocks.getState();
  hold({ stutter: null, tape: false, ...(!filter && { filter: null }), ...(!gate && { gate: null }) });
}

// --- Recording ------------------------------------------------------------------------------

/** In looper time. `from` is null until the first pad. `shift` leads to where it goes in the song, when the song stood still and the looper had gone on. */
let rec: { from: number | null; to: number; shift: number } | null = null;
/** What the clips are made of, also after its pad holds something else. */
const recorded = new Map<string, Pick<Voice, 'sound' | 'round' | 'file'>>();
/** What was held from when on, in looper time. */
let changes: Change[] = [];
const heldBefore = (): Change => ({ time: -Infinity, held: useHeld.getState() });
/** Automation moves a hundred times a second, and a hand on a pad doesn't need even that. */
const FINE = 0.02;
function note(held: Held): void {
  if (!clock) { changes = [heldBefore()]; return; }
  const time = timeOf(clock, now()), last = changes.at(-1);
  const goesOn = last && time - last.time < FINE && !last.held.filter === !held.filter && !last.held.gate === !held.gate && last.held.stutter === held.stutter;
  if (goesOn) last.held = held; else changes.push({ time, held });
}
function keepRound(id: string): void {
  const v = voices.get(id);
  if (v) recorded.set(id, { sound: v.sound, round: v.round, file: v.file });
}

/** The song's own loop would play one part of it again and again under what is recorded in one line. */
function restLoop(resting: boolean): void {
  if (instead.loops === !resting) return;
  instead.loops = !resting;
  if (song().loop.enabled) void syncPlayer();
}

/** Record what is played on the pads from the next bar or the first pad on, or stop, which puts it into the song. */
export function recordOrStop(): void {
  if (rec) { stopRecording(); return; }
  if (!mayPlay()) return;
  stopListening();
  if (!clock && follows()) {
    hear({ bpm: song().bpm, key: song().key });
    startClock();
  }
  rec = { from: clock && line('bar'), to: Infinity, shift: 0 };
  if (rec.from !== null && !follows()) rec.shift = barOfPlayhead() - rec.from;
  changes = [heldBefore()];
  recorded.clear();
  for (const id of voices.keys()) keepRound(id);
  restLoop(true);
  if (clock) tick(); else show();
}

function stopRecording(): void {
  // It is on its way.
  if (rec!.to < Infinity) return;
  const end = clock && line();
  if (rec!.from === null || end! <= rec!.from) { drop(); if (clock) tick(); else show(); return; }
  rec!.to = end!;
  pending.clear();
  plan(stopFrom(stretches, end!));
}
function drop(): void {
  rec = null;
  recorded.clear();
  restLoop(false);
}

/** Put what was played up to `to` into the song. */
function finish(to: number): void {
  const { from, shift } = rec!, all = stretches, made = new Map(recorded), held = changes;
  const until = Math.min(to, rec!.to);
  drop();
  if (from === null || until <= from) return;
  const parts = heardBetween(all, from, until, (id) => made.get(id)!.round.loopLength);
  if (!parts.length) { toast({ text: 'No loop was played, so there is nothing to put into the song.' }); return; }
  addPlayed([...made].flatMap(([id, { round, ...of }]): Played[] => {
    const clips = parts.filter((p) => p.pad === id).flatMap((p) => roundsOf(round, { ...p, start: p.start + shift }));
    return clips.length ? [{ ...of, clips }] : [];
  }), heard, useLooper.getState().volume, () => effectsPlayed(held, from, until, shift));
  toast({ text: 'What you played is in the song. Undo takes all of it back.' });
}

// --- The end --------------------------------------------------------------------------------

/** Quiet within a few milliseconds, and nothing left behind. */
function silence(): void {
  if (rec) drop();
  clearInterval(timer);
  timer = undefined;
  clock = null;
  stretches = [];
  pending.clear();
  const old = out, all = [...voices.values(), ...ringing.map((r) => r.voice), ...(effects ? [effects] : [])];
  out = effects = null;
  letGo();
  voices.clear();
  ringing = [];
  old?.gain.setTargetAtTime(0, now(), 0.01);
  if (old) setTimeout(() => { for (const v of all) v.dispose(); old.disconnect(); }, 100);
  show();
}
/** The panel closes, or the song: what was recorded so far is kept. */
export function leave(): void {
  try { if (rec && clock) { retune(); finish(timeOf(clock, now())); } } finally { silence(); }
}

leaving.finish = () => { if (rec) leave(); };
useTransportState.subscribe((s, old) => { if (songRecords() && (s.recording !== old.recording || s.padTake !== old.padTake)) leave(); });
useStudio.subscribe((s, old) => {
  if (s.project.id !== old.project.id) {
    // By now it is another song, where nothing of this belongs.
    if (rec) drop();
    silence();
    usePads.setState(atFirst());
  } else if (s.project.masterVolume !== old.project.masterVolume) turn();
});

/** Whether the panel has the focus: then the keys and the MIDI pads are for it. */
export const hands = { here: false };
const FIRST_NOTE = 36;
controller.pad = (pitch) => {
  if (!hands.here || pitch < FIRST_NOTE || pitch >= FIRST_NOTE + 2 * HALF) return false;
  pressPad(pitch - FIRST_NOTE).catch(toastError);
  return true;
};
