/** AutoMix at work: listening to the tracks, keeping what was heard, and comparing before and after. */
import { create } from 'zustand';
import { HOP, type MixTrack, type Plan, planMix, type Sound } from '../../analysis/automix.ts';
import { listenToTrack } from '../../analysis/index.ts';
import { effectById } from '../../effects/registry.ts';
import { integratedLufs } from '../../engine/mastering.ts';
import { letGo } from '../../engine/memory.ts';
import { projectEnd, renderProject, room } from '../../engine/offline.ts';
import type { AudioSource } from '../../engine/regions.ts';
import { instrumentById } from '../../instruments/registry.ts';
import { alone, fingerprint, isAudible, isOn, straightPoints } from '../../model/ops.ts';
import { useStudio } from '../../model/store.ts';
import type { Id, Project, Track } from '../../model/types.ts';
import { lane } from '../../model/types.ts';
import { edit, song } from '../actions.ts';
import { fromDb } from '../format.ts';
import { audio, instead, syncPlayer, syncWhole, toast, useTransportState } from '../session.ts';
// It decides what is played instead too, and has to be there first.
import '../takes-view.ts';
import { during, messageOf } from '../toast.ts';
import { applyMix, type Chosen, hasMix, mixOf, removeMix, roleOf, takesEffects, withoutMix } from './apply.ts';

interface State extends Chosen {
  /** Tracks that AutoMix leaves alone. */
  out: ReadonlySet<Id>;
  plan: Plan | null;
  /** How much has been listened to, 0..1. */
  working: number | null;
  /** Playing the song as it was, as loud as it is now. */
  before: boolean;
  /** Working out how loud that has to be. */
  matching: boolean;
  /** Whether that worked. Null while nobody knows. */
  equal: boolean | null;
}
const fresh: State = { style: 'balanced', amount: 1, roles: {}, out: new Set(), plan: null, working: null, before: false, matching: false, equal: null };
export const useAutoMix = create<State>(() => ({ ...fresh, ...mixOf(song()) }));

/** Whether a track has anything for AutoMix to hear. */
const canSound = (t: Track): boolean => !t.muted && (t.playback === 'exact' || t.regions.some((r) => !r.muted && (r.type === 'audio' || r.notes.length > 0)));
export const offersMix = (p: Project): boolean => hasMix(p) || p.tracks.filter(canSound).length > 1;

// --- Listening ------------------------------------------------------------------------------

/** What tracks sounded like, by everything they are made of. */
const heard = new Map<string, Sound>();
const MANY = 300;
/** Tracks at a time, if there is memory for that many. */
const AT_ONCE = 3;

/** The tracks to listen to, as they are without AutoMix. */
const partsOf = (p: Project) => p.tracks.filter(canSound).map((t) => {
  const track = withoutMix(t);
  return { track, key: fingerprint(p, track) };
});

/** Measure every track once, before its fader and without AutoMix. */
export async function listen(p: Project, sounds: AudioSource, cancelled: AbortSignal, tell: (fraction: number) => void): Promise<void> {
  const parts = partsOf(p);
  const waiting = parts.filter(({ key }) => !heard.has(key));
  if (heard.size > MANY) for (const key of heard.keys()) if (!parts.some((x) => x.key === key)) heard.delete(key);
  const done = waiting.map(() => 0);
  // Two sides of 32-bit samples each, like the groups of a render.
  const count = Math.max(1, Math.min(AT_ONCE, waiting.length, Math.floor(room() / (8 * 44100 * Math.max(1, projectEnd(p))))));
  const failed = new AbortController();
  const signal = AbortSignal.any([cancelled, failed.signal]);
  let next = 0;
  const work = async () => {
    while (next < waiting.length) {
      const i = next++;
      const { track, key } = waiting[i]!;
      const part = alone(p, track);
      // By its name, because then it needn't wait for other renders.
      const render = await renderProject(part, sounds, {
        start: 0, end: Math.max(0.1, projectEnd(part)), tail: 0, onlyTracks: [track.id], includeMaster: false, signal,
        onProgress: (f) => { done[i] = 0.9 * f; tell(done.reduce((a, b) => a + b, 0) / done.length); },
      });
      try {
        const sound = await listenToTrack([render.getChannelData(0), render.getChannelData(1)], render.sampleRate, signal);
        heard.set(key, sound);
      } finally { letGo(render); }
      done[i] = 1;
    }
  };
  // When one fails, the others needn't go on.
  await Promise.all(Array.from({ length: count }, () => work().catch((e: unknown) => { failed.abort(e); throw e; })));
}

/** The fader of a track while it sounds, on average, and the highest it could be with the same moves. */
function faderOf(t: Track, sound: Sound): { gain: number; most: number } {
  const lanes = t.automation[lane.volume];
  if (!lanes?.length) return { gain: t.volume, most: 2 };
  const points = straightPoints(lane.volume, lanes);
  let [k, all, passed] = [0, 0, 0];
  sound.power.forEach((p, f) => {
    const time = (f * HOP) / 44100;
    while (k < points.length && points[k]!.time <= time) k++;
    const [a, b] = [points[Math.max(0, k - 1)]!, points[k] ?? points[k - 1]!];
    const v = b.time > a.time && time > a.time ? a.value + ((b.value - a.value) * (time - a.time)) / (b.time - a.time) : a.value;
    all += p;
    passed += p * v * v;
  });
  const gain = all ? Math.sqrt(passed / all) : 0;
  return { gain, most: (2 * gain) / Math.max(0.001, ...lanes.map((pt) => pt.value)) };
}

/** Null when there are tracks that haven't been heard yet. */
export function planFor(p: Project, { style, roles, out }: Pick<State, 'style' | 'roles' | 'out'>): { plan: Plan; gains: Map<Id, number> } | null {
  const gains = new Map<Id, number>();
  const tracks: MixTrack[] = [];
  for (const { track: t, key } of partsOf(p)) {
    const sound = heard.get(key);
    if (!sound) return null;
    const { gain, most } = faderOf(t, sound);
    gains.set(t.id, gain);
    const def = t.instrument && instrumentById(t.instrument.id);
    tracks.push({
      id: t.id, name: t.name, kind: t.kind, instrument: [t.instrument?.importedName, def?.name, def?.category].filter(Boolean).join(' '), sound, gain, most,
      role: roleOf(roles, t.id), out: out.has(t.id), fixed: !takesEffects(p, t),
      wet: t.effects.some((e) => isOn(e) && ['reverb', 'delay'].includes(effectById(e.type)?.category ?? '')),
    });
  }
  return { plan: planMix(tracks, style), gains };
}

// --- Mixing ---------------------------------------------------------------------------------

/** Changes that follow each other are one undo step. */
const STEP = 'automix';
/** Put the mix into the song as it is chosen now. False when there is something to listen to first. */
function applyNow(): boolean {
  const s = useAutoMix.getState();
  const made = planFor(song(), s);
  if (!made) return false;
  hearAfter();
  useAutoMix.setState({ plan: made.plan });
  edit('AutoMix', (p) => applyMix(p, made.plan, made.gains, s), STEP);
  return true;
}

let running: AbortController | null = null;
export const cancelMix = (): void => { running?.abort(new Error('Cancelled.')); };

/** Listen to what is new and mix. */
export async function mix(): Promise<void> {
  if (running) return;
  if (useTransportState.getState().recording) { toast({ text: 'You can use AutoMix when the recording is over.' }); return; }
  const mine = running = new AbortController();
  const { signal } = mine;
  try {
    // The song may change while it is listened to.
    while (!applyNow()) {
      useAutoMix.setState({ working: useAutoMix.getState().working ?? 0 });
      await during(async () => {
        await syncWhole();
        signal.throwIfAborted();
        await listen(removeMix(song()), audio.hold(), signal, (working) => { if (running === mine) useAutoMix.setState({ working }); });
      });
      signal.throwIfAborted();
    }
  } catch (e) {
    if (!signal.aborted) { console.error(e); toast({ text: messageOf(e), tone: 'error' }); }
  } finally {
    if (running === mine) { running = null; useAutoMix.setState({ working: null }); }
  }
}

/** Change what is chosen. A mix that is there follows. */
export function choose(to: Partial<Pick<State, 'style' | 'amount' | 'roles' | 'out'>>): void {
  useAutoMix.setState(to);
  if (useAutoMix.getState().plan) void mix();
}
export function takeOut(): void {
  cancelMix();
  hearAfter();
  useAutoMix.setState({ plan: null });
  edit('Remove AutoMix', removeMix);
}

// --- Before and after -----------------------------------------------------------------------

/** Seconds that are compared to make both equally loud, where the song is loudest. */
const COMPARED = 8;
let shown: { of: Project; song: Project } | null = null;

const playOther = instead.play;
instead.play = (p) => (useAutoMix.getState().before && shown?.of === p ? shown.song : playOther(p));

let comparing: AbortController | null = null;
/** Play the song as it is, and stop working on the comparison. */
export function hearAfter(): void {
  if (comparing) {
    comparing.abort(new Error('Cancelled.'));
    comparing = null;
    useAutoMix.setState({ matching: false });
  }
  if (!useAutoMix.getState().before) return;
  useAutoMix.setState({ before: false });
  void syncPlayer();
}

export async function hearBefore(): Promise<void> {
  if (comparing) return;
  const now = song();
  if (shown?.of !== now) {
    const mine = comparing = new AbortController();
    const { signal } = mine;
    useAutoMix.setState({ matching: true });
    try {
      await syncWhole();
      signal.throwIfAborted();
      const made = await asLoud(removeMix(now), now, audio.hold(), signal);
      signal.throwIfAborted();
      shown = { of: now, song: made.song };
      useAutoMix.setState({ equal: made.equal });
    } catch (e) {
      if (!signal.aborted) toast({ text: messageOf(e), tone: 'error' });
      return;
    } finally { if (comparing === mine) { comparing = null; useAutoMix.setState({ matching: false }); } }
  }
  if (song() !== now) return;
  useAutoMix.setState({ before: true });
  await syncPlayer();
}

/** `p` with a master volume that makes it as loud as `than`, or as loud as it can be without distorting, and whether they are equal then. */
export async function asLoud(p: Project, than: Project, sounds: AudioSource, signal?: AbortSignal): Promise<{ song: Project; equal: boolean }> {
  const seconds = projectEnd(than);
  const sum = new Float64Array(Math.ceil(seconds) + 1);
  // Beside a soloed track the others are silent.
  for (const { track, key } of partsOf(than)) if (isAudible(than, track)) heard.get(key)?.power.forEach((v, f) => { sum[Math.floor((f * HOP) / 44100)]! += v; });
  let [start, most] = [0, -1];
  for (let s = 0; s + COMPARED <= seconds; s++) {
    const power = sum.subarray(s, s + COMPARED).reduce((a, b) => a + b, 0);
    if (power > most) [start, most] = [s, power];
  }
  const range = { start, end: Math.max(start + 0.5, Math.min(seconds, start + COMPARED)), tail: 0, signal };
  const measure = async (x: Project) => {
    const render = await renderProject(x, sounds, range);
    let peak = 0;
    for (const c of [0, 1]) for (const v of render.getChannelData(c)) peak = Math.max(peak, Math.abs(v));
    const loudness = integratedLufs(render);
    letGo(render);
    return { peak, loudness };
  };
  const [was, is] = [await measure(p), await measure(than)];
  if (was.loudness === null || is.loudness === null) return { song: p, equal: false };
  const [needed, loudest] = [fromDb(is.loudness - was.loudness), Math.max(1, 1 / was.peak)];
  return { song: { ...p, masterVolume: p.masterVolume * Math.min(needed, loudest) }, equal: needed <= loudest * 1.06 };
}

useStudio.subscribe((s, old) => {
  if (s.project === old.project) return;
  if (s.project.id !== old.project.id) {
    cancelMix();
    hearAfter();
    shown = null;
    useAutoMix.setState({ ...fresh, ...mixOf(s.project) });
  } else {
    hearAfter();
    if (useAutoMix.getState().equal !== null) useAutoMix.setState({ equal: null });
  }
});
