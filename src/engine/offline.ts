/** Rendering a project to audio, through the same mixer that plays it. */
import type { Id, Project, Track } from '../model/types.ts';
import { addedTo, isAudible, isGuided, isOn, soundSignature } from '../model/ops.ts';
import { isMeasured, measureLeft } from './added.ts';
import type { EffectCategory } from '../effects/types.ts';
import { tuningShape } from '../effects/autopitch.ts';
import { effectById } from '../effects/registry.ts';
import { createGraph, fadeLevel, hearing, heardBuses, heardMix, isPlain, keepCopies, projectEnd, realDeps, type Graph, type GraphDeps, type GraphOptions } from './graph.ts';
import { neededAssets } from './audio-store.ts';
import { isUncut, isWhole } from './kept.ts';
import { letGo, takeOut } from './memory.ts';
import { pacer } from './pacer.ts';
import { type AudioSource, clipOf, stored } from './regions.ts';
import { keptParts, restEnd } from './rest.ts';

export { projectEnd };

export interface RenderOptions {
  /** Timeline seconds. By default the whole song. */
  start?: number;
  end?: number;
  /** Seconds after the end for effects to ring out. By default 2 if the song has any, else 0, and 0 when the song fades out. */
  tail?: number;
  sampleRate?: number;
  onlyTracks?: Id[];
  /** False leaves out mastering and the master volume. */
  includeMaster?: boolean;
  /** 0..1. An error it throws stops the render, which then fails with it. */
  onProgress?: (fraction: number) => void;
  /** Stops the render, which then fails with the signal's reason. Browsers that can't pause one notice it at the end. */
  signal?: AbortSignal;
  /** Schedule the whole song before rendering instead of in pieces. Needs more memory. */
  allAtOnce?: boolean;
  /** Most groups of tracks to render side by side; 1 for a single pass. By default as many as pay off. */
  groups?: number;
  /** Render heavy tracks in Web Workers. By default where there are any and it pays off. */
  workers?: boolean;
  deps?: GraphDeps;
}

/** Seconds scheduled at a time, so a long song never has all its notes and audio in memory at once. */
const CHUNK = 5;
/** Room for effects and mastering that delay the sound; what isn't used is cut off. */
const HEADROOM = 1;
/**
 * Seconds of silence before the song where there are effects, cut off again. When you press play they have heard
 * silence too, while a new compressor of the browser first behaves as if after something very loud.
 */
const SILENCE = 0.55;
/** Frames that effects and mastering work in at a time, or a multiple. */
const GRID = 1024;

/** Rough milliseconds of work for a second of sound. Only good for telling heavy tracks from light ones. */
const WORK: Record<EffectCategory, number> = {
  dynamics: 3, eq: 2, reverb: 12, delay: 3, modulation: 4, drive: 12, amp: 20, pitch: 12, creative: 8, utility: 1,
};
/** Milliseconds of such work below which groups cost more than they save. */
const WORTH = 1500;
/** How much of the progress is left for the last pass. */
const LAST = 0.2;

function workOf(t: Track): number {
  if (isPlain(t)) return 0;
  // A changed effect is compared with how it was.
  const effects = (isWhole(t) ? addedTo(t) : isGuided(t) ? [...t.effects, ...t.exact!.was!.effects] : t.effects).filter(isOn).map((e) => WORK[effectById(e.type)?.category ?? 'utility']);
  const tuning = t.autoPitch?.bypass ? null : t.autoPitch;
  if (tuning && !isWhole(t)) effects.push(10, ...(tuningShape(tuning) ? [12] : []), ...(tuning.colour ?? []).map((e) => WORK[effectById(e.type)?.category ?? 'utility']));
  return effects.reduce((a, b) => a + b, isWhole(t) ? 0 : (isGuided(t) ? 4 : 0) + (t.kind === 'audio' ? 0 : 8));
}

/**
 * Bytes a render may take on top of the song: 1 GB where a computer has 8 or more, and an eighth of its memory
 * elsewhere. Browsers that don't tell how much memory there is count as a computer, or with a touch screen
 * as a phone with 4 GB.
 */
export function room(): number {
  const { maxTouchPoints, deviceMemory = maxTouchPoints > 0 ? 4 : 8 } = navigator as Navigator & { deviceMemory?: number };
  return (Math.min(8, deviceMemory) / 8) * 2 ** 30;
}
/**
 * What workers may take for a render of this many frames. By itself the browser takes 16 bytes a frame, for its result and
 * our copy. Workers need as many, and as many again for each bus, so on a computer those don't count against them: 15 minutes
 * take 1.5 GB at most without buses. With buses the limit is 3 GB: enough for 15 minutes with three of them.
 */
const roomForWorkers = (frames: number, buses: number): number => {
  const roomWith = (sums: number) => 16 * frames * sums + 0.8 * 2 ** 30;
  return room() < 2 ** 30 ? room() : Math.max(room(), roomWith(1), Math.min(3 * 2 ** 30, roomWith(1 + buses)));
};
/** Leaves a processor for the app itself. */
const spare = (): number => (navigator.hardwareConcurrency || 1) - 1;

/** Share tracks out so that all groups have about the same work: the heaviest first, each to who has least. */
function shareOut(tracks: Track[], count: number): Track[][] {
  const groups = Array.from({ length: Math.min(count, tracks.length) }, () => ({ work: 0, tracks: [] as Track[] }));
  for (const t of tracks.toSorted((a, b) => workOf(b) - workOf(a))) {
    const least = groups.reduce((a, b) => (b.work < a.work ? b : a));
    least.tracks.push(t);
    least.work += workOf(t);
  }
  return groups.map((g) => g.tracks);
}

/** Seconds that a stopped render may still run through, so that its memory can be emptied. */
const SILENT_END = 60;

/** Thrown when a render got ahead of what had been scheduled for it. */
const LATE = new Error('The render was ahead of its schedule.');
const STOPPED = new Error('The render was stopped.');

/** Render what `graph` plays between two song seconds, scheduling it piece by piece unless `ahead`. */
async function play(
  ctx: OfflineAudioContext, graph: Graph, [start, end, lead]: [number, number, number], ahead: boolean, stopped: () => boolean, onProgress: (fraction: number) => void,
): Promise<AudioBuffer> {
  // Firefox can't pause a render, so there everything is scheduled up front.
  const pausable = !ahead && typeof ctx.suspend === 'function';
  const seconds = ctx.length / ctx.sampleRate;
  const run = graph.schedule(start, lead, end, pausable ? Math.min(end, start + 2 * CHUNK) : end);
  let over = false;
  let halt: (reason: unknown) => void;
  const halted = new Promise<never>((_, reject) => { halt = reject; });
  // All planned before it begins: under Node, one that is added on the way can come too late.
  for (let t = CHUNK; pausable && t < seconds; t += CHUNK) {
    ctx.suspend(t).then(() => {
      if (!over) {
        try {
          if (stopped()) throw STOPPED;
          run.advance(t + 2 * CHUNK);
          onProgress(t / seconds);
          if (stopped()) throw STOPPED;
        } catch (error) {
          over = true;
          halt(error);
        }
      }
      // Running through the silence that is left frees its memory, but takes minutes for a long song. That stays paused for good.
      return over && seconds - t > SILENT_END ? undefined : ctx.resume();
    }).catch(() => { /* Missed pauses are dealt with below. */ });
  }
  const rendered = ctx.startRendering();
  const out = await Promise.race([rendered, halted]).catch((error: unknown) => {
    rendered.then(letGo, () => {});
    throw error;
  });
  // Under Node, a busy computer can render past a pause before it is in place.
  const late = run.scheduled < run.end - 1e-6;
  if (late || stopped()) letGo(out);
  if (late) throw LATE;
  onProgress(1);
  return out;
}

/** The song's fade-out, over the `seconds` before song second `end`; `out` begins at `start`. It is silent from there on, whatever effects let ring. */
function fadeSong(out: AudioBuffer, seconds: number, start: number, end: number): AudioBuffer {
  if (!(seconds > 0)) return out;
  const over = Math.min(seconds, end);
  for (let c = 0; c < out.numberOfChannels; c++) {
    const data = out.getChannelData(c);
    for (let i = Math.max(0, Math.floor((end - over - start) * out.sampleRate)); i < data.length; i++) data[i]! *= fadeLevel(end - start - i / out.sampleRate, over);
  }
  return out;
}

/**
 * What you hear when you press play. While the original app's finished mix stands in for the tracks that is
 * the file itself, sample for sample; `onlyTracks` and `includeMaster: false` always play the tracks.
 *
 * Tracks that take a lot of work are rendered in groups, each in a context of its own, which browsers can run side by
 * side. A last pass adds them to the other tracks and does what needs the whole mix: buses, mastering, the rest.
 */
export async function renderProject(project: Project, audio: AudioSource, options: RenderOptions = {}): Promise<AudioBuffer> {
  const { start = 0, sampleRate = 44100, onlyTracks, includeMaster = true, signal, deps } = options;
  // A range follows the timeline. A whole-song export keeps even the mix's leading mastering delay.
  if (project.exactMix?.delay && options.start === undefined && options.end === undefined) {
    project = { ...project, exactMix: { ...project.exactMix, delay: 0 } };
  }
  const finished = heardMix(project, audio, { onlyTracks, includeMaster });
  // Last of all, so that no limiter can undo it. Tracks by themselves don't have it.
  const fade = includeMaster && !onlyTracks ? project.fadeOut ?? 0 : 0;
  // Scheduling a source through Web Audio can round samples at block boundaries. Keep an unchanged
  // whole mix out of the graph, and copy it so normalising the export can never change the original.
  if (finished && options.start === undefined && options.end === undefined && !options.tail
      && finished.mix.masterVolume === project.masterVolume && finished.clip.sampleRate === sampleRate) {
    signal?.throwIfAborted();
    const { length, channels, segments } = finished.clip;
    const out = new AudioBuffer({ length, numberOfChannels: 2, sampleRate });
    const rest = pacer();
    for (const c of [0, 1]) {
      const dest = out.getChannelData(c);
      for (const s of segments) {
        for (let at = 0; at < s.frames; at += 1 << 18) {
          dest.set(stored(finished.clip, channels[c] ? c : 0, s.from + at, s.from + Math.min(s.frames, at + (1 << 18))), s.at + at);
          await rest();
          signal?.throwIfAborted();
        }
      }
    }
    options.onProgress?.(1);
    return fadeSong(out, fade, 0, finished.end);
  }
  keepCopies(project, audio);
  const tracks = finished ? [] : project.tracks.filter((t) => !onlyTracks || onlyTracks.includes(t.id));
  const heard = tracks.filter((t) => !t.muted);
  for (const t of heard) {
    const alone = {
      ...project, exactMix: null,
      tracks: [{ ...t, regions: t.regions.filter((r) => !r.muted), instrument: isWhole(t) ? null : t.instrument }],
    };
    const has = (id: Id) => audio.clip?.(id) ?? audio.get(id);
    if (!neededAssets(alone).every(has)) throw new Error(`Some audio of "${t.name}" isn't loaded. Wait until the song has loaded, or mute the track to leave it out.`);
  }

  const editable = tracks.filter((t) => !isWhole(t) || !isPlain(t));
  const processed = !finished && (project.buses.some((b) => b.effects.length) || editable.some((t) => t.effects.length || t.autoPitch || isGuided(t)));
  // What the finished mix has besides the tracks plays along with them, unless only the tracks are wanted.
  const rest = !finished && !onlyTracks && includeMaster ? project.exactMix?.rest : null;
  const delayed = processed || (!finished && includeMaster && project.mastering !== null) || !!rest;
  const rings = processed || editable.some((t) => t.kind !== 'audio' && t.regions.length);
  const whole = tracks.filter(isUncut).map((t) => t.exact!.assetId);
  const renders = whole.map((id) => audio.clip?.(id) ?? audio.get(id));
  const shares = rest && (options.end === undefined || fade) && audio.shares?.(rest.assetId);
  const whatElse = shares && (audio.clip?.(rest.assetId) ?? audio.get(rest.assetId));
  // The finished mix may ring on after the last clip, and what it has besides the tracks does too.
  const ringing = rest && shares && whatElse ? restEnd(keptParts(project, rest, shares, whatElse.sampleRate), shares, whatElse) : 0;
  const songEnd = finished?.end ?? Math.max(ringing, projectEnd({ ...project, tracks }), ...renders.map((r) => (r ? r.length / r.sampleRate : 0)));
  const end = options.end ?? songEnd;
  // What the rest is still good for has to be known before any part of the render begins.
  for (const t of rest ? heard : []) {
    const render = t.exact && (audio.clip?.(t.exact.assetId) ?? audio.get(t.exact.assetId));
    if (render && !isMeasured(t, project.bpm)) await measureLeft(project, t, 'channels' in render ? render : clipOf(render), hearing(audio, deps ?? realDeps));
    signal?.throwIfAborted();
  }
  const frames = Math.round((end - start + (options.tail ?? (rings && !fade ? 2 : 0))) * sampleRate);
  if (!(frames > 0)) throw new Error('There is nothing to export yet. Add a clip, or choose a longer range.');

  // The song keeps its place on that grid, so that a part of it sounds like in the whole.
  const lead = (delayed ? Math.ceil((SILENCE * sampleRate) / GRID) * GRID : 0) + (Math.round(start * sampleRate) % GRID);
  const total = frames + lead + (delayed ? HEADROOM * sampleRate : 0);
  // Build only what is heard: the finished mix or the tracks.
  const bare = { ...project, tracks: [], buses: [], mastering: null };
  const heardProject = finished
    ? { ...bare, exactMix: { ...finished.mix, signature: soundSignature(bare), rest: null } }
    : { ...project, exactMix: rest ? { ...project.exactMix!, signature: '' } : null };

  let told = 0;
  const tell = (fraction: number) => { if (fraction > told) options.onProgress?.(told = fraction); };
  const graphs: Graph[] = [];
  let stopped = false;
  const stopping = new AbortController();
  const stop = (reason?: unknown) => {
    stopped = true;
    stopping.abort(reason);
    for (const g of graphs) g.dispose();
  };
  let fail: (reason: unknown) => void;
  const cancelled = new Promise<never>((_, reject) => { fail = reject; });
  const cancel = (reason: unknown) => {
    stop(reason);
    fail(reason);
  };
  const onProgress = (fraction: number) => {
    if (stopped) return;
    try { tell(fraction); } catch (error) {
      cancel(error);
      throw error;
    }
  };
  const build = async (channels: number, part?: GraphOptions['part']) => {
    stopping.signal.throwIfAborted();
    const ctx = new OfflineAudioContext(channels, total, sampleRate);
    const graph = await createGraph(ctx, heardProject, audio, { deps, onlyTracks, includeMaster, render: true, part });
    graphs.push(graph);
    if (stopped) graph.dispose();
    stopping.signal.throwIfAborted();
    return { ctx, graph };
  };
  const playAll = ({ ctx, graph }: { ctx: OfflineAudioContext; graph: Graph }, tell: (fraction: number) => void) => (
    play(ctx, graph, [start, end, lead / sampleRate], !!options.allAtOnce, () => stopped, tell)
  );

  const work = async (): Promise<AudioBuffer> => {
    const heavy = tracks.filter((t) => isAudible(project, t) && workOf(t) > 0);
    const busesOf = (some: Track[]) => heardBuses(project, some).map((b) => b.id);
    const channels = 2 + 2 * busesOf(heavy).length;
    const pays = heavy.reduce((sum, t) => sum + workOf(t), 0) * (total / sampleRate) > WORTH;
    // A context has at most 32 channels.
    const most = channels > 32 ? 1 : options.groups;
    if (heavy.length && (options.workers ?? (pays && !most && !deps && !options.allAtOnce && typeof Worker !== 'undefined'))) {
      try {
        const { renderInWorkers } = await import('./soft/pool.ts');
        const heard = tracks.filter((t) => isAudible(project, t));
        const out = await renderInWorkers({
          project: heardProject, audio, heavy: heard.filter((t) => !isPlain(t)).toSorted((a, b) => workOf(b) - workOf(a)), plain: heard.filter(isPlain), buses: busesOf(heard),
          sampleRate, start, end, lead: lead / sampleRate, total, frames, onlyTracks, includeMaster, workers: Math.max(1, Math.min(12, spare())), room: roomForWorkers(total, busesOf(heard).length), signal: stopping.signal,
          onProgress: (parts, last) => onProgress(Math.min(0.999, (1 - LAST) * parts + LAST * last)),
        });
        if (out) return out;
      } catch (error) {
        if (stopped) throw error;
        console.warn('Rendering in workers failed, so the browser does it alone.', error);
      }
    }
    // Every group puts out its whole length as 32-bit samples, all of them there at once until the last pass is over.
    // Six minutes of stereo are 127 MB, and as much again for every bus.
    const count = most ?? (pays ? Math.min(8, spare(), Math.floor(room() / (4 * channels * total))) : 1);
    const groups = count > 1 && heavy.length > 1 ? shareOut(heavy, count) : [];

    const parts = await Promise.all(groups.map((g) => build(2 + 2 * busesOf(g).length, { only: new Set(g.map((t) => t.id)) })));
    // Sound has to reach every effect at the same moment as in a single pass, or some would come out a little different.
    const latency = Math.max(0, ...parts.map((p) => p.graph.trackLatency));
    const done = parts.map(() => 0);
    const sounds: AudioBuffer[] = [];
    try {
      await Promise.all(parts.map(async (p, i) => {
        p.graph.trackLatency = latency;
        sounds[i] = await playAll(p, (f) => {
          done[i] = f;
          onProgress(((1 - LAST) * done.reduce((a, b) => a + b, 0)) / done.length);
        });
      }));
      const last = await build(2, parts.length ? { without: new Set(groups.flat().map((t) => t.id)), latency } : undefined);
      parts.forEach((p, i) => {
        last.graph.join(sounds[i]!, [...p.graph.buses.keys()]);
        p.graph.dispose();
      });
      const from = parts.length ? 1 - LAST : 0;
      const out = await playAll(last, (f) => { if (f < 1) onProgress(from + f * (1 - from)); });
      return await takeOut(out, Math.min(lead + Math.round(last.graph.latency * sampleRate), total - frames), frames);
    } finally {
      sounds.forEach(letGo);
    }
  };

  const abort = () => cancel(signal!.reason);
  signal?.addEventListener('abort', abort, { once: true });
  try {
    signal?.throwIfAborted();
    const out = await Promise.race([work(), cancelled]);
    onProgress(1);
    return fadeSong(out, fade, start, songEnd);
  } catch (error) {
    if (error !== LATE) throw error;
  } finally {
    stop();
    signal?.removeEventListener('abort', abort);
  }
  // Do it without any pauses.
  return renderProject(project, audio, { ...options, end, onProgress: tell, allAtOnce: true });
}
