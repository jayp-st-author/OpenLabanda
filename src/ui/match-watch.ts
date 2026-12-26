/**
 * Once the rest of an imported song is known, measures in the background how our own sound of each track differs
 * from BandLab's (see src/engine/match.ts). So a new note, or a track switched to Editable, is as loud as before.
 * This computer remembers it for the next time. What is left of the difference is for the import report.
 */
import { create } from 'zustand';
import type { Id, Project, Track } from '../model/types.ts';
import { type AudioStore, neededAssets } from '../engine/audio-store.ts';
import { isWhole, needsOurs } from '../engine/kept.ts';
import { apartOf, isComparable, type Left, type Match, matches } from '../engine/match.ts';
import { isNoMemory } from '../engine/memory.ts';
import type { AudioSource } from '../engine/regions.ts';
import { MIXER } from '../engine/rest.ts';
import { alone, isAudible, isFrozen, isOn, isRecorded, renderOf, thawed } from '../model/ops.ts';
import { useStudio } from '../model/store.ts';
import { isLearning, useRestFailed } from './rest-watch.ts';
import { audio, syncPlayer, useTransportState } from './session.ts';
import { useApp } from './song.ts';

const KEY = 'openlab:matches';
/** Most tracks to remember. */
const MANY = 500;
function recall(): void {
  try {
    const { mixer, list } = JSON.parse(localStorage.getItem(KEY) ?? '{}') as { mixer?: number; list?: [Id, Match][] };
    // Another version of ours sounds different.
    if (mixer === MIXER) for (const [id, match] of list!) if (!matches.has(id)) matches.set(id, match);
  } catch { /* They are measured again. */ }
}
function remember(): void {
  try { localStorage.setItem(KEY, JSON.stringify({ mixer: MIXER, list: [...matches].slice(-MANY) })); } catch { /* Full, or not allowed. */ }
}

/** Renders that couldn't be compared. Another try waits until the page is opened again. Changes with every track that is done, too. */
export const useMeasured = create<{ failed: ReadonlySet<Id> }>(() => ({ failed: new Set() }));

/** The tracks to measure, as they were imported. The clips of the others are the original recordings and sound the same. */
function dueOf({ exactMix, tracks }: Project): Track[] {
  const here = new Set(tracks.map(renderOf));
  return exactMix?.untouched?.tracks.filter((t) => {
    const render = renderOf(t);
    return render && here.has(render) && !isFrozen(t) && (t.kind !== 'audio' || t.effects.some(isOn) || !isRecorded(t)) && t.regions.some((r) => !r.muted);
  }) ?? [];
}
const instrumentOf = (t: Track): string | null => (t.kind === 'audio' ? null : t.instrument?.id ?? null);
/** The next one. Recordings come last: ours sound almost like the original already. */
function nextOf(p: Project): Track | undefined {
  const { failed } = useMeasured.getState();
  const left = dueOf(p).filter((t) => matches.get(renderOf(t)!)?.left === undefined && !failed.has(renderOf(t)!));
  return left.find((t) => t.kind !== 'audio') ?? left[0];
}

export interface Measured {
  /** How many tracks have a sound of ours to compare with the original app's, and how many of them are still to be measured. */
  all: number;
  waiting: number;
  /** Whether one of them is set to Editable. */
  editable: boolean;
  /** By name, the one furthest off first. */
  known: { name: string; left: Left }[];
  /** Names of those that couldn't be measured. */
  unknown: string[];
}
/** How close our own sound of each track is to the original app's, as far as that has been measured. */
export function measuredOf(p: Project): Measured {
  const { failed } = useMeasured.getState();
  const out: Measured = { all: 0, waiting: 0, editable: false, known: [], unknown: [] };
  for (const t of dueOf(p)) {
    const render = renderOf(t)!;
    const match = matches.get(render) ?? { instrument: instrumentOf(t), gains: [] };
    // With another instrument or other effects it isn't a version of that render any more.
    const same = p.tracks.filter((x) => renderOf(x) === render && isComparable(x, match));
    const now = same.find((x) => x.id === t.id) ?? same[0];
    if (!now) continue;
    const { left } = match;
    out.all++;
    out.editable ||= thawed(now).playback === 'editable';
    if (left) out.known.push({ name: now.name, left });
    else if (left === null || failed.has(render)) out.unknown.push(now.name);
    else out.waiting++;
  }
  out.known.sort((a, b) => apartOf(b.left) - apartOf(a.left));
  return out;
}

/** Measures one track with the sounds in `audio`, and remembers it. */
async function learn({ exactMix }: Project, t: Track, audio: AudioStore, signal: AbortSignal): Promise<void> {
  const untouched = exactMix!.untouched!;
  try {
    // Held here, because the song may let go of them meanwhile, or no longer have them.
    if (exactMix!.rest) await audio.load(exactMix!.rest.assetId);
    const held = audio.hold();
    const sounds = new Map<Id, AudioBuffer>();
    for (const playback of ['exact', 'editable'] as const) {
      for (const id of neededAssets(alone(untouched, { ...t, playback }))) if (!sounds.has(id)) sounds.set(id, await audio.load(id));
      signal.throwIfAborted();
    }
    const { matchTrack } = await import('../import/match.ts');
    const source: AudioSource = { ...held, get: (id) => sounds.get(id) ?? held.get(id), clip: (id) => (sounds.has(id) ? undefined : held.clip!(id)) };
    matches.set(renderOf(t)!, { instrument: instrumentOf(t), ...await matchTrack({ ...untouched, exactMix }, t, source, signal) });
    remember();
    useMeasured.setState((s) => ({ failed: new Set(s.failed) }));
  } finally {
    // The clips of all tracks together can take more memory than the song itself.
    audio.tidy();
  }
}

/** What the mix of a song needs and nobody has measured yet. */
const missingOf = (p: Project): Track[] => dueOf(p).filter((t) => {
  const render = renderOf(t)!;
  // Recordings without effects play without the equaliser.
  return !matches.has(render) && (t.kind !== 'audio' || t.effects.some(isOn))
    && p.tracks.some((x) => renderOf(x) === render && isAudible(p, x) && needsOurs(x) && isComparable(x, { instrument: instrumentOf(t), gains: [] }));
});

/** Measures that for a song that isn't open. `sounds` has the song loaded. */
export async function learnMatches(p: Project, sounds: AudioStore, signal: AbortSignal, onProgress: (fraction: number) => void): Promise<void> {
  const due = missingOf(p);
  for (const [i, t] of due.entries()) {
    onProgress(i / due.length);
    try {
      await learn(p, t, sounds, signal);
    } catch (e) {
      signal.throwIfAborted();
      if (isNoMemory(e)) throw e;
      // As in the open song, which then plays it as it is.
      console.error(e);
    }
    onProgress((i + 1) / due.length);
  }
}

async function measure(p: Project, t: Track, signal: AbortSignal): Promise<void> {
  const render = renderOf(t)!;
  try {
    await learn(p, t, audio, signal);
    if (useStudio.getState().project.tracks.some((x) => renderOf(x) === render && !isWhole(x))) void syncPlayer(true);
  } catch (e) {
    if (signal.aborted) return;
    console.error(e);
    useMeasured.setState((s) => ({ failed: new Set(s.failed).add(render) }));
  }
}

/** How many exports measure what they need themselves. The background rests meanwhile, because two at once take the memory of two. */
const useAsked = create<{ count: number }>(() => ({ count: 0 }));
/** What the background is measuring. */
let current: Promise<void> = Promise.resolve();
const openMissing = (p: Project): Track[] => missingOf(p).filter((t) => !useMeasured.getState().failed.has(renderOf(t)!));
export const needsMatches = (p: Project): boolean => openMissing(p).length > 0;

/** Resolves when all is measured that the mix of the open song needs, or can't be. */
export async function matchesMeasured(p: Project, signal: AbortSignal, onTrack: (nr: number, count: number) => void): Promise<void> {
  const due = openMissing(p);
  if (!due.length) return;
  const ask = (by: number) => useAsked.setState((s) => ({ count: s.count + by }));
  ask(1);
  try {
    onTrack(1, due.length);
    // Cancel doesn't wait for the background, whose track may be another one.
    await Promise.race([current, new Promise((_, stop) => { signal.addEventListener('abort', () => stop(signal.reason), { once: true }); })]);
    for (const [i, t] of due.entries()) {
      signal.throwIfAborted();
      onTrack(i + 1, due.length);
      if (!matches.has(renderOf(t)!)) await measure(p, t, signal);
    }
    signal.throwIfAborted();
  } finally { ask(-1); }
}

export function watchMatches(): () => void {
  let working: { song: Id; control: AbortController } | null = null;
  const look = () => {
    const { project } = useStudio.getState();
    if (working?.song !== project.id) {
      working?.control.abort();
      working = null;
    }
    if (working || useAsked.getState().count || !project.exactMix?.untouched || isLearning(project) || useApp.getState().screen !== 'studio' || useTransportState.getState().loading) return;
    const next = nextOf(project);
    if (!next) return;
    const mine = working = { song: project.id, control: new AbortController() };
    current = measure(project, next, mine.control.signal);
    void current.finally(() => { if (working === mine) { working = null; look(); } });
  };
  recall();
  look();
  const offs = [
    useTransportState.subscribe((s, old) => { if (s.loading !== old.loading) look(); }),
    // Without the rest it goes on as well.
    useRestFailed.subscribe(look),
    useAsked.subscribe(look),
    useStudio.subscribe((s, old) => { if (s.project.id !== old.project.id || s.project.exactMix !== old.project.exactMix) look(); }),
  ];
  return () => { offs.forEach((off) => off()); working?.control.abort(); working = null; };
}
