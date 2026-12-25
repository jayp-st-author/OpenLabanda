/** Moving a whole song to another key. Pure: a song in, a new song out. */
import type { Effect, Project, Region, Track } from '../model/types.ts';
import { renderToClips, thaw, thawed } from '../model/ops.ts';
import { isPieced } from '../engine/kept.ts';
import { effectById } from '../effects/registry.ts';
import { instrumentById } from '../instruments/registry.ts';
import { parseKey } from './dock/music.ts';

const mod12 = (n: number): number => ((n % 12) + 12) % 12;

/** Drum kits and sampler pads: another note there is another drum, not the same one higher. */
export function isDrums(t: Track): boolean {
  if (t.kind === 'drums') return true;
  if (t.kind === 'audio' || !t.instrument) return false;
  const { id, params } = t.instrument;
  return id === 'sampler' ? params.mode !== 'keys' : !!instrumentById(id)?.pads;
}
/** Only the original app's render of the whole track, and nothing of ours. */
const isExact = (t: Track): boolean => t.playback === 'exact' && !!t.exact && !isPieced(t);
const moves = (t: Track): boolean => !isDrums(t) && (t.regions.length > 0 || t.playback === 'exact');

/**
 * Semitones up from one key to another, 1 to 11, or null when there is nothing to transpose: the key was unknown,
 * only major and minor changed places, or no clip would move.
 */
export function semitonesUp(p: Project, to: string | null): number | null {
  const [a, b] = [parseKey(p.key), parseKey(to)];
  if (!a || !b || a.scale !== b.scale || a.tonic === b.tonic || !p.tracks.some(moves)) return null;
  return mod12(b.tonic - a.tonic);
}

/** Null when that is past the end of the range. Rounded far below what can be heard, so that up and down again is where it was. */
function moved(v: number, by: number, lo: number, hi: number): number | null {
  const to = Math.round((v + by) * 1e9) / 1e9;
  return to < lo || to > hi ? null : to;
}
const movedNote = (pitch: number, by: number) => moved(pitch, by, 0, 127);
const movedClip = (pitchShift: number, by: number) => moved(pitchShift, by, -24, 24);

/** How many notes and audio clips can't go that far. They stay where they are. */
export function leftOut(p: Project, semitones: number): { notes: number; clips: number } {
  // What plays the original app's render becomes clips that weren't shifted before.
  const regions = p.tracks.map(thawed).filter((t) => moves(t) && !isExact(t)).flatMap((t) => t.regions);
  return {
    notes: regions.reduce((n, r) => n + (r.type === 'midi' ? r.notes.filter((x) => movedNote(x.pitch, semitones) === null).length : 0), 0),
    clips: regions.filter((r) => r.type === 'audio' && movedClip(r.pitchShift, semitones) === null).length,
  };
}

/** Tuning, harmony and vocoder settings that name a note of the song's key. */
function moveEffect(e: Effect, semitones: number): Effect {
  const keys = effectById(e.type)?.params.filter((d) => d.type === 'choice' && (d.key === 'tonic' || d.key === 'root')) ?? [];
  if (!keys.length) return e;
  return { ...e, params: { ...e.params, ...Object.fromEntries(keys.map((d) => [d.key, String(mod12(Number(e.params[d.key] ?? d.default) + semitones))])) } };
}

const moveRegion = (r: Region, semitones: number): Region => (r.type === 'midi'
  ? { ...r, notes: r.notes.map((n) => ({ ...n, pitch: movedNote(n.pitch, semitones) ?? n.pitch })) }
  : { ...r, pitchShift: movedClip(r.pitchShift, semitones) ?? r.pitchShift });

const moveTuning = <T extends { tonic: number }>(a: T, semitones: number): T => ({ ...a, tonic: mod12(a.tonic + semitones) });

/**
 * Every note and sound but the drums. What plays the original app's render keeps that sound, as clips that can be
 * shifted, unless its clips have been edited: then the clips are shifted.
 */
export function transposeSong(p: Project, semitones: number, key: string): Project {
  p = thaw(p, (t) => !isDrums(t));
  const exact = p.tracks.filter((t) => moves(t) && isExact(t));
  const from = exact.reduce((x, t) => renderToClips(x, t.id), p);
  return {
    ...from, key,
    buses: from.buses.map((b) => ({ ...b, effects: b.effects.map((e) => moveEffect(e, semitones)) })),
    tracks: from.tracks.map((t, i) => (isDrums(p.tracks[i]!) ? t : {
      ...t,
      playback: 'editable',
      regions: t.regions.map((r) => moveRegion(r, semitones)),
      autoPitch: t.autoPitch && {
        ...moveTuning(t.autoPitch, semitones), ...(t.autoPitch.before && { before: moveTuning(t.autoPitch.before, semitones) }),
      },
      effects: t.effects.map((e) => moveEffect(e, semitones)),
    })),
  };
}
