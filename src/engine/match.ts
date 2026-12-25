/**
 * Brings our own sound of an imported track to the loudness and tone of the original app's render of it.
 *
 * Our instruments are other instruments, and our effects other effects. What stays the same all through a track is
 * how much louder or duller ours come out. That is measured once, by comparing both versions of the track as it was
 * imported (src/import/match.ts). An equaliser after the effects then makes up for it wherever our own sound plays.
 */
import type { Id, Track } from '../model/types.ts';
import { isGuided, isOn, renderOf } from '../model/ops.ts';

/** Centres of the equaliser's bands in Hz, an octave apart. The outer two are shelves. */
export const CENTRES = [50, 100, 200, 400, 800, 1600, 3200, 6400, 12800];
export const Q = 1.2;
/** Most dB for all of the sound, and for one band. */
export const MOST = 24;
export const MOST_BAND = 12;
export const typeOf = (band: number): BiquadFilterType => (band === 0 ? 'lowshelf' : band === CENTRES.length - 1 ? 'highshelf' : 'peaking');

export interface Match {
  /** The instrument it is for, or null on audio tracks. */
  instrument: string | null;
  /** In dB, for the whole sound and then for each band. Empty when there was nothing to compare. */
  gains: number[];
}
/**
 * What is known so far, by render. It follows from the song, so it isn't part of it: everyone who opens a song
 * measures it for themselves. Renders in workers are given it.
 */
export const matches = new Map<Id, Match>();

/** The gains for a track, or null when none are known or they don't fit. */
export function matchOf(t: Track): readonly number[] | null {
  const match = matches.get(renderOf(t) ?? '');
  if (!match?.gains.length) return null;
  // Instruments differ far more than effects do, so for them it holds until another one is chosen.
  if (t.kind !== 'audio') return match.instrument === t.instrument?.id ? match.gains : null;
  const fx = t.exact!.fx ?? [], on = t.effects.filter(isOn);
  // Clips cut out of the render itself have none of its effects.
  return match.instrument === null && fx.length && (isGuided(t) || fx.every((id, i) => on[i]?.id === id)) ? match.gains : null;
}

export interface MatchNode { input: AudioNode; output: AudioNode; dispose(): void }
export function createMatch(ctx: BaseAudioContext, gains: readonly number[]): MatchNode {
  const level = new GainNode(ctx, { gain: 10 ** (gains[0]! / 20) });
  const bands = CENTRES.flatMap((frequency, i) => {
    const gain = gains[i + 1] ?? 0;
    return Math.abs(gain) < 0.1 ? [] : [new BiquadFilterNode(ctx, { type: typeOf(i), frequency, Q, gain })];
  });
  const output = bands.reduce<AudioNode>((from, to) => from.connect(to), level);
  return { input: level, output, dispose() { for (const node of [level, ...bands]) node.disconnect(); } };
}
