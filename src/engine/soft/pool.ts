/**
 * Renders in Web Workers with our own mixer (context.ts), because browsers run all processors of a page one after another.
 *
 * Every heavy track is a job of its own, the heaviest first, and each worker takes the next one. They send their
 * sound in pieces, which are added up here and go on to one more worker as soon as all tracks have given theirs. That one
 * does what needs the whole mix, at the same time. Plain tracks are added up here, so their sounds need no copies.
 */
import type { Id, Project, Track } from '../../model/types.ts';
import { createGraph, openSends, realDeps } from '../graph.ts';
import { clipOf, needsStretch, type AudioSource, type Clip } from '../regions.ts';
import { BLOCK } from './core.ts';
import type { Job, Reply, Sent, Sound } from './worker.ts';

export interface PoolOptions {
  project: Project;
  audio: AudioSource;
  /** Tracks for workers, the heaviest first, and those that are nothing but recorded sound. */
  heavy: Track[];
  plain: Track[];
  /** Buses that get something from any track. */
  buses: Id[];
  sampleRate: number;
  start: number;
  end: number;
  /** Frames to work out, and how many are wanted once what makes them late is cut off. */
  total: number;
  frames: number;
  onlyTracks?: Id[];
  includeMaster: boolean;
  /** Most workers for tracks, and bytes for all of this. */
  workers: number;
  room: number;
  /** Tells how much of the tracks and how much of the last pass is done. */
  onProgress: (tracks: number, last: number) => void;
  signal: AbortSignal;
}

/** Seconds in a piece. */
const PIECE = 5;
/** Bytes a worker takes with nothing to play. */
const WORKER = 40e6;

/** What a worker is told of a sound. With `play`, it gets a copy of it. */
function soundOf(audio: AudioSource, id: Id, play: boolean, pad = false): Sound[] {
  const buffer = !play || pad ? audio.get(id) : undefined;
  // Surround sound is mixed down by the browser.
  if (pad && buffer && buffer.numberOfChannels > 2) throw new Error('Sounds with more than two channels are left to the browser.');
  const clip = buffer ? clipOf(buffer) : audio.clip?.(id) ?? (audio.get(id) && clipOf(audio.get(id)!));
  if (!clip) return [];
  const { sampleRate, length, channels } = clip;
  return [{ id, sampleRate, length, channels: channels.length, ...(play && { clip }), shares: audio.shares?.(id) }];
}

/** The sounds one track needs. */
function soundsOf(audio: AudioSource, t: Track): Sound[] {
  const regions = t.regions.flatMap((r) => (r.type === 'audio' && !r.muted ? [r] : []));
  const pads = t.kind === 'audio' ? [] : t.instrument?.pads ?? [];
  const play = new Set([...pads.map((p) => p.assetId), ...regions.filter((r) => !needsStretch(r)).map((r) => r.assetId)]);
  const shapes = new Set(regions.map((r) => r.assetId).filter((id) => !play.has(id)));
  return [
    ...[...play].flatMap((id) => soundOf(audio, id, true, pads.some((p) => p.assetId === id))),
    ...[...shapes].flatMap((id) => soundOf(audio, id, false)),
  ];
}

const bytesOf = ({ channels }: Clip): number => channels.reduce((n, c) => n + c.byteLength, 0);
/** Copies, because what is sent away is gone. */
const copyOf = (clip: Clip): Clip => ({ ...clip, channels: clip.channels.map((c) => c.slice()) });

export async function renderInWorkers(options: PoolOptions): Promise<AudioBuffer> {
  const { project, audio, heavy, plain, buses, sampleRate, start, end, total, frames, onlyTracks, includeMaster, onProgress, signal } = options;
  const step = Math.ceil((PIECE * sampleRate) / BLOCK) * BLOCK;
  const pieces = Math.ceil(total / step);
  const out = new AudioBuffer({ length: frames, numberOfChannels: 2, sampleRate });
  const base = { sampleRate, start, end, total, step, onlyTracks, includeMaster, heavy: heavy.map((t) => t.id) };

  const jobs = heavy.map((t) => {
    const sounds = soundsOf(audio, t);
    const stretched = t.regions.reduce((sum, r) => sum + (r.type === 'audio' && !r.muted && needsStretch(r) ? r.duration : 0), 0);
    return {
      job: {
        ...base, sounds, track: t.id,
        project: { ...project, exactMix: null, tracks: [t], buses: project.buses.filter((b) => openSends(t).some((s) => s.busId === b.id)) },
      } satisfies Job,
      bytes: WORKER + 8 * sampleRate * stretched + sounds.reduce((n, s) => n + (s.clip ? bytesOf(s.clip) : 0), 0),
    };
  });
  const rest = includeMaster && !onlyTracks ? project.exactMix?.rest : null;
  const whole: Job = { ...base, project: { ...project, buses: project.buses.filter((b) => buses.includes(b.id)) }, track: null, sounds: rest ? soundOf(audio, rest.assetId, true) : [] };

  // The sum of what has come in. Twice as precise, so that it doesn't matter who comes first.
  const sums = new Map<number, Float64Array[]>();
  const missing = Array.from({ length: pieces }, () => heavy.length);

  // The largest that could be at work together.
  let left = options.room - WORKER - total * 16 * (1 + buses.length) - frames * 8 - whole.sounds.reduce((n, s) => n + bytesOf(s.clip!), 0);
  let most = 0;
  for (const { bytes } of jobs.toSorted((a, b) => b.bytes - a.bytes)) if ((left -= bytes) > 0 && most < options.workers) most++;

  const workers: Worker[] = [];
  let fail: (error: unknown) => void = () => {};
  const failed = new Promise<never>((_, reject) => { fail = reject; });
  const stop = () => fail(signal.reason);
  signal.addEventListener('abort', stop, { once: true });
  const open = (): Worker => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker.onerror = (e) => fail(new Error(e.message || 'A worker could not be started.'));
    workers.push(worker);
    return worker;
  };
  const send = (worker: Worker, message: Sent, transfer: Transferable[] = []) => worker.postMessage(message, transfer);
  const give = (worker: Worker, job: Job) => {
    const sounds = job.sounds.map((s) => (s.clip ? { ...s, clip: copyOf(s.clip) } : s));
    send(worker, { job: { ...job, sounds } }, sounds.flatMap((s) => s.clip?.channels.map((c) => c.buffer as ArrayBuffer) ?? []));
  };
  const listen = (worker: Worker, hear: (reply: Exclude<Reply, { error: string }>) => void) => {
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      try {
        if ('error' in data) throw new Error(data.error);
        hear(data);
      } catch (error) { fail(error); }
    };
  };

  let [tracksDone, lastDone] = [0, 0];
  const tell = () => onProgress(tracksDone / (heavy.length * pieces), lastDone / pieces);
  const work = async (): Promise<void> => {
    // Never plays; it is here for what it knows about plain tracks.
    const light = plain.length ? await createGraph(new OfflineAudioContext(2, 1, sampleRate), { ...project, exactMix: null, tracks: plain }, audio, {
      onlyTracks, includeMaster, render: true, part: { only: new Set(plain.map((t) => t.id)) },
    }) : null;
    const last = open();
    let late = 0;
    let latencyKnown: (latency: number) => void;
    const latency = new Promise<number>((resolve) => { latencyKnown = resolve; });
    const finished = new Promise<void>((resolve) => {
      listen(last, (reply) => {
        if ('latency' in reply) { late = Math.round(reply.latency * sampleRate); latencyKnown(reply.latency); }
        if (!('at' in reply)) return;
        const { at, sound } = reply;
        const from = at * step - Math.min(reply.late, total - frames);
        sound?.forEach((data, c) => { if (from < frames && from + data.length > 0) out.copyToChannel(data.subarray(Math.max(0, -from)), c, Math.max(0, from)); });
        lastDone++;
        tell();
        if (lastDone === pieces) resolve();
      });
    });
    give(last, whole);

    const add = (at: number, sound: Float32Array[], into: Id[], skip = 0) => {
      let sum = sums.get(at);
      if (!sum) sums.set(at, sum = Array.from({ length: 2 + 2 * buses.length }, () => new Float64Array(Math.min(step, total - at * step))));
      sound.forEach((data, c) => {
        const to = sum[c < 2 ? c : 2 + 2 * buses.indexOf(into[(c >> 1) - 1]!) + (c & 1)]!;
        for (let i = 0; i < data.length; i++) to[skip + i]! += data[i]!;
      });
    };
    /** A track has given its piece. After the last one, the plain ones join in and it goes on. */
    const count = (at: number) => {
      if (--missing[at]!) return;
      const first = Math.round(start * sampleRate), origin = at * step - late + first;
      const from = Math.max(first, origin), to = Math.min(Math.round(end * sampleRate), origin + Math.min(step, total - at * step));
      if (light && to > from) {
        const silent = [new Float32Array(), new Float32Array()], ids = [...light.buses.keys()];
        const sound = [null, ...ids].map((id) => light.plainMix(from, to, id));
        if (sound.some(Boolean)) add(at, sound.flatMap((x) => x ?? silent), ids, from - origin);
      }
      const whole = sums.get(at)?.map((data) => Float32Array.from(data)) ?? null;
      sums.delete(at);
      send(last, { sound: whole }, whole?.map((c) => c.buffer));
    };

    const queue = jobs.map((j) => j.job);
    const run = async (worker: Worker): Promise<void> => {
      for (let job = queue.shift(); job; job = queue.shift()) {
        await new Promise<void>((resolve) => {
          listen(worker, (reply) => {
            if ('stretch' in reply) {
              // Here, because playback has its copies here too.
              realDeps.stretched(audio.get(reply.id)!, reply.stretch).then((clip) => {
                const stretched = copyOf(clip);
                send(worker, { stretched }, stretched.channels.map((c) => c.buffer as ArrayBuffer));
              }).catch(fail);
            } else if ('at' in reply) {
              if (reply.sound) add(reply.at, reply.sound, reply.buses);
              count(reply.at);
              tracksDone++;
              tell();
              if (reply.at === pieces - 1) resolve();
            }
          });
          give(worker, job);
          void latency.then((l) => send(worker, { latency: l }));
        });
      }
      // Its memory is needed elsewhere.
      worker.terminate();
    };
    await Promise.all([finished, ...Array.from({ length: Math.max(1, most) }, () => run(open()))]);
  };
  try {
    signal.throwIfAborted();
    await Promise.race([work(), failed]);
    return out;
  } finally {
    signal.removeEventListener('abort', stop);
    for (const worker of workers) worker.terminate();
  }
}
