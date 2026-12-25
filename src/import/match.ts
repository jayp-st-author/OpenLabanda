/** Measures how our own sound of an imported track differs from the original app's render of it, for src/engine/match.ts. */
import { fft, twiddles } from '../engine/fft.ts';
import { CENTRES, type Left, MOST, MOST_BAND, Q, typeOf } from '../engine/match.ts';
import { renderProject } from '../engine/offline.ts';
import { pacer } from '../engine/pacer.ts';
import type { AudioSource } from '../engine/regions.ts';
import { restFits } from '../engine/rest.ts';
import { coefficients } from '../engine/soft/nodes.ts';
import { alone, clamp, isOn, regionEnd, renderOf } from '../model/ops.ts';
import type { Project, Track } from '../model/types.ts';

const SIZE = 4096;
const HOP = 2048;
/** Windows whose loudness counts together, about a third of a second: how a note begins and fades differs anyway. */
const BLOCK = 8;
/** Bands to measure in, three for each octave. */
const FINE = Array.from({ length: 28 }, (_, i) => 31.5 * 2 ** (i / 3));
/** dB under the loudest band at which one no longer matters. */
const DEPTH = 50;
/** Pulls bands that nothing is known of towards 0 dB. */
const PULL = 0.02;

/** b0, b1, b2, a1, a2 */
const formula = new Float64Array(5);
/** What a band does at a frequency, in dB. */
function response(band: number, gain: number, hz: number, sampleRate: number): number {
  coefficients(formula, typeOf(band), (2 * CENTRES[band]!) / sampleRate, Q, gain);
  const w = (2 * Math.PI * hz) / sampleRate;
  const power = (x: number, y: number, z: number) => (x + y * Math.cos(w) + z * Math.cos(2 * w)) ** 2 + (y * Math.sin(w) + z * Math.sin(2 * w)) ** 2;
  return 10 * Math.log10(power(formula[0]!, formula[1]!, formula[2]!) / power(1, formula[3]!, formula[4]!));
}

/** Rows for the windows that lie side by side, which is every other one, for `leftBetween`. */
const rowsFor = (sound: AudioBuffer) => new Float32Array(Math.ceil(sound.length / SIZE) * FINE.length);
/** How loud each fine band is in every block of BLOCK windows: rows of FINE.length powers. `single` gets the same for single windows; see `rowsFor`. */
export async function listen(sound: AudioBuffer, signal?: AbortSignal, single?: Float32Array): Promise<Float32Array> {
  const { sampleRate } = sound;
  const rest = pacer();
  const { cos, sin } = twiddles(SIZE);
  const [re, im] = [new Float64Array(SIZE), new Float64Array(SIZE)];
  const shape = re.map((_, i) => Math.sin((Math.PI * i) / SIZE) ** 2);
  const out = new Float32Array(Math.ceil(sound.length / HOP / BLOCK) * FINE.length);
  const band = Array.from({ length: SIZE / 2 }, (_, k) => Math.round(3 * Math.log2((k * sampleRate) / SIZE / FINE[0]!)));
  const [left, right] = [sound.getChannelData(0), sound.getChannelData(sound.numberOfChannels - 1)];
  // Asking for the length each time also keeps the sound itself in memory until the end.
  for (let n = 0; n * HOP < sound.length; n++) {
    if (n % 64 === 0) {
      await rest();
      signal?.throwIfAborted();
    }
    const at = n * HOP;
    for (let i = 0; i < SIZE; i++) {
      re[i] = (left[at + i] ?? 0) * shape[i]!;
      im[i] = (right[at + i] ?? 0) * shape[i]!;
    }
    fft(re, im, cos, sin);
    for (let k = 1; k < SIZE / 2; k++) {
      const b = band[k]!;
      if (b < 0 || b >= FINE.length) continue;
      const power = re[k]! ** 2 + im[k]! ** 2 + re[SIZE - k]! ** 2 + im[SIZE - k]! ** 2;
      out[Math.floor(n / BLOCK) * FINE.length + b]! += power;
      if (single && n % 2 === 0) single[(n / 2) * FINE.length + b]! += power;
    }
  }
  return out;
}

interface Moment { value: number; weight: number }
/** How many dB `theirs` is louder, and how much that matters: nothing below DEPTH, or where only one of the two plays. */
const moment = (ours: number, theirs: number, loudest: number): Moment => {
  if (Math.min(ours, theirs) <= loudest * 1e-6) return { value: 0, weight: 0 };
  return { value: 10 * Math.log10(theirs / ours), weight: Math.max(0, 1 + (10 * Math.log10(theirs / loudest)) / DEPTH) };
};
/** The middle one, so that notes which ring on in only one of the two don't count for more than others. */
function middle(moments: Moment[]): Moment {
  const weight = moments.reduce((sum, m) => sum + m.weight, 0);
  let left = weight / 2;
  const value = moments.sort((a, b) => a.value - b.value).find((m) => (left -= m.weight) <= 0)?.value ?? 0;
  return { value: weight ? value : 0, weight };
}

/** The gains that bring `ours` closest to `theirs`, both as `listen` heard them. None when there is nothing to go by. */
export function gainsBetween(ours: Float32Array, theirs: Float32Array, sampleRate: number): number[] {
  const loudest = ours.reduce((most, v, i) => Math.max(most, v, theirs[i]!), 0);
  const target = FINE.map((_, b) => {
    const moments: Moment[] = [];
    for (let i = b; i < ours.length; i += FINE.length) moments.push(moment(ours[i]!, theirs[i]!, loudest));
    return middle(moments);
  });
  const most = Math.max(...target.map((t) => t.weight));
  if (!most) return [];
  const weight = target.map((t) => t.weight / most);

  const gains = new Array<number>(1 + CENTRES.length).fill(0);
  // What a band does isn't quite proportional to its gain, so go there in a few steps.
  for (let round = 0; round < 6; round++) {
    const slope = FINE.map((hz) => gains.map((g, i) => (i ? (response(i - 1, g + 0.5, hz, sampleRate) - response(i - 1, g - 0.5, hz, sampleRate)) : 1)));
    const left = FINE.map((hz, f) => target[f]!.value - gains.reduce((sum, g, i) => sum + (i ? response(i - 1, g, hz, sampleRate) : g), 0));
    const a = gains.map((g, i) => [
      ...gains.map((_, j) => FINE.reduce((sum, _hz, f) => sum + weight[f]! * slope[f]![i]! * slope[f]![j]!, i === j && i ? PULL : 0)),
      FINE.reduce((sum, _hz, f) => sum + weight[f]! * slope[f]![i]! * left[f]!, i ? -PULL * g : 0),
    ]);
    solve(a).forEach((step, i) => { gains[i] = clamp(gains[i]! + step, i ? -MOST_BAND : -MOST, i ? MOST_BAND : MOST); });
  }

  // Two sounds can be too different for that. So take only as much of it as brings them closer, each time as loud as theirs.
  const tries = [0, 0.5, 1].map((share) => {
    const some = gains.map((g, i) => (i ? g * share : 0));
    const { level, apart } = compare(ours, theirs, FINE.map((hz) => 10 ** (some.reduce((sum, g, i) => sum + (i ? response(i - 1, g, hz, sampleRate) : 0), 0) / 10)));
    return { apart, gains: [clamp(level, -MOST, MOST), ...some.slice(1)] };
  });
  return tries.reduce((a, b) => (b.apart < a.apart ? b : a)).gains.map((g) => Math.round(g * 100) / 100 || 0);
}

/** How much of a fine band the ear hears, as in the loudness meters of radio stations: less and less towards 30 Hz. */
const HEARD = FINE.map((hz) => (1 + (38 / hz) ** 2) ** -2);
/** How many dB `theirs` is louder than `ours` with its bands made louder by `power`, and how far apart they are then, moment by moment and band by band. */
function compare(ours: Float32Array, theirs: Float32Array, power: number[]): { level: number; apart: number } {
  const total = (row: Float32Array, by: number[]) => row.reduce((sum, v, b) => sum + v * by[b]!, 0);
  const louder = power.map((v, b) => v * HEARD[b]!);
  const rows = Array.from({ length: ours.length / FINE.length }, (_, i) => [ours, theirs].map((x) => x.subarray(i * FINE.length, (i + 1) * FINE.length)) as [Float32Array, Float32Array]);
  const totals = rows.map(([a, b]) => [total(a, louder), total(b, HEARD)] as const);
  const loudest = totals.reduce((most, [a, b]) => Math.max(most, a, b), 0);
  const moments = totals.map(([a, b]) => moment(a, b, loudest));
  const level = middle(moments.slice()).value;
  const mean = (all: Moment[]) => all.reduce((sum, m) => sum + Math.abs(m.value - level) * m.weight, 0) / all.reduce((sum, m) => sum + m.weight, 1e-9);
  const bands = rows.flatMap(([a, b], i) => Array.from(a, (v, f) => {
    const m = moment(v * power[f]!, b[f]!, Math.max(...totals[i]!));
    return { ...m, weight: m.weight * moments[i]!.weight };
  }));
  return { level, apart: mean(moments) + mean(bands) };
}

/** Most dB that one moment or band counts for, or a single silent one would decide everything. */
const WORST = 30;
/** How far below its loudest moment, as power, the original sound still counts as audible: 40 dB. */
const AUDIBLE = 1e-4;
/** dB under the loudest band of a moment at which one no longer matters. */
const BELOW = 40;
/**
 * How far `ours` stays from `theirs` on average once it has gone through `gains`, both as `listen` put them into `single`.
 * Null when theirs is silent. The developers' table of all tracks counts the same way, so its numbers mean the same.
 */
export function leftBetween(ours: Float32Array, theirs: Float32Array, gains: readonly number[], sampleRate: number): Left | null {
  const size = FINE.length;
  const by = FINE.map((hz) => 10 ** (gains.reduce((sum, g, i) => sum + (i ? response(i - 1, g, hz, sampleRate) : g), 0) / 10));
  const apart = (a: number, b: number) => Math.min(WORST, Math.abs(10 * Math.log10((a + 1e-12) / (b + 1e-12))));
  const totals = Array.from({ length: theirs.length / size }, (_, i) => theirs.subarray(i * size, (i + 1) * size).reduce((sum, v) => sum + v, 0));
  const loudest = totals.reduce((a, b) => Math.max(a, b), 0);
  if (!loudest) return null;
  let moments = 0, loud = 0, weights = 0, tone = 0;
  totals.forEach((total, i) => {
    if (total < loudest * AUDIBLE) return;
    const row = theirs.subarray(i * size, (i + 1) * size);
    const top = Math.max(...row);
    let mine = 0;
    row.forEach((v, b) => {
      const own = (ours[i * size + b] ?? 0) * by[b]!;
      const weight = Math.max(0, 1 + (10 * Math.log10(v / top + 1e-12)) / BELOW);
      mine += own;
      weights += weight;
      tone += weight * apart(own, v);
    });
    moments++;
    loud += apart(mine, total);
  });
  const round = (v: number) => Math.round(v * 100) / 100;
  return { loud: round(loud / moments), tone: round(tone / weights) };
}

/** Seconds of a song that are listened to. A render of them takes 85 MB. */
const LISTEN = 240;
/** Files can't hold anything above full scale, so tracks that are louder have their peaks cut off there. */
function isCut(render: AudioBuffer): boolean {
  let top = 0;
  for (const v of render.getChannelData(0)) if (Math.abs(v) > 0.98) top++;
  return top > render.length / 100;
}

/**
 * What makes our own sound of a track as it was imported come closest to the original app's render of it.
 * In the original app's mix a track isn't cut off, so if its render is, the track's part of the rest of `p` counts too.
 * Also what is left of the difference after that, from the same two sounds.
 */
export async function matchTrack(p: Project, t: Track, sounds: AudioSource, signal?: AbortSignal): Promise<{ gains: number[]; left: Left | null }> {
  const end = Math.min(LISTEN, Math.max(...t.regions.filter((r) => !r.muted).map(regionEnd)) + 1);
  const mixed = restFits(p) && !t.muted && isCut(sounds.get(renderOf(t)!)!);
  const hear = async (x: Track, exactMix: Project['exactMix']) => {
    const sound = await renderProject(mixed ? { ...p, tracks: [x], exactMix } : alone(p, x), sounds, { start: 0, end, tail: 0, signal });
    const single = rowsFor(sound);
    return { blocks: await listen(sound, signal, single), single };
  };
  const ours = await hear({ ...t, playback: 'editable', exact: null }, null);
  const theirs = await hear({ ...t, playback: 'exact' }, mixed ? { ...p.exactMix!, signature: '' } : null);
  // Without effects, a recording plays without the equaliser; see `matchOf`.
  const gains = t.kind !== 'audio' || t.effects.some(isOn) ? gainsBetween(ours.blocks, theirs.blocks, 44100) : [];
  return { gains, left: leftBetween(ours.single, theirs.single, gains, 44100) };
}

/** Solve equations given as rows with their right side at the end. */
function solve(rows: number[][]): number[] {
  const n = rows.length;
  for (let i = 0; i < n; i++) {
    for (let r = 0; r < n; r++) {
      if (r === i) continue;
      const f = rows[r]![i]! / rows[i]![i]!;
      for (let c = i; c <= n; c++) rows[r]![c]! -= f * rows[i]![c]!;
    }
  }
  return rows.map((row, i) => row[n]! / row[i]!);
}
