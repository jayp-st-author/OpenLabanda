/** Where recordings come from: which tracks are armed, the input of each, and hearing yourself. */
import { create } from 'zustand';
import type { Id, Track } from '../model/types.ts';
import { findTrack } from '../model/ops.ts';
import { useStudio } from '../model/store.ts';
import { Monitor } from '../engine/monitor.ts';
import { Recorder } from '../engine/recorder.ts';
import { song } from './actions.ts';
import { startMidi } from './midi-input.ts';
import { inputLost } from './recording.ts';
import { player, toast, toastError, useTransportState } from './session.ts';

/** The first input in use. Sampler pads and the tuner listen to it too. */
export let recorder = new Recorder(player.ctx, player.buffer);
/** That one, and one more for each further device that armed tracks use. */
const all = [recorder];
export const recorders = (): readonly Recorder[] => all;
const capturing = (): boolean => recorders().some((r) => r.recording);
/** A song recording, up to its clips being on the tracks, or one for a sampler pad. */
export const isRecording = (): boolean => {
  const { recording, padTake } = useTransportState.getState();
  return recording || !!padTake || recorders().some((r) => r.recording || r.unfinished);
};

export interface TrackInput {
  /** Empty for the browser's default input. */
  deviceId: string;
  /** Counted from 0: one, or two for a stereo recording. */
  channels: readonly number[];
}
/** `direct` is the input as it is, `effects` sends it through the effects of its track. Recordings are always dry. */
export type Monitoring = 'off' | 'direct' | 'effects';

/** The input chosen last is also that of new tracks. */
interface Input extends TrackInput {
  /** The tracks that R records onto. */
  armed: readonly Id[];
  /** Record armed it, and not the person: the next recording goes to the track chosen by then. */
  byRecord: boolean;
  /** Arming a track leaves the others armed. */
  several: boolean;
  /** What was chosen for each track. Devices differ between computers, so this isn't part of the song. */
  tracks: Readonly<Record<Id, TrackInput>>;
  /** How each track is heard while it is armed; not at all when it isn't here. Never remembered, because it can howl. */
  monitoring: Readonly<Record<Id, Monitoring>>;
  /** Seconds, by `correctionKey`, for equipment that reports its delay wrongly. */
  calibration: Readonly<Record<string, number>>;
}

const KEY = 'openlab:input';
/** Tracks whose input is remembered. The oldest go first. */
const REMEMBERED = 300;
const isInput = (x: Partial<TrackInput> | undefined): x is TrackInput => (
  typeof x?.deviceId === 'string' && Array.isArray(x.channels) && (x.channels.length === 1 || x.channels.length === 2) && x.channels.every((c) => Number.isInteger(c) && c >= 0 && c < 32)
);
const saved = (): Pick<Input, 'deviceId' | 'channels' | 'several' | 'tracks' | 'calibration'> => {
  // Before tracks had inputs of their own, it held `stereo` and one correction for everything.
  let s: { deviceId?: string; stereo?: boolean; channels?: number[]; several?: boolean; tracks?: Record<Id, TrackInput>; calibration?: number | Record<string, number> } = {};
  try { s = JSON.parse(localStorage.getItem(KEY) ?? '{}'); } catch { /* Start afresh. */ }
  const main = { deviceId: s.deviceId ?? '', channels: s.channels ?? (s.stereo ? [0, 1] : [0]) };
  return {
    ...(isInput(main) ? main : { deviceId: '', channels: [0] }), several: s.several === true,
    tracks: Object.fromEntries(Object.entries(s.tracks ?? {}).filter(([, x]) => isInput(x))),
    calibration: typeof s.calibration === 'number' ? { '': s.calibration } : s.calibration ?? {},
  };
};
export const useInput = create<Input>(() => ({ ...saved(), armed: [], byRecord: false, monitoring: {} }));

function remember(): void {
  const { deviceId, channels, several, tracks, calibration } = useInput.getState();
  localStorage.setItem(KEY, JSON.stringify({ deviceId, channels, several, tracks, calibration }));
}

export const inputOf = (trackId: Id | null, s: Input = useInput.getState()): TrackInput => (trackId && s.tracks[trackId]) || s;
/** Safe sound has corrections of its own: what a browser leaves out of the delay it reports can differ there. */
export const correctionKey = (deviceId: string, safe = player.safe): string => (safe ? `safe ${deviceId}` : deviceId);
/**
 * The correction of a device, or else that of the default input. Until it is tested, the one from before safe sound was
 * switched: what the equipment itself leaves out is the same in both.
 */
export const correctionOf = (deviceId: string, { calibration } = useInput.getState()): number => (
  [deviceId, ''].flatMap((id) => [calibration[correctionKey(id)], calibration[correctionKey(id, !player.safe)]]).find((c) => c !== undefined) ?? 0
);
/** Whether safe sound was switched and nobody has tested or set the correction since. */
export const needsTest = (deviceId: string, { calibration } = useInput.getState()): boolean => (
  calibration[correctionKey(deviceId)] === undefined && (player.safe || calibration[correctionKey(deviceId, true)] !== undefined)
);

export const monitoringOf = (trackId: Id, { monitoring } = useInput.getState()): Monitoring => monitoring[trackId] ?? 'off';

export const armedTracks = (): Track[] => useInput.getState().armed.flatMap((id) => findTrack(song(), id) ?? []);
export const audioArmed = (): boolean => armedTracks().some((t) => t.kind === 'audio');

// --- Opening --------------------------------------------------------------------------------

/** The device that each recorder in use has open, and a number that is new every time. */
const opened = new Map<Recorder, { deviceId: string; nr: number }>();
/** The track whose input is being looked at in the dialog, armed or not. */
let looking: Id | null = null;
let request = 0;

const inUse = (): (Id | null)[] => {
  const ids = new Set(armedTracks().filter((t) => t.kind === 'audio').map((t) => t.id));
  if (looking) ids.add(looking);
  return ids.size ? [...ids] : [null];
};

/** Open what the armed tracks need, or the input chosen last when none is armed. Devices already open stay so. */
export async function openInput(): Promise<void> {
  // A recorder has room for one recording, and the next would take the place of this one.
  if (recorders().some((r) => r.unfinished) || (useTransportState.getState().recording && !capturing())) {
    throw new Error('A recording is still waiting to be kept. Stop it again or discard it first.');
  }
  const mine = ++request;
  const wanted = new Map<string, Set<number>>();
  for (const id of inUse()) {
    const { deviceId, channels } = inputOf(id);
    wanted.set(deviceId, new Set([...wanted.get(deviceId) ?? [], ...channels]));
  }
  // What is recording keeps its device, also when nothing asks for it any more because its track was deleted.
  const free: Recorder[] = [];
  for (const r of recorders()) {
    if (!r.recording) { free.push(r); continue; }
    const { deviceId } = opened.get(r) ?? {};
    const channels = deviceId === undefined ? undefined : wanted.get(deviceId);
    if (channels && [...channels].some((c) => c >= r.width)) throw new Error('Stop recording before changing the input.');
    if (channels) wanted.delete(deviceId!);
  }
  const list = [...wanted].map(([deviceId, channels]): TrackInput => ({ deviceId, channels: [...channels] }));
  const has = (r: Recorder, { deviceId, channels }: TrackInput) => r.isOpen && opened.get(r)?.deviceId === deviceId && channels.every((c) => c < r.width);
  // A device that stays open keeps its recorder, so whoever hears themselves through it notices nothing.
  const jobs = new Map(free.map((r) => [r, list.find((want) => has(r, want))]));
  for (const want of list) {
    if ([...jobs.values()].includes(want)) continue;
    let r = free.find((x) => !jobs.get(x));
    if (!r) all.push(r = new Recorder(player.ctx, player.buffer));
    jobs.set(r, want);
  }
  for (const r of recorders()) r.onLost = () => void inputLost();
  const results = await Promise.allSettled([...jobs].map(async ([r, want]) => {
    if (!want) { shut(r); return; }
    r.calibration = correctionOf(want.deviceId);
    const { deviceId, channels } = want;
    if (has(r, want)) {
      r.channels = channels;
      return;
    }
    opened.delete(r);
    await r.open({ deviceId: deviceId || undefined, channels });
    if (mine === request && r.isOpen) opened.set(r, { deviceId, nr: mine });
  }));
  if (mine !== request) return;
  if (!recorder.isOpen && !recorder.recording) recorder = recorders().find((r) => r.isOpen) ?? recorder;
  monitor();
  const failed = results.find((x) => x.status === 'rejected');
  if (failed) throw failed.reason;
}
function shut(r: Recorder): void {
  opened.delete(r);
  r.close();
}
/** Let go of every microphone, so the browser stops showing them as in use. */
export function closeInputs(): void {
  request++;
  for (const r of recorders()) shut(r);
  monitor();
}

/** Where the sound of a track comes in. */
export function sourceOf(trackId: Id | null): { recorder: Recorder; channels: readonly number[] } {
  const { deviceId, channels } = inputOf(trackId);
  return { recorder: [...opened].find(([, x]) => x.deviceId === deviceId)?.[0] ?? recorder, channels };
}
/** How loud a track's input is. Silent unless its device is open. */
export function inputLevel(trackId: Id): ReturnType<Recorder['level']> {
  const { recorder: r, channels } = sourceOf(trackId);
  return r.level(channels);
}

/** Open a track's input to try it out, until this is called with null. */
export async function lookAt(trackId: Id | null): Promise<void> {
  looking = trackId;
  if (trackId) { await openInput(); return; }
  // While recording, the inputs stay as they are, but the track is no longer listened to.
  monitor();
  if (capturing()) return;
  if (audioArmed()) await openInput(); else closeInputs();
}

/** Lend a track's input to something that records with it for a moment. Nobody hears themselves until that is over. */
export async function borrowInput<T>(trackId: Id, use: (r: Recorder, channels: readonly number[]) => Promise<T>): Promise<T> {
  if (isRecording()) throw new Error('Stop recording first, then test again.');
  await openInput();
  hushed = true;
  monitor();
  const { recorder: r, channels } = sourceOf(trackId);
  try {
    return await use(r, channels);
  } finally {
    if (r.recording || r.unfinished) await r.stop().catch(() => {});
    r.discard();
    hushed = false;
    // The dialog it was for may be gone by now, and the input with it.
    await lookAt(looking).catch(() => {});
  }
}

/** Without an armed audio track, nobody needs the microphone once the dialog it was opened for is closed. */
export function closeUnlessArmed(): void {
  if (!capturing() && !audioArmed()) closeInputs();
}

// --- Choosing -------------------------------------------------------------------------------

/** Change a setting and remember it on this computer. */
export async function setInput(change: Partial<Pick<Input, 'several' | 'calibration'>>): Promise<void> {
  useInput.setState(change);
  remember();
  for (const [r, { deviceId }] of opened) r.calibration = correctionOf(deviceId);
}

/** Choose how these tracks are heard, until they are disarmed. The others go on as they are. */
export function setMonitoring(trackIds: readonly Id[], value: Monitoring): void {
  useInput.setState((s) => ({ monitoring: { ...s.monitoring, ...Object.fromEntries(trackIds.map((id) => [id, value])) } }));
  monitor();
}

/** Choose where a track records from. Only while nothing is being recorded. */
export async function setTrackInput(trackId: Id, input: TrackInput): Promise<void> {
  if (useTransportState.getState().recording) throw new Error('Stop recording before changing the input.');
  useInput.setState(({ deviceId, channels, tracks: { [trackId]: _, ...others } }) => {
    // The tracks that are there already keep the input they show, also when nobody chose it.
    const shown = song().tracks.flatMap((t) => (t.kind === 'audio' && t.id !== trackId && !others[t.id] ? [[t.id, { deviceId, channels }] as const] : []));
    return { ...input, tracks: Object.fromEntries([...Object.entries(others), ...shown, [trackId, input] as const].slice(-REMEMBERED)) };
  });
  remember();
  if (recorders().some((r) => r.isOpen)) await openInput();
}

/** A track that is no longer armed isn't heard any more either, also when it is armed again. */
export function setArmed(next: readonly Id[], byRecord = false): void {
  useInput.setState(({ armed, monitoring }) => ({
    armed: next, byRecord, monitoring: Object.fromEntries(Object.entries(monitoring).filter(([id]) => next.includes(id) || !armed.includes(id))),
  }));
}

/**
 * The arm button: this track alone, or none when it was. With `add` the others stay as they are, and it only
 * joins or leaves them.
 */
export async function arm(track: Track | null, add = useInput.getState().several, byRecord = false): Promise<void> {
  if (isRecording()) return;
  const { armed } = useInput.getState();
  const was = !!track && armed.includes(track.id);
  const next = !track ? [] : add ? (was ? armed.filter((id) => id !== track.id) : [...armed, track.id]) : was && armed.length === 1 ? [] : [track.id];
  setArmed(next, byRecord);
  if (!audioArmed()) closeInputs();
  try {
    if (audioArmed()) await openInput();
    // The browser may ask first. Letter keys and screen keys don't wait for the answer, and nor does recording.
    if (track && track.kind !== 'audio' && next.includes(track.id)) startMidi().catch(toastError);
  } catch (e) {
    if (track?.kind === 'audio' && useInput.getState().armed.includes(track.id)) {
      setArmed(useInput.getState().armed.filter((id) => id !== track.id));
      if (audioArmed()) await openInput().catch(() => {}); else closeInputs();
    }
    toastError(e);
  }
}

/** Let go of the microphone and forget the armed tracks, because the song they were for is going. */
export function releaseInput(): void {
  useInput.setState({ armed: [], monitoring: {} });
  closeInputs();
}
useStudio.subscribe((s, old) => {
  if (s.project === old.project) return;
  for (const [id, { m }] of monitors) if (findTrack(s.project, id) !== findTrack(old.project, id) || s.project.bpm !== old.project.bpm) m.update(s.project);
  const { armed } = useInput.getState();
  const left = armed.filter((id) => findTrack(s.project, id));
  // While recording, the sound is kept even if its track is deleted.
  if (left.length === armed.length || useTransportState.getState().recording || capturing()) return;
  if (!left.length) { releaseInput(); return; }
  setArmed(left);
  if (audioArmed()) openInput().catch(toastError); else closeInputs();
});

// --- Hearing yourself -----------------------------------------------------------------------

/** `key` says what each was made for. */
const monitors = new Map<Id, { m: Monitor; key: string }>();
/** While a test listens for its own clicks, which must not be played a second time. */
let hushed = false;

/** Match what is heard to what was chosen, the armed tracks and the open inputs. What stays the same goes on without a break. */
function monitor(): void {
  const wanted = new Map(hushed ? [] : inUse().flatMap((id) => {
    const { recorder: r, channels } = sourceOf(id);
    const open = opened.get(r);
    const how = id ? monitoringOf(id) : 'off';
    return id && open && how !== 'off' ? [[id, { r, channels, how, key: [how, open.nr, open.deviceId, channels].join() }] as const] : [];
  }));
  for (const [id, { m, key }] of monitors) {
    if (wanted.get(id)?.key === key) { wanted.delete(id); continue; }
    m.close();
    monitors.delete(id);
  }
  for (const [id, { r, channels, how, key }] of wanted) {
    const from = r.tap(channels);
    if (!from) continue;
    const m = new Monitor(player.ctx, from, id, how === 'effects' ? song() : null);
    m.onHowl = () => {
      setMonitoring([id], 'off');
      toast({ text: `You no longer hear yourself on ${findTrack(song(), id)?.name ?? 'this track'}, because the sound was running away. Use headphones, then turn it on again.`, tone: 'error' });
    };
    monitors.set(id, { m, key });
  }
}

export interface Delay {
  /** Seconds from singing to hearing it. */
  total: number;
  /** The part of it that comes from the effects, and which ones, the slowest first. */
  effects: number;
  causes: Monitor['causes'];
}
/** How late a track's input is heard right now, or null when it isn't. */
export function monitorDelay(trackId: Id): Delay | null {
  const m = monitors.get(trackId)?.m;
  return m ? { total: sourceOf(trackId).recorder.latency + m.latency, effects: m.latency, causes: m.causes } : null;
}
