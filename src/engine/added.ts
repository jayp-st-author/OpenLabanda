/**
 * How much of the original app's render is left behind effects that were added to it.
 *
 * What the finished mix has besides our mixer's (rest.ts) belongs to the tracks as they were, and is measured behind
 * mastering, where an added effect can't reach it any more. Most of it is the same sound as the track, a little louder
 * or softer. So it has to become louder and softer with the part of that sound that the effect lets through: all of it
 * for a reverb on top, half of it for one that halves the volume, nothing for one that plays something else.
 */
import type { Track } from '../model/types.ts';
import { lane } from '../model/types.ts';
import { addedTo, digest, isOn, mixesAdded } from '../model/ops.ts';
import type { EffectChain, GraphDeps } from './graph.ts';
import { addClip, type Clip } from './regions.ts';
import { prepareWorklets } from './worklet.ts';

/** For the left and the right side, 1 for all of it. */
export type Left = readonly [number, number];
const ALL: Left = [1, 1];
/** Seconds that are listened to, where the track is loudest, and before that for effects to get going. */
const LISTEN = 4;
const LEAD_IN = 1;
/** As loud as rest.ts lets a part of the rest become. */
const MOST = 4;
/** Results for the latest settings, and the latest of each track. Renders in workers are given them. */
export const measured = new Map<string, Left>();
const MANY = 500;

/** Null when nothing was added. */
function keyOf(t: Track, bpm: number): string | null {
  const added = addedTo(t).filter(isOn);
  return added.length ? digest(JSON.stringify([t.exact!.assetId, bpm, added.map((e) => [e.type, e.params]), t.fxMix])) : null;
}
/** Whether automation moves what was added. ponytail: then it counts as if nothing were left; follow it moment by moment if that is ever heard. */
const isMoved = (t: Track): boolean => addedTo(t).some((e) => isOn(e) && Object.entries(t.automation).some(([key, points]) => (
  points.length && (key.startsWith(lane.effect(e.id, '')) || (key === lane.fxMix && mixesAdded(t)))
)));

/** Until it has been measured, as much as with the settings before, or all of it. */
export function leftOf(t: Track, bpm: number): Left {
  const key = keyOf(t, bpm);
  return key === null ? ALL : isMoved(t) ? [0, 0] : measured.get(key) ?? measured.get(t.id) ?? ALL;
}
export const isMeasured = (t: Track, bpm: number): boolean => {
  const key = keyOf(t, bpm);
  return key === null || measured.has(key);
};

/** Where `seconds` of it are loudest, in frames. */
function loudest({ channels, segments, length, sampleRate }: Clip, seconds: number): number {
  const parts = new Float64Array(Math.ceil(length / sampleRate) + 1);
  for (const s of segments) for (const data of channels) {
    for (let i = 0; i < s.frames; i += 16) parts[Math.floor((s.at + i) / sampleRate)]! += data[s.from + i]! ** 2;
  }
  let best = 0, most = 0;
  parts.forEach((_, i) => {
    const sum = parts.subarray(i, i + seconds).reduce((a, b) => a + b, 0);
    if (sum > most) [best, most] = [i, sum];
  });
  return best * sampleRate;
}

/** Listen to what the added effects of a track make of its render, and remember it for `leftOf`. */
export async function measureLeft(t: Track, bpm: number, render: Clip, deps: Pick<GraphDeps, 'buildChain'>): Promise<void> {
  const key = keyOf(t, bpm);
  if (key === null || measured.has(key)) return;
  let left = leftOf(t, bpm);
  try {
    left = await listenTo(t, bpm, render, deps);
  } catch (error) {
    // Nothing to stop a song for, and trying again wouldn't help.
    console.warn('What added effects leave of a track could not be measured.', error);
  }
  if (measured.size > MANY) measured.clear();
  measured.set(key, left).set(t.id, left);
}

async function listenTo(t: Track, bpm: number, render: Clip, deps: Pick<GraphDeps, 'buildChain'>): Promise<Left> {
  const { sampleRate } = render;
  const from = Math.max(0, loudest(render, LISTEN) - LEAD_IN * sampleRate);
  const frames = (LEAD_IN + LISTEN) * sampleRate;
  const channels = render.channels.map(() => new Float32Array(frames));
  addClip({ channels, from, sampleRate }, render, 0, Infinity, 0);
  const sound = new AudioBuffer({ length: frames, numberOfChannels: channels.length, sampleRate });
  channels.forEach((data, c) => sound.copyToChannel(data, c));

  // A second more, for effects that are late.
  const ctx = new OfflineAudioContext(2, frames + sampleRate, sampleRate);
  await prepareWorklets(ctx);
  const chain: EffectChain = deps.buildChain(ctx, addedTo(t), t.fxMix, { bpm });
  const source = new AudioBufferSourceNode(ctx, { buffer: sound });
  source.connect(new GainNode(ctx, { channelCount: 2, channelCountMode: 'explicit' })).connect(chain.input);
  chain.output.connect(ctx.destination);
  source.start();
  const late = Math.min(sampleRate, Math.round(chain.latency * sampleRate));
  const out = await ctx.startRendering();
  chain.dispose();
  const partOf = (c: 0 | 1) => {
    const [was, now] = [channels[c] ?? channels[0]!, new Float32Array(out.length)];
    out.copyFromChannel(now, c);
    let [both, all] = [0, 0];
    for (let i = LEAD_IN * sampleRate; i < frames; i++) {
      both += was[i]! * now[i + late]!;
      all += was[i]! ** 2;
    }
    const part = all ? both / all : 1;
    return Math.abs(part - 1) < 1e-3 ? 1 : Math.max(-MOST, Math.min(MOST, part));
  };
  return [partOf(0), partOf(1)];
}
