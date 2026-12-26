/** A stretch of the song to practise: rendered once as it sounds, then made slower and cut into a round that can follow itself. */
import type { Id, Project } from '../model/types.ts';
import type { AudioSource } from './regions.ts';
import { SILENT_END } from './graph.ts';
import { renderProject, type RenderOptions } from './offline.ts';
import { atSpeed } from './stretch.ts';

/** Seconds of the song. */
export interface Stretch { start: number; end: number }
/** A stretch of the mix with some of the song around it, which begins at `from`. */
export interface Mix { sound: AudioBuffer; from: number }
/** One time through the stretch. The buffer begins `lead` seconds before it, to fade in over the end of the round before. */
export interface Round { buffer: AudioBuffer; lead: number; /** Seconds it takes at its speed. */ seconds: number }

/** The most of a song to practise at a time, in seconds. At a quarter of the speed that is 85 MB of sound. */
export const MOST = 60;
/** Seconds rendered on both sides, for the stretching to settle in. */
const PAD = 0.5;
/** Seconds in which one round gives way to the next. */
const FADE = 0.005;

/** The song without one track, which somebody plays or sings instead. If it was the only soloed one, the others are heard. */
const without = (p: Project, id: Id | null): Project => (
  id === null ? p : { ...p, tracks: p.tracks.map((t) => (t.id === id ? { ...t, muted: true, solo: false } : t)) }
);

/** Without the song's fade-out, like the playback loop. */
export async function mixOf(project: Project, audio: AudioSource, { start, end }: Stretch, muted: Id | null, options: Pick<RenderOptions, 'signal' | 'onProgress'> = {}): Promise<Mix> {
  const from = Math.max(0, start - PAD);
  return { sound: await renderProject({ ...without(project, muted), fadeOut: undefined }, audio, { start: from, end: end + PAD, tail: 0, ...options }), from };
}

export async function roundOf({ sound, from }: Mix, { start, end }: Stretch, speed: number): Promise<Round> {
  const channels = await atSpeed(sound, speed);
  const { sampleRate } = sound;
  const fade = Math.round(FADE * sampleRate);
  const frames = Math.round(((end - start) / speed) * sampleRate) + fade;
  const first = Math.round(((start - from) / speed) * sampleRate) - fade;
  const buffer = new AudioBuffer({ length: frames + SILENT_END, numberOfChannels: channels.length, sampleRate });
  channels.forEach((data, c) => {
    const out = buffer.getChannelData(c);
    out.set(data.subarray(Math.max(0, first), first + frames), Math.max(0, -first));
    for (let i = 0; i < fade; i++) {
      out[i]! *= i / fade;
      out[frames - 1 - i]! *= i / fade;
    }
  });
  return { buffer, lead: fade / sampleRate, seconds: (frames - fade) / sampleRate };
}
