/** Rendering a project to audio, through the same mixer that plays it. */
import type { Id, Project } from '../model/types.ts';
import { soundSignature } from '../model/ops.ts';
import { createGraph, heardMix, projectEnd, type GraphDeps } from './graph.ts';
import { neededAssets } from './audio-store.ts';
import type { AudioSource } from './regions.ts';

export { projectEnd };

export interface RenderOptions {
  /** Timeline seconds. By default the whole song. */
  start?: number;
  end?: number;
  /** Seconds after the end for effects to ring out. By default 2 if the song has any, else 0. */
  tail?: number;
  sampleRate?: number;
  onlyTracks?: Id[];
  /** False leaves out mastering and the master volume. */
  includeMaster?: boolean;
  /** 0..1 */
  onProgress?: (fraction: number) => void;
  /** Stops the render, which then fails with the signal's reason. Browsers that can't pause one notice it at the end. */
  signal?: AbortSignal;
  /** Schedule the whole song before rendering instead of in pieces. Needs more memory. */
  allAtOnce?: boolean;
  deps?: GraphDeps;
}

/** Seconds scheduled at a time, so a long song never has all its notes and audio in memory at once. */
const CHUNK = 5;
/** Room for effects and mastering that delay the sound; what isn't used is cut off. */
const HEADROOM = 1;

/**
 * What you hear when you press play. While the original app's finished mix stands in for the tracks that is
 * the file itself, sample for sample; `onlyTracks` and `includeMaster: false` always play the tracks.
 */
export async function renderProject(project: Project, audio: AudioSource, options: RenderOptions = {}): Promise<AudioBuffer> {
  const { start = 0, sampleRate = 44100, onlyTracks, includeMaster = true, onProgress = () => {}, signal, deps } = options;
  const finished = heardMix(project, audio, { onlyTracks, includeMaster });
  const tracks = finished ? [] : project.tracks.filter((t) => !onlyTracks || onlyTracks.includes(t.id));
  const heard = tracks.filter((t) => !t.muted);
  for (const t of heard) {
    const alone = {
      ...project, exactMix: null,
      tracks: [{ ...t, regions: t.regions.filter((r) => !r.muted), instrument: t.playback === 'exact' && t.exact ? null : t.instrument }],
    };
    const has = (id: Id) => audio.clip?.(id) ?? audio.get(id);
    if (!neededAssets(alone).every(has)) throw new Error(`Some audio of "${t.name}" isn't loaded. Wait until the song has loaded, or mute the track to leave it out.`);
  }

  const editable = tracks.filter((t) => t.playback !== 'exact' || !t.exact);
  const processed = !finished && (project.buses.some((b) => b.effects.length) || editable.some((t) => t.effects.length || t.autoPitch));
  // What the finished mix has besides the tracks plays along with them, unless only the tracks are wanted.
  const rest = !finished && !onlyTracks && includeMaster ? project.exactMix?.rest : null;
  const delayed = processed || (!finished && includeMaster && project.mastering !== null) || !!rest;
  const rings = processed || editable.some((t) => t.kind !== 'audio' && t.regions.length);
  const renders = tracks.filter((t) => !editable.includes(t)).map((t) => audio.clip?.(t.exact!.assetId) ?? audio.get(t.exact!.assetId));
  const end = options.end ?? Math.max(finished ? Math.max(finished.end, projectEnd(project)) : projectEnd({ ...project, tracks }), ...renders.map((r) => (r ? r.length / r.sampleRate : 0)));
  const frames = Math.round((end - start + (options.tail ?? (rings ? 2 : 0))) * sampleRate);
  if (!(frames > 0)) throw new Error('There is nothing to export yet. Add a clip, or choose a longer range.');

  const total = frames + (delayed ? HEADROOM * sampleRate : 0);
  const ctx = new OfflineAudioContext(2, total, sampleRate);
  // Build only what is heard: the finished mix or the tracks.
  const bare = { ...project, tracks: [], buses: [], mastering: null };
  const heardProject = finished
    ? { ...bare, exactMix: { ...finished.mix, signature: soundSignature(bare), rest: null } }
    : { ...project, exactMix: rest ? { ...project.exactMix!, signature: '' } : null };
  const graph = await createGraph(ctx, heardProject, audio, { deps, onlyTracks, includeMaster, render: true });
  // Firefox can't pause a render, so there everything is scheduled up front.
  const pausable = !options.allAtOnce && typeof ctx.suspend === 'function';
  const seconds = total / sampleRate;
  const run = graph.schedule(start, 0, end, pausable ? Math.min(end, start + 2 * CHUNK) : end);
  let problem: { error: unknown } | undefined;
  // Each pause arranges the next.
  const pauseAt = (t: number): void => {
    if (!pausable || t >= seconds) return;
    ctx.suspend(t).then(() => {
      // Left where it is, it costs nothing more.
      if (signal?.aborted) return undefined;
      try {
        run.advance(t + 2 * CHUNK);
        onProgress(t / seconds);
      } catch (error) {
        problem ??= { error };
      }
      pauseAt(t + CHUNK);
      return ctx.resume();
    }).catch(() => { /* Missed pauses are dealt with below. */ });
  };
  pauseAt(CHUNK);
  signal?.throwIfAborted();
  const out = await (signal ? Promise.race([ctx.startRendering(), new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true });
  })]) : ctx.startRendering());
  if (problem) throw problem.error;
  if (run.scheduled < run.end - 1e-6) {
    // Under Node, a busy computer can render past a pause before it is in place. Do it without any.
    graph.dispose();
    return renderProject(project, audio, { ...options, end, allAtOnce: true });
  }
  const late = Math.min(Math.round(graph.latency * sampleRate), total - frames);
  graph.dispose();
  onProgress(1);
  if (total === frames) return out;
  const cut = new AudioBuffer({ length: frames, numberOfChannels: 2, sampleRate });
  for (let c = 0; c < 2; c++) cut.copyToChannel(out.getChannelData(c).subarray(late, late + frames), c);
  return cut;
}
