/**
 * Playing live. Letter keys, on-screen keys and MIDI keyboards all come through here, where one key can become a chord or
 * an arpeggio, be held by a pedal, or get a fixed velocity. What goes on to the player is what sounds, so that is recorded.
 */
import { create } from 'zustand';
import type { Id } from '../model/types.ts';
import { clamp, findTrack, MIN_LENGTH } from '../model/ops.ts';
import { useStudio } from '../model/store.ts';
import {
  ARP_PATTERNS, arpNote, arpTime, CHORD_SIZES, type ChordSize, keyScale, LIVE_CHORDS, type LiveChord, liveChord, NOTE_LENGTHS, noteLength,
} from './dock/music.ts';
import type { RollState } from './dock/rollState.ts';
import { playsKeys } from './dock/shared.tsx';
import { passesOf } from './passes.ts';
import { noteOff, noteOn, onLiveNote, player, tellNote, touch } from './session.ts';

/** How somebody plays. Remembered on this computer, because it belongs to the player and not to the song. */
export interface Playing {
  chord: LiveChord;
  size: ChordSize;
  arp: RollState['arp'] & { on: boolean };
  /** Every key is as loud as `velocity`, 1..127. */
  fixed: boolean;
  velocity: number;
  sustain: boolean;
  /** What the letter keys are: a piano, or the steps of the song's key. */
  layout: 'piano' | 'scale';
}
interface State extends Playing {
  /** The key that holds notes while it is down. */
  tab: boolean;
  last: { pitch: number; velocity: number } | null;
}

const KEY = 'openlab:playing';
const standard: Playing = {
  chord: 'off', size: 'triad', arp: { on: false, pattern: 'up', rate: '1/16', length: 0.8, swing: 0 }, fixed: false, velocity: 100, sustain: false, layout: 'piano',
};
/** What was saved, as far as it makes sense. */
function saved(): Playing {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Playing>;
    const one = <T extends string>(list: readonly { value: T }[], value: unknown, or: T): T => list.find((x) => x.value === value)?.value ?? or;
    const number = (value: unknown, min: number, max: number, or: number) => (Number.isFinite(value) ? clamp(value as number, min, max) : or);
    const { arp } = standard;
    return {
      chord: one(LIVE_CHORDS, s.chord, 'off'), size: one(CHORD_SIZES, s.size, 'triad'),
      arp: {
        on: s.arp?.on === true, pattern: one(ARP_PATTERNS, s.arp?.pattern, arp.pattern), rate: one(NOTE_LENGTHS, s.arp?.rate, arp.rate),
        length: number(s.arp?.length, 0, 1.5, arp.length), swing: number(s.arp?.swing, 0, 1, arp.swing),
      },
      fixed: s.fixed === true, velocity: Math.round(number(s.velocity, 1, 127, standard.velocity)), sustain: s.sustain === true,
      layout: s.layout === 'scale' ? 'scale' : 'piano',
    };
  } catch { return standard; }
}
export const usePlaying = create<State>(() => ({ ...saved(), tab: false, last: null }));
const now = usePlaying.getState;
touch.velocity = (played) => (now().fixed ? now().velocity / 127 : played);

export function setPlaying(change: Partial<Playing>): void {
  const old = now();
  usePlaying.setState(change);
  const { tab, last, ...kept } = now();
  localStorage.setItem(KEY, JSON.stringify(kept));
  // The keys still down were pressed for something else.
  if (old.chord !== kept.chord || old.size !== kept.size || old.layout !== kept.layout || old.arp.on !== kept.arp.on) silence();
  else letGo();
}

// --- Keys -----------------------------------------------------------------------------------

interface Key {
  /** Who plays it: the letters, the screen or one MIDI keyboard. */
  hand: string;
  /** The pedal it listens to. */
  pedal: string;
  trackId: Id;
  /** What it sounds: itself, or a chord. */
  notes: number[];
  velocity: number;
  down: boolean;
  arp: boolean;
}
const keys = new Map<string, Key>();
/** The pedals that are down. */
const pedals = new Set<string>();
const isHeld = (k: Key): boolean => k.down || now().sustain || now().tab || pedals.has(k.pedal);
const song = () => useStudio.getState().project;

export function press(hand: string, trackId: Id, pitch: number, velocity: number, pedal = hand): void {
  lift(hand, pitch, true);
  const track = findTrack(song(), trackId);
  if (!track) return;
  const { chord, size, arp } = now();
  const plain = !playsKeys(track);
  const key: Key = {
    hand, pedal, trackId, down: true, velocity: touch.velocity(velocity), arp: arp.on && !plain,
    notes: plain ? [pitch] : liveChord(pitch, chord, size, keyScale(song().key)),
  };
  if (!key.arp) for (const p of key.notes) if (soundsOn(trackId, p)) noteOff(trackId, p);
  keys.set(`${hand} ${pitch}`, key);
  if (key.arp) startArp(trackId);
  else for (const p of key.notes) noteOn(trackId, p, key.velocity);
  usePlaying.setState({ last: { pitch, velocity: key.velocity } });
}
/** Let go of a key. A pedal keeps it sounding, unless it ends `now`. */
export function lift(hand: string, pitch: number, now = false): void {
  const id = `${hand} ${pitch}`;
  const key = keys.get(id);
  if (!key) return;
  key.down = false;
  if (now || !isHeld(key)) end(id, key);
}
export function setPedal(pedal: string, down: boolean): void {
  if (down) pedals.add(pedal); else pedals.delete(pedal);
  letGo();
}
export function holdTab(tab: boolean): void {
  usePlaying.setState({ tab });
  letGo();
}
/** End what no key and no pedal holds any more. */
function letGo(): void {
  for (const [id, key] of keys) if (!isHeld(key)) end(id, key);
}
const soundsOn = (trackId: Id, pitch: number): boolean => [...keys.values()].some((k) => !k.arp && k.trackId === trackId && k.notes.includes(pitch));
function end(id: string, key: Key): void {
  keys.delete(id);
  const { trackId } = key;
  if (!key.arp) { for (const p of key.notes) if (!soundsOn(trackId, p)) noteOff(trackId, p); } // Two chords can share a note.
  else if (![...keys.values()].some((k) => k.arp && k.trackId === trackId)) arps.delete(trackId);
}

/** Stop everything that sounds, pedal or not, or only the keys that `which` chooses. */
export function silence(which?: (key: Key) => boolean): void {
  if (!which) {
    pedals.clear();
    if (now().tab) usePlaying.setState({ tab: false });
  }
  for (const [id, key] of keys) if (!which || which(key)) end(id, key);
  for (const s of steps) if (!arps.has(s.trackId)) cut(s);
  steps = steps.filter((s) => arps.has(s.trackId));
  endTimer();
}

// A key that comes up while another window has the keyboard is never heard of here.
if (typeof window !== 'undefined') window.addEventListener('blur', () => silence());
useStudio.subscribe((s, old) => {
  if (s.project === old.project || !(keys.size || steps.length)) return;
  if (s.project.id !== old.project.id) { silence(); return; }
  const gone = (x: { trackId: Id }) => !findTrack(s.project, x.trackId);
  if ([...keys.values(), ...steps].some(gone)) silence(gone);
});
// Pads and the keys of the piano roll sound without coming through here.
onLiveNote((n) => { if (n.on && n.at === undefined && !soundsOn(n.trackId, n.pitch)) usePlaying.setState({ last: { pitch: n.pitch, velocity: n.velocity } }); });

// --- Arpeggios ------------------------------------------------------------------------------

/**
 * Seconds that steps are given to the player in advance, and how often that is looked after. A step can't be taken back
 * without a tick once the player has it, so the last one may still come this long after the keys are up.
 */
const AHEAD = 0.06 + player.buffer;
const EVERY_MS = 15;
/** A step that a busy page missed by less than this still plays. */
const LATE = 0.15;
/** Seconds within which a step counts as being on the edge of a stretch of time. */
const EDGE = 1e-4;

interface Arp {
  /** Whether it keeps to the beat of the song, or counts from `origin` because the song stands still. */
  rolling: boolean;
  origin: number;
  /** Context time up to which its steps are planned, and of its latest one. */
  from: number;
  last: number;
  count: number;
}
interface Step {
  trackId: Id;
  pitch: number;
  velocity: number;
  from: number;
  to: number;
  /** Song position, or null while the song stands still. */
  time: number | null;
  begun: boolean;
  release(at: number): void;
}
const arps = new Map<Id, Arp>();
let steps: Step[] = [];
let timer: ReturnType<typeof setInterval> | undefined;

/** The steps between two context times, when `songAt` says where the song is: `at` in context time, `time` in the song. */
export function arpSteps(songAt: (at: number) => number, from: number, to: number, rate: number, swing: number): { at: number; time: number }[] {
  return passesOf(songAt, from, to).flatMap(({ start, length, at }) => {
    const found = [];
    for (let i = Math.floor(start / rate) - 1; ; i++) {
      const time = arpTime(i, { rate, swing });
      if (time >= start + length - EDGE) return found;
      if (time >= start - EDGE * 1.2) found.push({ at: from + at + time - start, time });
    }
  });
}

function startArp(trackId: Id): void {
  if (arps.has(trackId)) return;
  const at = player.ctx.currentTime;
  arps.set(trackId, { rolling: player.songAt(trackId, at) !== null, origin: at, from: at, last: -Infinity, count: 0 });
  timer ??= setInterval(run, EVERY_MS);
  run();
}

function run(): void {
  const at = player.ctx.currentTime;
  tell(player.heard);
  const { pattern, length, swing, ...arp } = now().arp;
  const rate = noteLength(arp.rate, song().bpm);
  for (const [trackId, a] of arps) {
    const rolling = player.songAt(trackId, at) !== null;
    if (rolling !== a.rolling) {
      a.rolling = rolling;
      a.origin = Math.max(at, a.last + rate);
      a.from = rolling ? Math.max(at, a.last + rate / 2) : a.origin;
    }
    const to = at + AHEAD;
    if (to <= a.from) continue;
    const from = Math.max(a.from, at - LATE);
    a.from = to;
    const chord = new Map([...keys.values()].flatMap((k) => (k.arp && k.trackId === trackId ? k.notes.map((pitch) => [pitch, { pitch, velocity: k.velocity }] as const) : [])));
    for (const step of arpSteps((t) => (rolling ? player.songAt(trackId, t)! : t - a.origin), from, to, rate, swing)) {
      if (step.at < a.last + 1e-3) continue;
      a.last = step.at;
      strike(trackId, arpNote([...chord.values()], pattern, a.count++), Math.max(step.at, at), Math.max(MIN_LENGTH, rate * length), rolling ? step.time : null);
    }
  }
  endTimer();
}
function endTimer(): void {
  if (arps.size || steps.length) return;
  clearInterval(timer);
  timer = undefined;
}

function strike(trackId: Id, { pitch, velocity }: { pitch: number; velocity: number }, from: number, length: number, time: number | null): void {
  for (const s of steps) if (s.trackId === trackId && s.pitch === pitch && s.to > from) { s.release(from); s.to = from; }
  const release = player.noteAt(trackId, pitch, velocity, from, length) ?? (() => {});
  steps.push({ trackId, pitch, velocity, from, to: from + length, time, begun: false, release });
}

/** Report the steps that are heard by now, so the keys light up in time and only what was heard is recorded. */
function tell(heard: number): void {
  const due = steps.flatMap((s) => [...(s.begun ? [] : [{ s, on: true, at: s.from }]), { s, on: false, at: s.to }]).filter((e) => e.at <= heard);
  for (const { s, on } of due.sort((a, b) => a.at - b.at || Number(a.on) - Number(b.on))) {
    if (on) { s.begun = true; tellNote({ on, trackId: s.trackId, pitch: s.pitch, velocity: s.velocity, at: s.time }); } else tellEnd(s);
  }
  steps = steps.filter((s) => s.to > heard);
}
const tellEnd = (s: Step): void => tellNote({ on: false, trackId: s.trackId, pitch: s.pitch, velocity: 0, at: s.time === null ? null : player.songAt(s.trackId, s.to) });
function cut(s: Step): void {
  s.to = Math.min(s.to, player.ctx.currentTime);
  s.release(s.to);
  if (s.begun) tellEnd(s);
}
