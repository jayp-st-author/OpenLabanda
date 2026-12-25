/** One part of a render, worked out by our own mixer in a Web Worker: a track, or all that needs the whole mix. See pool.ts. */
import type { Id, Project, Track } from '../../model/types.ts';
import { isGuided } from '../../model/ops.ts';
import { type Left, measured } from '../added.ts';
import { createGraph, realDeps } from '../graph.ts';
import { isPieced, isUncut, isWhole } from '../kept.ts';
import { type Match, matches } from '../match.ts';
import type { Shares } from '../mastering.ts';
import { type AudioSource, type Clip, stored } from '../regions.ts';
import { keepSpans, type Span } from '../stretch.ts';
import { names, OfflineAudioContext } from './context.ts';
import { AudioBuffer } from './core.ts';

export interface Sound {
  id: Id;
  sampleRate: number;
  length: number;
  channels: number;
  /** Not there when only stretched copies of it are played. */
  clip?: Clip;
  shares?: Shares;
  /** What of it was stretched in the untouched song. */
  spans?: Span[];
}

export interface Job {
  project: Project;
  /** Those that the sound going in or out has channels for. */
  buses: Id[];
  sounds: Sound[];
  sampleRate: number;
  /** Seconds of the song. */
  start: number;
  end: number;
  /** Seconds of silence before it. */
  lead: number;
  /** Frames to work out, and how many at a time. */
  total: number;
  step: number;
  onlyTracks?: Id[];
  includeMaster: boolean;
  /** What is known of effects on top of the original app's renders; see added.ts. */
  measured: Map<string, Left>;
  /** What brings our own sound to the original app's; see match.ts. */
  matches: Map<Id, Match>;
  /** The track this is about, or null for the last pass. */
  track: Id | null;
  /** The tracks that others work on. */
  heavy: Id[];
}

export type Sent = { job: Job } | { latency: number } | { stretched: Clip } | { failed: string } | { sound: Float32Array<ArrayBuffer>[] | null };
export type Reply =
  | { latency: number }
  | { stretch: Span; id: Id }
  /** `sound` has two channels for the direct sound and for each of the `buses`; null is silence. The mix is `late` frames late. */
  | { at: number; sound: Float32Array<ArrayBuffer>[] | null; buses: Id[]; late: number }
  | { error: string };

Object.assign(globalThis, names);
const post = (reply: Reply, transfer: Transferable[] = []): void => self.postMessage(reply, { transfer });

/** What came in and hasn't been asked for yet, or who waits for more. */
const inbox: Exclude<Sent, { job: Job }>[] = [];
let waiting: (() => void) | undefined;
self.onmessage = ({ data }: MessageEvent<Sent>) => {
  if ('job' in data) {
    inbox.length = 0;
    work(data.job).catch((error: unknown) => post({ error: error instanceof Error ? error.message : String(error) }));
    return;
  }
  inbox.push(data);
  waiting?.();
};

/** Answers come one at a time and in the order they were asked for, except the latency, which comes when it is known. */
async function next<K extends string>(key: K): Promise<Extract<Sent, Record<K, unknown>>> {
  for (;;) {
    const i = inbox.findIndex((m) => key in m || 'failed' in m);
    if (i >= 0) {
      const [message] = inbox.splice(i, 1);
      if ('failed' in message!) throw new Error(message.failed);
      return message as Extract<Sent, Record<K, unknown>>;
    }
    await new Promise<void>((resolve) => { waiting = resolve; });
  }
}

/** The sounds that were sent, as the graph asks for them. */
function sourceOf(sounds: Sound[]): { audio: AudioSource; idOf: Map<object, Id> } {
  const byId = new Map(sounds.map((s) => [s.id, s]));
  const buffers = new Map<Id, AudioBuffer>();
  const idOf = new Map<object, Id>();
  const get = (id: Id) => {
    const sound = byId.get(id);
    if (!sound) return undefined;
    let buffer = buffers.get(id);
    if (!buffer) {
      const { clip, channels: numberOfChannels, length, sampleRate } = sound;
      const whole = clip && !clip.values && clip.segments.length === 1 && clip.channels[0]!.length === length;
      buffer = new AudioBuffer({ length, numberOfChannels, sampleRate }, whole ? clip.channels as Float32Array<ArrayBuffer>[] : undefined);
      if (clip && !whole) clip.channels.forEach((_, c) => { for (const s of clip.segments) buffer!.copyToChannel(stored(clip, c, s.from, s.from + s.frames), c, s.at); });
      buffers.set(id, buffer);
      idOf.set(buffer, id);
      if (sound.spans) keepSpans(buffer as unknown as globalThis.AudioBuffer, sound.spans);
    }
    return buffer as unknown as globalThis.AudioBuffer;
  };
  return { audio: { get, clip: (id) => byId.get(id)?.clip, shares: (id) => byId.get(id)?.shares }, idOf };
}

const asContext = (ctx: OfflineAudioContext) => ctx as unknown as BaseAudioContext;

/** How late the effects of these tracks make them, found out by building them without anything to play. */
async function latencyOf(project: Project, ids: Id[], sampleRate: number): Promise<number> {
  const tracks = project.tracks.filter((t) => ids.includes(t.id)).map((t): Track => ({
    ...t, kind: 'audio', instrument: null, regions: [], sends: [],
    // Where only the render plays, its own effects delay nothing. Changed ones do.
    ...(isWhole(t) || isGuided(t) ? { exact: { ...t.exact!, made: undefined } } : { playback: 'editable' }),
  }));
  const graph = await createGraph(asContext(new OfflineAudioContext(2, 1, sampleRate)), { ...project, tracks, buses: [], exactMix: null, mastering: null }, new Map(), { render: true });
  graph.dispose();
  return graph.trackLatency;
}

async function work({ project, buses, sounds, sampleRate, start, end, lead, total, step, onlyTracks, includeMaster, track, heavy, ...job }: Job): Promise<void> {
  for (const [key, left] of job.measured) measured.set(key, left);
  for (const [id, match] of job.matches) matches.set(id, match);
  const { audio, idOf } = sourceOf(sounds);
  const latency = track === null ? await latencyOf(project, heavy, sampleRate) : 0;
  if (track === null) post({ latency });
  let turn: Promise<unknown> = Promise.resolve();
  const deps = {
    ...realDeps,
    stretched: (source: object, span: Span) => {
      const answer = turn.then(async () => {
        post({ stretch: span, id: idOf.get(source)! });
        return (await next('stretched')).stretched;
      });
      turn = answer.catch(() => {});
      return answer;
    },
  };
  const channels = track === null ? 2 : 2 + 2 * buses.length;
  const ctx = new OfflineAudioContext(channels, total, sampleRate);
  const part = track === null ? { without: new Set(project.tracks.map((t) => t.id)), latency } : { only: new Set([track]) };
  const graph = await createGraph(asContext(ctx), project, audio, { deps, onlyTracks, includeMaster, render: true, part });
  if (track !== null) graph.trackLatency = (await next('latency')).latency;
  // Only automation could still turn something up that begins at zero.
  ctx.settled = track === null || ((!isPieced(project.tracks[0]!) || isUncut(project.tracks[0]!)) && Object.values(project.tracks[0]!.automation).every((points) => !points.length));
  const late = Math.round((lead + graph.latency) * sampleRate);
  const ahead = (2 * step) / sampleRate;
  const run = graph.schedule(start, lead, end, Math.min(end, start + ahead));
  for (let at = 0; at * step < total; at++) {
    const from = at * step;
    if (from) run.advance(from / sampleRate + ahead);
    const length = Math.min(step, total - from);
    if (track === null) {
      const { sound } = await next('sound');
      if (sound) graph.join(new AudioBuffer({ length, numberOfChannels: sound.length, sampleRate }, sound) as unknown as globalThis.AudioBuffer, buses);
    }
    const out = Array.from({ length: channels }, () => new Float32Array(length));
    const sound = ctx.render(out) ? out : null;
    post({ at, sound, buses, late }, sound?.map((c) => c.buffer));
  }
  graph.dispose();
}
