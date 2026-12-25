/**
 * Knobs, faders and buttons of a MIDI controller, moving what is on screen. Loaded when somebody maps something.
 *
 * Controls carry `data-midi` with what they are, by id: `track/<id>/volume`. A mapping is kept by place instead,
 * `track:3:volume`, so it works in every song.
 */
import { create } from 'zustand';
import type { AutomationPoint, Id, Project, Track } from '../model/types.ts';
import { lane } from '../model/types.ts';
import { automationAt, clamp, findTrack, straightPoints, updateEffect, updateTrack } from '../model/ops.ts';
import { useStudio } from '../model/store.ts';
import { effectById } from '../effects/registry.ts';
import { currentTrack, edit, endGesture, inOneStep, run, setPan, setVolume, song, toggleLoop, toggleMute, toggleSolo, writeAutomation } from './actions.ts';
import { putPoint } from './dock/chain.ts';
import { changeChain, changeTrack, instrumentOf } from './dock/shared.tsx';
import { controller, MAP_KEY } from './midi-input.ts';
import { fromPosition, type Range, toPosition } from './range.ts';
import { arm, toggleRecording } from './recording.ts';
import { transport, useTransportState, useView } from './session.ts';
import { playOrStop } from './shortcuts.ts';

/**
 * What sends: `cc:21:1:Launch Control` or `note:36:1:Launch Control`, with the channel and the device's name. Kept
 * mappings may lack the name, and then listen to every device. An endless knob is kept as `rel` or `mid` instead of `cc`.
 */
type Source = string;
interface MapState { map: Record<string, Source>; /** The place that takes the next knob moved. */ waiting: string | null }

function saved(): Record<string, Source> {
  try {
    const map: unknown = JSON.parse(localStorage.getItem(MAP_KEY) ?? '{}');
    return Object.fromEntries(Object.entries(map ?? {}).filter(([, s]) => typeof s === 'string' && /^(cc|rel|mid|note):\d+:\d+(:|$)/.test(s)));
  } catch { return {}; }
}
export const useMap = create<MapState>(() => ({ map: saved(), waiting: null }));
function keep(map: Record<string, Source>): void {
  useMap.setState({ map, waiting: null });
  localStorage.setItem(MAP_KEY, JSON.stringify(map));
}
export const forgetAll = (): void => keep({});

/** "CC 21", with the channel when it isn't the first. */
export function sourceName(source: Source): string {
  const [kind, number, channel] = source.split(':');
  return `${kind === 'note' ? 'Note' : 'CC'} ${number}${channel === '1' ? '' : ` ch ${channel}`}`;
}

// --- From what is on screen to its place, and back ------------------------------------------

/** Null when it is no longer in the song. */
export function placeOf(midi: string, p: Project = song()): string | null {
  const [kind, id, ...rest] = midi.split('/') as [string, string, ...string[]];
  const at = (list: readonly { id: Id }[], x = id) => list.findIndex((y) => y.id === x) + 1;
  const place = (n: number, ...more: (string | number)[]) => (n ? [kind, n, ...more].join(':') : null);
  if (kind === 'track') {
    if (rest[0] !== 'send') return place(at(p.tracks), rest[0]!);
    const bus = at(p.buses, rest[1]);
    return bus ? place(at(p.tracks), 'send', bus) : null;
  }
  if (kind === 'bus') return place(at(p.buses), rest[0]!);
  if (kind === 'fx') {
    const track = p.tracks.find((t) => at(t.effects));
    const bus = p.buses.findIndex((b) => at(b.effects));
    // The dock shows the chosen track, so that is whose effect is meant, in every song.
    if (track) return place(at(track.effects), rest[0]!);
    return bus < 0 ? null : `bus:${bus + 1}:fx:${at(p.buses[bus]!.effects)}:${rest[0]}`;
  }
  return midi.replaceAll('/', ':');
}

const BUTTONS: Record<string, () => void> = {
  play: playOrStop,
  stop: () => { if (useTransportState.getState().recording) run(toggleRecording()); else transport.stop(); },
  record: () => run(toggleRecording()),
  loop: toggleLoop,
};
/** What a place that is pressed does, or undefined for one that is turned. */
export function buttonAt(place: string): (() => void) | undefined {
  const [, n, what] = /^track:(\d+):(mute|solo|arm)$/.exec(place) ?? [];
  if (!n) return Object.hasOwn(BUTTONS, place) ? BUTTONS[place] : undefined;
  return () => {
    const t = song().tracks[Number(n) - 1];
    if (!t) return;
    if (what === 'arm') void arm(t); else (what === 'mute' ? toggleMute : toggleSolo)(t.id);
  };
}

/** `id` tells this control from the one that has its place after another track is chosen. */
interface Control extends Range { id: string; value: number; set(v: number): void }

const FADER = { min: 0, max: 2, curve: 'gain' } as const;
const PART = { min: 0, max: 1 } as const;
const now = (points: readonly AutomationPoint[] | undefined, still: number) => (points && automationAt(points, transport.position())) ?? still;

/** What a place that is turned stands for in the open song. Null when the song has nothing there, or automation is in charge. */
export function controlAt(place: string): Control | null {
  const p = song();
  const [kind, a, b, c, d] = place.split(':') as [string, string, string, string, string];
  if (kind === 'master') return { ...FADER, id: 'master', value: p.masterVolume, set: (masterVolume) => edit('Change master volume', (x) => ({ ...x, masterVolume }), 'master') };
  if (kind === 'mastering') return masteringControl(p, a);
  if (kind === 'track') {
    const t = p.tracks[Number(a) - 1];
    return t ? trackControl(p, t, b, c) : null;
  }
  if (kind === 'bus') {
    const bus = p.buses[Number(a) - 1];
    if (!bus) return null;
    if (b === 'fx') return effectControl(bus, Number(c), d);
    return { ...FADER, id: bus.id, value: bus.returnLevel, set: (returnLevel) => edit('Change return level', (x) => ({ ...x, buses: x.buses.map((y) => (y.id === bus.id ? { ...y, returnLevel } : y)) }), `bus ${bus.id}`) };
  }
  const t = currentTrack();
  if (!t) return null;
  if (kind === 'fx') return effectControl(t, Number(a), b);
  if (kind === 'fxMix') {
    const key = `fxMix ${t.id}`;
    const points = t.automation[lane.fxMix];
    return { ...PART, id: key, value: now(points, t.fxMix), set: (v) => {
      if (writeAutomation(t.id, lane.fxMix, v, key)) return;
      if (points?.length) edit('Change effects mix', (x) => putPoint(x, t.id, lane.fxMix, transport.position(), v), key);
      else changeTrack('Change effects mix', t.id, (x) => ({ ...x, fxMix: v }), key);
    } };
  }
  if (kind === 'tuning') {
    const { autoPitch } = t;
    if (!autoPitch || (a !== 'strength' && a !== 'mix')) return null;
    return { ...PART, id: `${t.id} ${a}`, value: autoPitch[a], set: (v) => changeTrack(`Change tuning ${a}`, t.id, (x) => ({ ...x, autoPitch: x.autoPitch && { ...x.autoPitch, [a]: v } }), `tuning-${a}-${t.id}`) };
  }
  if (kind !== 'sound' || t.kind === 'audio') return null;
  const instrument = instrumentOf(t);
  const def = instrument.params.find((x) => x.key === a);
  if (def?.type !== 'number') return null;
  return { min: def.min, max: def.max, curve: def.curve, id: `${t.id} ${instrument.id} ${a}`, value: Number(t.instrument?.params[a] ?? def.default), set: (v) => changeTrack('Change sound', t.id, (x) => (
    { ...x, instrument: { ...x.instrument, id: x.instrument?.id ?? instrument.id, params: { ...x.instrument?.params, [a]: v } } }
  ), `sound-${a}-${t.id}`) };
}

function masteringControl(p: Project, key: string): Control | null {
  const ranges: Record<string, Range> = { intensity: PART, input: { min: 0, max: 4, curve: 'gain' }, low: { min: -12, max: 12 }, mid: { min: -12, max: 12 }, high: { min: -12, max: 12 } };
  const m = p.mastering;
  if (!m || !Object.hasOwn(ranges, key)) return null;
  return { ...ranges[key]!, id: key, value: m[key as 'low'], set: (v) => edit('Change mastering', (x) => (x.mastering ? { ...x, mastering: { ...x.mastering, [key]: v } } : x), `mastering ${key}`) };
}

function trackControl(p: Project, t: Track, what: string, n: string): Control | null {
  const bus = what === 'send' ? p.buses[Number(n) - 1] : undefined;
  const key = what === 'send' ? bus && lane.send(bus.id) : what === 'volume' || what === 'pan' ? what : undefined;
  const points = key ? straightPoints(key, t.automation[key] ?? []) : undefined;
  // The fader on screen is locked as well while its lane is in charge.
  if (!key || (points?.length && !useView.getState().armedAutomation.has(t.id))) return null;
  const id = `${t.id} ${key}`;
  if (what === 'pan') return { min: -1, max: 1, id, value: now(points, t.pan), set: (v) => setPan(t.id, v) };
  if (!bus) return { ...FADER, id, value: now(points, t.volume), set: (v) => setVolume(t.id, v) };
  const merge = `send ${t.id} ${bus.id}`;
  return { ...FADER, id, value: now(points, t.sends.find((s) => s.busId === bus.id)?.level ?? 0), set: (level) => {
    if (writeAutomation(t.id, key, level, merge)) return;
    edit('Change send', (x) => updateTrack(x, t.id, (y) => ({ ...y, sends: [...y.sends.filter((s) => s.busId !== bus.id), ...(level > 0 ? [{ busId: bus.id, level }] : [])] })), merge);
  } };
}

/** A setting of the nth effect of a track or bus; the same steps as a drag in the dock. */
function effectControl(owner: Pick<Track, 'id' | 'effects'> & Partial<Pick<Track, 'automation'>>, n: number, key: string): Control | null {
  const effect = owner.effects[n - 1];
  const def = effect && effectById(effect.type)?.params.find((x) => x.key === key);
  if (def?.type !== 'number') return null;
  const at = lane.effect(effect!.id, key);
  const points = owner.automation?.[at];
  const label = `Change ${def.label.toLowerCase()}`;
  const merge = `${effect!.id} ${label}`;
  return { min: def.min, max: def.max, curve: def.curve, id: at, value: now(points, Number(effect!.params[key] ?? def.default)), set: (v) => {
    if (owner.automation && writeAutomation(owner.id, at, v, merge)) return;
    if (points?.length) { edit(label, (p) => putPoint(p, owner.id, at, transport.position(), v), merge); return; }
    changeChain(label, owner.id, (p) => {
      const e = findTrack(p, owner.id)?.effects.find((x) => x.id === effect!.id);
      return e ? updateEffect(p, owner.id, e.id, { params: { ...e.params, [key]: v } }) : p;
    }, merge);
  } };
}

// --- Messages -------------------------------------------------------------------------------

/** Close enough to take over, a little more than one step of a controller. */
const NEAR = 1.5 / 127;
/** Milliseconds a knob may rest before its next move is another undo step. */
const REST = 700;
interface Hand { at: number; id: string; holds: boolean; set: number; time: number }
const hands = new Map<string, Hand>();
const STEP = 'midi';
let timer: ReturnType<typeof setTimeout> | undefined;

/** Everything turned until all knobs rest is one undo step, so two hands on two knobs don't fill the history. */
function set(control: Control, position: number): void {
  inOneStep(() => control.set(fromPosition(position, control)), STEP);
  clearTimeout(timer);
  // Unless something else is being dragged by then.
  timer = setTimeout(() => { if (useStudio.getState().mergeKey === STEP) endGesture(); }, REST);
}

/** Move what a knob is mapped to, once the knob has reached the value it shows. */
function turn(place: string, position: number): void {
  const control = controlAt(place);
  if (!control) { hands.delete(place); return; }
  const shown = toPosition(control.value, control);
  const old = hands.get(place);
  const time = performance.now();
  const same = old?.id === control.id;
  // Under automation the value moves on its own between two moves of one sweep.
  const kept = same && old!.holds && (time - old!.time < REST || Math.abs(shown - old!.set) < 1e-6);
  const passed = same && (old!.at - shown) * (position - shown) <= 0;
  const holds = kept || passed || Math.abs(position - shown) <= NEAR;
  hands.set(place, { at: position, id: control.id, holds, set: position, time });
  if (holds) set(control, position);
}

// Endless knobs don't say where they are but how far they went, in one of two ways.
const ENDLESS: Record<string, { sends(v: number): boolean; steps(v: number): number }> = {
  /** 1 to 7 is up, 127 down to 121 is down. */
  rel: { sends: (v) => (v >= 1 && v <= 7) || v >= 121, steps: (v) => (v < 64 ? v : v - 128) },
  /** 65 is up, 63 is down. */
  mid: { sends: (v) => v === 63 || v === 65, steps: (v) => v - 64 },
};
/** What kind of knob sends these values, or null while it could still be either. */
function kindOf(values: number[]): string | null {
  const kind = Object.keys(ENDLESS).find((k) => values.every(ENDLESS[k]!.sends));
  if (!kind) return 'cc';
  // A knob with ends doesn't say the same twice in a row, nor does it leap from one end to the other.
  const endless = values.some((v, i) => i > 0 && (v === values[i - 1] || Math.abs(v - values[i - 1]!) > 100));
  return endless && values.length > 2 ? kind : null;
}

const sent = (kept: Source): Source => kept.replace(/^(rel|mid):/, 'cc:');
const hears = (kept: Source, source: Source): boolean => sent(kept) === source || (kept.split(':').length === 3 && source.startsWith(`${sent(kept)}:`));
const mappedTo = (source: Source) => Object.entries(useMap.getState().map).filter(([, kept]) => hears(kept, source));
const sourceOf = (kind: 'cc' | 'note', number: number, channel: number, device?: string): Source => [kind, number, channel, ...(device ? [device] : [])].join(':');
/** What the knob moved so far while a control waits for one. */
let heard: { source: Source; values: number[] } = { source: '', values: [] };

/** One knob does one thing: whatever it moved before is free again. */
function learn(place: string, source: Source): void {
  const { map } = useMap.getState();
  hands.delete(place);
  keep({ ...Object.fromEntries(Object.entries(map).filter(([, s]) => !hears(s, sent(source)))), [place]: source });
}

/** Choose a control for the next knob, or take its mapping away. */
export function choose(place: string): void {
  const { map, waiting } = useMap.getState();
  heard = { source: '', values: [] };
  if (map[place]) keep(Object.fromEntries(Object.entries(map).filter(([p]) => p !== place)));
  else useMap.setState({ waiting: waiting === place ? null : place });
}

controller.note = (pitch, channel, device) => {
  const source = sourceOf('note', pitch, channel, device);
  const { waiting } = useMap.getState();
  if (waiting && buttonAt(waiting)) { learn(waiting, source); return true; }
  const mapped = mappedTo(source);
  for (const [place] of mapped) buttonAt(place)?.();
  return mapped.length > 0;
};
controller.control = (number, value, channel, device) => {
  const source = sourceOf('cc', number, channel, device);
  const raw = Math.round(value * 127);
  const { waiting } = useMap.getState();
  if (waiting && buttonAt(waiting)) {
    // A button reports its press and its release; only the press counts.
    if (value === 1) learn(waiting, source);
    return;
  }
  if (waiting) {
    if (heard.source !== source) heard = { source, values: [] };
    heard.values.push(raw);
    const kind = kindOf(heard.values);
    if (kind) learn(waiting, source.replace('cc', kind));
    return;
  }
  for (const [place, kept] of mappedTo(source)) {
    const press = buttonAt(place);
    const endless = ENDLESS[kept.split(':')[0]!];
    if (press) { if (value === 1) press(); }
    else if (!endless) turn(place, value);
    else {
      const control = controlAt(place);
      if (control) set(control, clamp(toPosition(control.value, control) + endless.steps(raw) / 127, 0, 1));
    }
  }
};
