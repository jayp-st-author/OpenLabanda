/**
 * Once the rest of an imported song is known, measures in the background how our own sound of each track differs
 * from BandLab's (see src/engine/match.ts). So a new note, or a track switched to Editable, is as loud as before.
 * This computer remembers it for the next time.
 */
import type { Id, Project, Track } from '../model/types.ts';
import { neededAssets } from '../engine/audio-store.ts';
import { isWhole } from '../engine/kept.ts';
import { type Match, matches } from '../engine/match.ts';
import type { AudioSource } from '../engine/regions.ts';
import { MIXER } from '../engine/rest.ts';
import { alone, isFrozen, isOn, renderOf } from '../model/ops.ts';
import { useStudio } from '../model/store.ts';
import { isLearning } from './rest-watch.ts';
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

/** Renders that couldn't be compared. Another try waits until the page is opened again. */
const failed = new Set<Id>();

/** The next track to measure, as it was imported. Recordings come last: ours sound almost like the original already. */
function nextOf({ exactMix, tracks }: Project): Track | undefined {
  const here = new Set(tracks.map(renderOf));
  const left = exactMix?.untouched?.tracks.filter((t) => {
    const render = renderOf(t);
    return render && here.has(render) && !matches.has(render) && !failed.has(render) && !isFrozen(t)
      && (t.kind !== 'audio' || t.effects.some(isOn)) && t.regions.some((r) => !r.muted);
  });
  return left?.find((t) => t.kind !== 'audio') ?? left?.[0];
}

async function measure({ exactMix }: Project, t: Track, signal: AbortSignal): Promise<void> {
  const render = renderOf(t)!;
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
    matches.set(render, { instrument: t.kind === 'audio' ? null : t.instrument?.id ?? null, gains: await matchTrack({ ...untouched, exactMix }, t, source, signal) });
    remember();
    if (useStudio.getState().project.tracks.some((x) => renderOf(x) === render && !isWhole(x))) void syncPlayer(true);
  } catch (e) {
    if (signal.aborted) return;
    console.error(e);
    failed.add(render);
  } finally {
    // The clips of all tracks together can take more memory than the song itself.
    audio.tidy();
  }
}

export function watchMatches(): () => void {
  let working: { song: Id; control: AbortController } | null = null;
  const look = () => {
    const { project } = useStudio.getState();
    if (working?.song !== project.id) {
      working?.control.abort();
      working = null;
    }
    if (working || !project.exactMix?.untouched || isLearning(project) || useApp.getState().screen !== 'studio' || useTransportState.getState().loading) return;
    const next = nextOf(project);
    if (!next) return;
    const mine = working = { song: project.id, control: new AbortController() };
    void measure(project, next, mine.control.signal).finally(() => { if (working === mine) { working = null; look(); } });
  };
  recall();
  look();
  const offs = [
    useTransportState.subscribe((s, old) => { if (s.loading !== old.loading) look(); }),
    useStudio.subscribe((s, old) => { if (s.project.id !== old.project.id || s.project.exactMix !== old.project.exactMix) look(); }),
  ];
  return () => { offs.forEach((off) => off()); working?.control.abort(); working = null; };
}
