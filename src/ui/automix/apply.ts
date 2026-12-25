/**
 * Puts a plan of AutoMix into the song and takes it out again. Its effects are ordinary ones with one setting more,
 * `automix`, which says what the track was like before. Settings that an effect doesn't know are kept wherever a song
 * goes and never reach the sound, so every version of the studio can open the song.
 */
import type { MixedTrack, Plan, Role, Style } from '../../analysis/automix.ts';
import { ROLES, STYLES } from '../../analysis/automix.ts';
import { reuse } from '../../model/store.ts';
import { clamp, editTrack, findTrack, isFrozen, updateTrack } from '../../model/ops.ts';
import type { Effect, Id, ParamValue, Project, Track } from '../../model/types.ts';
import { lane } from '../../model/types.ts';
import { AUTOMIX, toEffect } from '../dock/chain.ts';
import { fromDb, toDb } from '../format.ts';

export interface Chosen { style: Style; amount: number; roles: Readonly<Record<Id, Role>> }
interface Memo {
  style: Style;
  amount: number;
  /** Chosen by hand. */
  role?: Role;
  was: { volume: number; pan: number; points?: number[] };
  /** What AutoMix made of it. `scale` is for the points of a moving fader. */
  set: { volume: number; pan: number; scale?: number };
}

const isMade = (e: Effect): boolean => typeof e.params[AUTOMIX] === 'string';
/** Files come from anywhere, so only what makes sense counts. */
function memoOf(t: Track): Memo | null {
  for (const e of t.effects) {
    if (!isMade(e)) continue;
    try {
      const m = JSON.parse(e.params[AUTOMIX] as string) as Memo;
      const fine = [m.was, m.set].every((x) => x.volume >= 0 && x.volume <= 8 && Math.abs(x.pan) <= 1)
        && (m.set.scale === undefined || (m.set.scale > 0 && Number.isFinite(m.set.scale)))
        && (m.was.points === undefined || (Array.isArray(m.was.points) && m.was.points.every((v) => v >= 0 && v <= 8)))
        && m.style in STYLES && m.amount >= 0 && m.amount <= 1 && (m.role === undefined || m.role in ROLES);
      if (fine) return m;
    } catch { /* Then the next one may know. */ }
  }
  return null;
}

/** The track without AutoMix. A volume or pan that was changed since stays. */
export function withoutMix(t: Track): Track {
  if (!t.effects.some(isMade)) return t;
  const gone = t.effects.filter(isMade).map((e) => lane.effect(e.id, ''));
  const automation = Object.fromEntries(Object.entries(t.automation).filter(([key]) => !gone.some((id) => key.startsWith(id))));
  const out = { ...t, effects: t.effects.filter((e) => !isMade(e)), automation };
  const memo = memoOf(t);
  if (!memo) return out;
  const { was, set } = memo;
  if (t.volume === set.volume) out.volume = was.volume;
  if (t.pan === set.pan) out.pan = was.pan;
  const points = automation[lane.volume];
  if (set.scale && points?.length) {
    const { scale } = set;
    const old = was.points?.length === points.length && points.every((pt, i) => Math.abs(pt.value - was.points![i]! * scale) < 1e-9) ? was.points : null;
    automation[lane.volume] = points.map((pt, i) => ({ ...pt, value: clamp(old ? old[i]! : pt.value / scale, 0, 8) }));
  }
  return out;
}

/** How a song was mixed, as far as it says so itself. */
export function mixOf(p: Project): Chosen | null {
  const memos = p.tracks.flatMap((t) => { const m = memoOf(t); return m ? [{ id: t.id, m }] : []; });
  const first = memos[0]?.m;
  return first ? { style: first.style, amount: first.amount, roles: Object.fromEntries(memos.flatMap(({ id, m }) => (m.role ? [[id, m.role]] : []))) } : null;
}
export const hasMix = (p: Project): boolean => p.tracks.some((t) => t.effects.some(isMade));

/** Replace a track, and leave alone what plays the original app's sound: if it can't take new effects, only their bypassed trace is added. */
function put(p: Project, t: Track, next: Track): Project {
  const now = reuse(t, next);
  if (now === t) return p;
  const edited = editTrack(p, t.id, () => now);
  const switched = t.playback === 'exact' && !isFrozen(t) && findTrack(edited, t.id)!.playback === 'editable';
  return switched ? updateTrack(p, t.id, () => ({ ...now, effects: now.effects.map((e) => (isMade(e) ? { ...e, bypass: true } : e)) })) : edited;
}

/** Whether effects at the end of its chain reach all of its sound and leave its playback as it is. */
export function takesEffects(p: Project, t: Track): boolean {
  if (t.fxMix !== 1 || t.automation[lane.fxMix]?.length) return false;
  if (t.playback === 'editable' || isFrozen(t)) return true;
  const more = editTrack(p, t.id, (x) => ({ ...x, effects: [...x.effects, toEffect({ type: 'cuts-and-bell-eq', params: {} })] }));
  return findTrack(more, t.id)!.playback === 'exact';
}

export const removeMix = (p: Project): Project => p.tracks.reduce((q, t) => put(q, t, withoutMix(t)), p);

/** Beyond a fader that is nearly down there is no way in dB. */
const blend = (from: number, to: number, amount: number): number => fromDb(toDb(Math.max(from, 0.001)) * (1 - amount) + toDb(Math.max(to, 0.001)) * amount);
/** Points of a moving fader that are remembered one by one. More are worked out again when AutoMix is removed. */
const MANY = 2000;

function mixed(t: Track, m: MixedTrack, gain: number, usable: boolean, { style, amount, roles }: Chosen): Track {
  const base = withoutMix(t);
  const points = base.automation[lane.volume];
  const moves = !!points?.length;
  const scale = moves ? blend(gain, m.volume, amount) / gain : undefined;
  const volume = moves ? base.volume : blend(base.volume, m.volume, amount);
  const pan = base.automation[lane.pan]?.length ? base.pan : base.pan + (m.pan - base.pan) * amount;
  const memo: Memo = {
    style, amount, ...(roles[t.id] && { role: roles[t.id] }),
    was: { volume: base.volume, pan: base.pan }, set: { volume, pan, ...(scale && { scale }) },
  };
  // An effect that is already there keeps its place on the screen and in the hands of a controller.
  const old = t.effects.filter(isMade);
  const make = (type: string, params: Record<string, ParamValue>): Effect => {
    const e = toEffect({ type, params, bypass: !usable });
    return { ...e, id: old.find((x) => x.type === type)?.id ?? e.id, params: { ...e.params, [AUTOMIX]: JSON.stringify(memo) } };
  };
  const eq = make('cuts-and-bell-eq', {
    hpfFreq: 10 * (m.lowCut / 10) ** amount, lpfFreq: 22000, peakFreq: m.bell.hz, peakGain: m.bell.db * amount, peakQ: m.bell.q,
  });
  if (moves && points.length <= MANY) eq.params[AUTOMIX] = JSON.stringify({ ...memo, was: { ...memo.was, points: points.map((pt) => pt.value) } });
  const effects = [eq];
  if (usable && m.comp) {
    const { threshold, ratio, attack, release, lift } = m.comp;
    // It gets louder by itself as the threshold goes down; the fader does that here.
    effects.push(make('smooth-compressor', { threshold: -threshold, ratio: 1 + (ratio - 1) * amount, attack, release, makeupGain: lift * amount - 0.3 * threshold }));
  }
  if (usable && m.room) effects.push(make('quick-room', { intensity: m.room * amount }));
  return {
    ...base, volume, pan, effects: [...base.effects, ...effects],
    automation: scale ? { ...base.automation, [lane.volume]: points!.map((pt) => ({ ...pt, value: pt.value * scale })) } : base.automation,
  };
}

/** The song with a plan in place of the one before. `gains` is how loud each track's fader is without AutoMix, on average. */
export function applyMix(p: Project, plan: Plan, gains: ReadonlyMap<Id, number>, chosen: Chosen): Project {
  if (chosen.amount <= 0) return removeMix(p);
  const plans = new Map(plan.tracks.map((m) => [m.id, m]));
  return p.tracks.reduce((q, t) => {
    if (t.muted) return q;
    const m = plans.get(t.id);
    return put(q, t, m ? mixed(t, m, gains.get(t.id)!, takesEffects(q, withoutMix(t)), chosen) : withoutMix(t));
  }, p);
}
