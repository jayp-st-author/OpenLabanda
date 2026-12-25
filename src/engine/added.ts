/**
 * How much of the original app's render is left behind effects that were added to it, or changed since.
 *
 * What the finished mix has besides our mixer's (rest.ts) belongs to the tracks as they were, and is measured behind
 * mastering, where such an effect can't reach it any more. Most of it is the same sound as the track, a little louder
 * or softer. So it has to become louder and softer with the part of that sound that the effect lets through: all of it
 * for a reverb on top, half of it for one that halves the volume, nothing for one that plays something else.
 */
import type { Project, Track } from '../model/types.ts';
import { lane } from '../model/types.ts';
import { addedTo, digest, isGuided, isOn, mixesAdded, playsClips } from '../model/ops.ts';
import { stillOf } from './kept.ts';
import type { Clip } from './regions.ts';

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

const isChanged = (t: Track): boolean => isGuided(t) || playsClips(t);
/** Null when nothing was added or changed. */
function keyOf(t: Track, bpm: number): string | null {
  const changed = isChanged(t);
  const effects = (changed ? t.effects : addedTo(t)).filter(isOn);
  if (!changed && !effects.length) return null;
  const lanes = changed ? Object.entries(t.automation).filter(([key, points]) => points.length && key.startsWith('fx')) : [];
  return digest(JSON.stringify([t.exact!.assetId, bpm, effects.map((e) => [e.type, e.params]), t.fxMix, ...lanes]));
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

/** The second of the song at which `seconds` of what a track plays of its render are loudest. */
function loudest(t: Track, { channels, values, segments, length, sampleRate }: Clip, seconds: number): number {
  const parts = new Float64Array(Math.ceil(length / sampleRate) + 1);
  for (const s of segments) for (const data of channels) {
    for (let i = 0; i < s.frames; i += 16) parts[Math.floor((s.at + i) / sampleRate)]! += (values ? values[data[s.from + i]! + 32768]! : data[s.from + i]!) ** 2;
  }
  let best = 0, most = 0;
  for (const { from, to, shift } of stillOf(t)) {
    if (shift === null) continue;
    for (let i = Math.max(0, Math.round(from - shift)); i < Math.min(parts.length, to - shift); i++) {
      const sum = parts.subarray(i, Math.min(i + seconds, Math.max(i + 1, to - shift))).reduce((a, b) => a + b, 0);
      if (sum > most) [best, most] = [i + shift, sum];
    }
  }
  return Math.max(0, best);
}

/** What of its render a track plays by itself between two seconds of the song, and what comes out of it before its fader. */
export type Hear = (p: Project, t: Track, from: number, to: number) => Promise<Record<'was' | 'now', readonly Float32Array[]>>;

/** Listen to what the changed and the added effects of a track make of its render, and remember it for `leftOf`. */
export async function measureLeft(p: Project, t: Track, render: Clip, hear: Hear): Promise<void> {
  const key = keyOf(t, p.bpm);
  if (key === null || measured.has(key)) return;
  let left = leftOf(t, p.bpm);
  try {
    left = await listenTo(p, t, render, hear);
  } catch (error) {
    // Nothing to stop a song for, and trying again wouldn't help.
    console.warn('What effects leave of a track could not be measured.', error);
  }
  if (measured.size > MANY) measured.clear();
  measured.set(key, left).set(t.id, left);
}

async function listenTo(p: Project, t: Track, render: Clip, hear: Hear): Promise<Left> {
  // Added effects only need the render.
  const track = isChanged(t) ? t : { ...t, regions: [], exact: { ...t.exact!, made: undefined } };
  const from = Math.max(0, loudest(track, render, LISTEN) - LEAD_IN);
  const { was, now } = await hear(p, track, from, from + LEAD_IN + LISTEN);
  const partOf = (c: 0 | 1) => {
    const [x, y] = [was[c] ?? was[0]!, now[c]!];
    let [both, all] = [0, 0];
    for (let i = LEAD_IN * render.sampleRate; i < x.length; i++) {
      both += x[i]! * y[i]!;
      all += x[i]! ** 2;
    }
    const part = all ? both / all : 1;
    return Math.abs(part - 1) < 1e-3 ? 1 : Math.max(-MOST, Math.min(MOST, part));
  };
  return [partOf(0), partOf(1)];
}
