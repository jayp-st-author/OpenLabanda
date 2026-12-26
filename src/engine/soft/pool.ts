/**
 * Renders in Web Workers with our own mixer (context.ts), because browsers run all processors of a page one after another.
 *
 * Every heavy track is a job of its own, the heaviest first, and each worker takes the next one. They send their
 * sound in pieces, which are added up here and go on to one more worker as soon as all tracks have given theirs. That one
 * does what needs the whole mix, at the same time. Plain tracks are added up here, so their sounds need no copies.
 */
import type { Id, Project, Track } from '../../model/types.ts';
import { measured } from '../added.ts';
import { matches } from '../match.ts';
import { pacer } from '../pacer.ts';
import { createGraph, heardBuses, realDeps } from '../graph.ts';
import { clipOf, needsStretch, type AudioSource, type Clip } from '../regions.ts';
import { importedSpans } from '../stretch.ts';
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
  /** Seconds of silence before it. */
  lead: number;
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
/** Frames of the plain tracks that are added up in one go. */
const SLICE = 1 << 14;
/** Seconds between two looks at whether anything has come in, and how many in vain mean that nothing will. */
const LOOK = 10, LOOKS = 6;
/** Bytes a worker takes besides its sounds. Measured in Node: 16 MB with nothing to do, 51 to 66 with the effects of a heavy track. */
const WORKER = 65e6;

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
  const play = new Set([...pads.map((p) => p.assetId), ...regions.filter((r) => !needsStretch(r)).map((r) => r.assetId), ...(t.playback === 'exact' && t.exact ? [t.exact.assetId] : [])]);
  const shapes = new Set(regions.map((r) => r.assetId).filter((id) => !play.has(id)));
  const other = new Set(regions.filter(needsStretch).map((r) => r.assetId));
  return [
    ...[...play].flatMap((id) => soundOf(audio, id, true, pads.some((p) => p.assetId === id))),
    ...[...shapes].flatMap((id) => soundOf(audio, id, false)),
  ].map((s) => (other.has(s.id) ? { ...s, spans: importedSpans(audio.get(s.id)!) } : s));
}

const bytesOf = ({ channels }: Clip): number => channels.reduce((n, c) => n + c.byteLength, 0);
/** Copies, because what is sent away is gone. */
async function copyOf(clip: Clip): Promise<Clip> {
  const rest = pacer();
  const channels = clip.channels.map((c) => new (c.constructor as typeof Float32Array)(c.length));
  for (const [i, to] of channels.entries()) {
    for (let at = 0; at < to.length; at += 1 << 20) {
      to.set(clip.channels[i]!.subarray(at, at + (1 << 20)), at);
      await rest();
    }
  }
  return { ...clip, channels };
}

let turn: Promise<unknown> = Promise.resolve();

/** Renders take turns, because each may use all the room and processors there are; one track by itself never does. Null when there isn't enough room even alone. */
export function renderInWorkers(options: PoolOptions): Promise<AudioBuffer | null> {
  const { signal, onlyTracks } = options;
  if (onlyTracks?.length === 1) return render(options);
  const before = turn;
  const mine = (async () => {
    signal.throwIfAborted();
    await Promise.race([before, new Promise((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true }); })]);
    return render(options);
  })();
  // Keeps no sound: only that both are over.
  turn = Promise.allSettled([before, mine]).then(() => {});
  return mine;
}

async function render(options: PoolOptions): Promise<AudioBuffer | null> {
  const { project, audio, heavy, plain, buses, sampleRate, start, end, lead, total, frames, onlyTracks, includeMaster, onProgress, signal } = options;
  const step = Math.ceil((PIECE * sampleRate) / BLOCK) * BLOCK;
  const pieces = Math.ceil(total / step);
  const base = { sampleRate, start, end, lead, total, step, onlyTracks, includeMaster, measured, matches, heavy: heavy.map((t) => t.id) };

  const jobs = heavy.map((t) => {
    const sounds = soundsOf(audio, t);
    const stretched = t.regions.reduce((sum, r) => sum + (r.type === 'audio' && !r.muted && needsStretch(r) ? r.duration : 0), 0);
    return {
      job: {
        ...base, sounds, track: t.id, buses: heardBuses(project, [t]).map((b) => b.id),
        project: { ...project, exactMix: null, tracks: [t] },
      } satisfies Job,
      bytes: WORKER + 8 * sampleRate * stretched + sounds.reduce((n, s) => n + (s.clip ? bytesOf(s.clip) : 0), 0),
    };
  });
  const rest = includeMaster && !onlyTracks ? project.exactMix?.rest : null;
  const whole: Job = { ...base, project, buses, track: null, sounds: rest ? soundOf(audio, rest.assetId, true) : [] };

  // The sum of what has come in. Twice as precise, so that it doesn't matter who comes first.
  const sums = new Map<number, Float64Array[]>();
  const missing = Array.from({ length: pieces }, () => heavy.length);

  // The largest that could be at work together. What is finished takes no more than the sums it came from, which are gone by then.
  let left = options.room - WORKER - total * 16 * (1 + buses.length) - whole.sounds.reduce((n, s) => n + bytesOf(s.clip!), 0);
  let most = 0;
  for (const { bytes } of jobs.toSorted((a, b) => b.bytes - a.bytes)) if ((left -= bytes) > 0 && most < options.workers) most++;
  if (!most) return null;

  /** What is finished, and the frame each piece begins at. */
  const made: { from: number; sound: Float32Array<ArrayBuffer>[] }[] = [];
  const workers: Worker[] = [];
  // Finished, failed or stopped: from then on nothing is started or told any more.
  let ended = false;
  let fail: (error: unknown) => void = () => {};
  const failed = new Promise<never>((_, reject) => {
    fail = (error) => {
      ended = true;
      reject(error);
    };
  });
  const stop = () => fail(signal.reason);
  signal.addEventListener('abort', stop, { once: true });
  /** Looks since the last message, and stretched clips that a worker is waiting for, which may take long. */
  let [looks, stretching] = [0, 0];
  const open = (): Worker => {
    if (ended) throw new Error('This render is over.');
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker.onerror = (e) => fail(new Error(e.message || 'A worker could not be started.'));
    worker.onmessageerror = () => fail(new Error('A message from a worker could not be read.'));
    workers.push(worker);
    return worker;
  };
  const send = (worker: Worker, message: Sent, transfer: Transferable[] = []) => worker.postMessage(message, transfer);
  const give = async (worker: Worker, job: Job) => {
    const sounds: Sound[] = [];
    for (const s of job.sounds) {
      if (ended) return;
      sounds.push(s.clip ? { ...s, clip: await copyOf(s.clip) } : s);
    }
    if (ended) return;
    send(worker, { job: { ...job, sounds } }, sounds.flatMap((s) => s.clip?.channels.map((c) => c.buffer as ArrayBuffer) ?? []));
  };
  const listen = (worker: Worker, hear: (reply: Exclude<Reply, { error: string }>) => void) => {
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (ended) return;
      looks = 0;
      try {
        if ('error' in data) throw new Error(data.error);
        hear(data);
      } catch (error) { fail(error); }
    };
  };

  let [tracksDone, lastDone] = [0, 0];
  const tell = () => onProgress(tracksDone / (heavy.length * pieces), lastDone / pieces);
  const work = async (): Promise<AudioBuffer> => {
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
        if ('latency' in reply) { late = Math.round((lead + reply.latency) * sampleRate); latencyKnown(reply.latency); }
        if (!('at' in reply)) return;
        const { at, sound } = reply;
        const from = at * step - Math.min(reply.late, total - frames);
        if (sound && from < frames && from + sound[0]!.length > 0) made.push({ from, sound });
        lastDone++;
        tell();
        if (lastDone === pieces) resolve();
      });
    });
    give(last, whole).catch(fail);

    const add = (at: number, sound: Float32Array[], into: Id[], skip = 0) => {
      let sum = sums.get(at);
      if (!sum) sums.set(at, sum = Array.from({ length: 2 + 2 * buses.length }, () => new Float64Array(Math.min(step, total - at * step))));
      sound.forEach((data, c) => {
        const to = sum[c < 2 ? c : 2 + 2 * buses.indexOf(into[(c >> 1) - 1]!) + (c & 1)]!;
        for (let i = 0; i < data.length; i++) to[skip + i]! += data[i]!;
      });
    };
    const rest = pacer();
    /** All heavy tracks have given this piece: the plain ones join in, a little at a time so that the page can answer, and it goes on. */
    const join = async (at: number) => {
      if (ended) return;
      const first = Math.round(start * sampleRate), origin = at * step - late + first;
      const from = Math.max(first, origin), to = Math.min(Math.round(end * sampleRate), origin + Math.min(step, total - at * step));
      const silent = [new Float32Array(), new Float32Array()], ids = light ? [...light.buses.keys()] : [];
      for (let a = from; light && a < to; a += SLICE) {
        const sound = [null, ...ids].map((id) => light.plainMix(a, Math.min(to, a + SLICE), id));
        if (sound.some(Boolean)) add(at, sound.flatMap((x) => x ?? silent), ids, a - origin);
        await rest();
        if (ended) return;
      }
      const whole = sums.get(at)?.map((data) => new Float32Array(data)) ?? null;
      sums.delete(at);
      send(last, { sound: whole }, whole?.map((c) => c.buffer));
    };
    // One piece after the other, because the last worker takes them as they come.
    let joined = Promise.resolve();
    const count = (at: number) => {
      if (!--missing[at]!) joined = joined.then(() => join(at)).catch(fail);
    };

    const queue = jobs.map((j) => j.job);
    const run = async (worker: Worker): Promise<void> => {
      for (let job = queue.shift(); job; job = queue.shift()) {
        await new Promise<void>((resolve) => {
          listen(worker, (reply) => {
            if ('stretch' in reply) {
              // Here, because playback has its copies here too.
              stretching++;
              realDeps.stretched(audio.get(reply.id)!, reply.stretch).then(copyOf).then((stretched) => {
                stretching--;
                looks = 0;
                if (ended) return;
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
          give(worker, job).then(() => latency).then((l) => send(worker, { latency: l })).catch(fail);
        });
      }
      // Its memory is needed elsewhere.
      worker.terminate();
    };
    await Promise.all([finished, ...Array.from({ length: most }, () => run(open()))]);
    const out = new AudioBuffer({ length: frames, numberOfChannels: 2, sampleRate });
    for (let piece = made.pop(); piece && !ended; piece = made.pop()) {
      const { from, sound } = piece;
      sound.forEach((data, c) => out.copyToChannel(data.subarray(Math.max(0, -from)), c, Math.max(0, from)));
      await rest();
    }
    return out;
  };
  // A browser may end a worker without a word. Counted in looks, so that a computer waking up doesn't take its sleep for silence.
  const watch = setInterval(() => { if (!stretching && ++looks >= LOOKS) fail(new Error('The workers have stopped answering.')); }, LOOK * 1000);
  try {
    signal.throwIfAborted();
    return await Promise.race([work(), failed]);
  } finally {
    ended = true;
    clearInterval(watch);
    signal.removeEventListener('abort', stop);
    for (const worker of workers) worker.terminate();
  }
}
