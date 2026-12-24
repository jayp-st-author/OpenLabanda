/** Moving a whole song to another key. Pure: a song in, a new song out. */
import type { Effect, Project, Region, Track } from '../model/types.ts';
import { renderToClips } from '../model/ops.ts';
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

/** Past the limit it comes back by octaves, so it stays in the key. */
function within(v: number, lo: number, hi: number): number {
  while (v > hi) v -= 12;
  while (v < lo) v += 12;
  return v;
}

/** Tuning, harmony and vocoder settings that name a note of the song's key. */
function moveEffect(e: Effect, semitones: number): Effect {
  const keys = effectById(e.type)?.params.filter((d) => d.type === 'choice' && (d.key === 'tonic' || d.key === 'root')) ?? [];
  if (!keys.length) return e;
  return { ...e, params: { ...e.params, ...Object.fromEntries(keys.map((d) => [d.key, String(mod12(Number(e.params[d.key] ?? d.default) + semitones))])) } };
}

const moveRegion = (r: Region, semitones: number): Region => (r.type === 'midi'
  ? { ...r, notes: r.notes.map((n) => ({ ...n, pitch: within(n.pitch + semitones, 0, 127) })) }
  : { ...r, pitchShift: within(r.pitchShift + semitones, -24, 24) });

/** Every note and sound but the drums. What plays the original app's render keeps that sound, as clips that can be shifted. */
export function transposeSong(p: Project, semitones: number, key: string): Project {
  const exact = p.tracks.filter((t) => moves(t) && t.playback === 'exact' && t.exact);
  const from = exact.reduce((x, t) => renderToClips(x, t.id), p);
  return {
    ...from, key,
    buses: from.buses.map((b) => ({ ...b, effects: b.effects.map((e) => moveEffect(e, semitones)) })),
    tracks: from.tracks.map((t, i) => (isDrums(p.tracks[i]!) ? t : {
      ...t,
      regions: t.regions.map((r) => moveRegion(r, semitones)),
      autoPitch: t.autoPitch && { ...t.autoPitch, tonic: mod12(t.autoPitch.tonic + semitones) },
      effects: t.effects.map((e) => moveEffect(e, semitones)),
    })),
  };
}
