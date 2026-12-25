/** Starting chains for common jobs, made for this app from its own effects. */
import type { Effect, ParamValue } from '../../model/types.ts';
import { type Chain, type ChainItem, toEffect } from './chain.ts';

export const PRESET_GROUPS = ['Vocals', 'Guitar', 'Bass', 'Drums', 'Keys', 'Mix', 'Creative'] as const;
export type PresetGroup = (typeof PRESET_GROUPS)[number];
export interface Preset extends Chain { name: string; group: PresetGroup }

const fx = (type: string, params: Record<string, ParamValue> = {}): ChainItem => ({ type, params });
const make = (group: PresetGroup) => (name: string, ...effects: ChainItem[]): Preset => ({ name, group, effects, fxMix: 1 });

/** The 8-point EQ by its active points: [point, type, Hz, dB, focus]. */
function curve(...points: [point: number, type: string, freq: number, gain?: number, focus?: number][]): ChainItem {
  return fx('parametric-eq', Object.fromEntries(points.flatMap(([i, type, freq, gain = 0, focus = 1]) => [
    [`filter${i}Active`, true], [`filter${i}Type`, type], [`filter${i}Freq`, freq], [`filter${i}Gain`, gain], [`filter${i}Bandwidth`, focus],
  ])));
}
const comp = (threshold: number, ratio: number, attack: number, release: number, makeupGain = 1): ChainItem => (
  fx('compressor', { threshold, ratio, attack, release, makeupGain })
);
const beatEcho = (note: string, feedback: number, mix: number, cutoff = 4000): ChainItem => (
  fx('echo', { delayUnitSelection: 'syncDelay', syncDelay: note, feedback, cutoff, dryWetMix: mix })
);

const vocals = make('Vocals');
const guitar = make('Guitar');
const bass = make('Bass');
const drums = make('Drums');
const keys = make('Keys');
const mix = make('Mix');
const creative = make('Creative');

/** What a new guitar or bass track plays through. */
export const guitarRig: Chain = { fxMix: 1, effects: [fx('amp-head', { staticModel: 'crunch', drive: 4, volume: 5 }), fx('miked-cabinet')] };
export const bassRig: Chain = { fxMix: 1, effects: [fx('amp-head', { staticModel: 'crunch', drive: 2.5, bass: 6, treble: 4, volume: 7 }), fx('cabinet', { irType: '8x10Ampeg' })] };

export const presets: Preset[] = [
  vocals('Pop Lead', curve([0, 'highpass', 90], [2, 'peaking', 280, -3], [5, 'peaking', 3800, 2.5], [6, 'highshelf', 9000, 2]),
    comp(-22, 3.5, 0.005, 0.12), fx('de-esser', { frequency: 5500, threshold: -14 }), fx('vocal-reverb', { dryWetMix: 0.12, size: 2.5 })),
  vocals('Natural Voice', curve([0, 'highpass', 80], [2, 'peaking', 350, -2], [6, 'highshelf', 10000, 1.5]),
    fx('leveler', { threshold: 5, makeupGain: 4 }), fx('de-esser', { frequency: 6000, threshold: -13 })),
  vocals('Rap Lead', curve([0, 'highpass', 100], [2, 'peaking', 300, -4], [4, 'peaking', 1800, 2], [5, 'peaking', 4500, 3]),
    fx('peak-compressor', { gain: 6, makeup: 2.5, attack: 5, release: 6 }), fx('de-esser', { threshold: -14 }), fx('quick-room', { intensity: 10 })),
  vocals('Big Hall', curve([0, 'highpass', 90], [6, 'highshelf', 8000, 2]), fx('leveler', { threshold: 6, makeupGain: 3.5 }),
    fx('vocal-reverb', { dryWetMix: 0.3, size: 7, duckingActive: true, duckingAmount: 6 })),
  vocals('Slapback', curve([0, 'highpass', 110], [5, 'peaking', 3000, 2]), comp(-20, 3, 0.01, 0.15, 0.6),
    fx('echo', { delayUnitSelection: 'delayTime', delayTime: 0.11, feedback: 0.08, cutoff: 3500, dryWetMix: 0.25 })),
  vocals('Airy Backing', curve([0, 'highpass', 180], [2, 'peaking', 400, -3], [6, 'highshelf', 7000, 3]), comp(-26, 4, 0.003, 0.1, 0.6),
    fx('vocal-doubler', { depth: 0.6, spread: 1 }), fx('vocal-reverb', { dryWetMix: 0.25, size: 5 })),
  vocals('Telephone', curve([0, 'highpass', 450], [3, 'peaking', 1400, 6], [7, 'lowpass', 3200]), fx('overdrive', { amount: 3, tone: 4000, outputGain: 3.5 })),
  vocals('Warm Podcast', curve([0, 'highpass', 75], [1, 'peaking', 130, 2], [2, 'peaking', 350, -3], [5, 'peaking', 4000, 2]),
    fx('gate', { threshold: -50, release: 0.3 }), comp(-24, 4, 0.004, 0.12, 0.78), fx('de-esser', { threshold: -13 })),
  vocals('Robot Voice', fx('vocoder', { chord: 'minor', pulse: 0.35, saw: 0.7, bands: 30, release: 40, sibilance: 0.6 }),
    curve([0, 'highpass', 90], [5, 'peaking', 2400, 3]), beatEcho('eighthNote', 0.22, 0.1), fx('gain', { gain: 4.5 })),
  vocals('Chamber Choir', fx('vocal-harmonizer', { level1: 0.38, pan1: -0.65, level2: 0.32, pan2: 0.65,
    level3: 0.24, spread3: 0.65, level4: 0.2, spread4: 0.85 }), fx('studio-reverb', { size: 2.6, mix: 2.5, color: 6 })),
  vocals('Lo-Fi Memo', curve([0, 'highpass', 190], [4, 'peaking', 950, 3], [7, 'lowpass', 3800]),
    fx('lo-fi', { bitDepth: 9, downsample: 5, dryWetMix: 0.75 }), fx('quick-room', { intensity: 14 })),
  vocals('Hard Tune', fx('vocal-tune', { scale: 'major', strength: 1 }), fx('de-esser', { threshold: -12 }),
    beatEcho('sixteenthNote', 0.18, 0.12), fx('gain', { gain: 1.5 })),
  vocals('Voice Clean-Up', fx('noise-removal', { amount: 15 }), fx('de-esser', { frequency: 6200, threshold: -15 }),
    curve([0, 'highpass', 75], [2, 'peaking', 320, -1.5], [5, 'peaking', 3200, 1.5]), fx('gain', { gain: 2 })),
  vocals('Dub Throws', curve([0, 'highpass', 120]), comp(-22, 3, 0.006, 0.15, 0.8), beatEcho('quarterNoteDotted', 0.5, 0.3, 2200),
    fx('vocal-reverb', { dryWetMix: 0.15, size: 4 })),

  guitar('Clean Shimmer', fx('ensemble-chorus', { speed: 0.6, depth: 4, wet: 4 }), fx('guitar-amp', { drive: 2, treble: 6, irType: 'twinCab' }),
    fx('studio-reverb', { mix: 3, size: 4 })),
  guitar('Edge of Breakup', fx('blues-drive', { drive: 3, mid: 5, level: 6 }), fx('guitar-amp', { drive: 4, bass: 4, mid: 6 }), fx('spring-reverb', { intensity: 20 })),
  guitar('Rock Rhythm', fx('warm-overdrive', { drive: 3, mid: 6, level: 7 }), fx('amp-head', { drive: 5, mid: 6, volume: 5, staticModel: 'crunch' }),
    fx('miked-cabinet')),
  guitar('Heavy Wall', fx('gate', { threshold: -48, release: 0.08 }), fx('warm-overdrive', { drive: 1, level: 8, mode: 'hard' }),
    fx('amp-head', { drive: 7, bass: 6, mid: 4, treble: 6 }), fx('miked-cabinet', { cabModel: '4x12MesaBoogie' })),
  guitar('Singing Lead', fx('sustainer', { sustain: 15 }), fx('sustain-fuzz', { drive: 4, mid: 7, level: 4 }), fx('guitar-amp', { drive: 4, mid: 7 }),
    beatEcho('eighthNoteDotted', 0.3, 0.2)),
  guitar('Surf', fx('guitar-amp', { drive: 2, treble: 7, presence: 6, irType: 'twinCab' }), fx('tremolo', { rate: 6, depth: 0.4 }), fx('spring-reverb', { intensity: 55, mode: 'long' })),
  guitar('Funk Quack', fx('auto-wah', { filter: 30, sensitivity: 50, release: 20 }), comp(-24, 5, 0.008, 0.1), fx('guitar-amp', { drive: 2, bass: 4 })),
  guitar('Acoustic Polish', curve([0, 'highpass', 85], [2, 'peaking', 220, -3], [5, 'peaking', 5000, 2], [6, 'highshelf', 11000, 2]), comp(-20, 2.5, 0.015, 0.2),
    fx('quick-room', { intensity: 18 })),

  bass('Steady Low End', fx('leveler', { threshold: 18, makeupGain: 2 }), curve([0, 'highpass', 32], [1, 'peaking', 80, 2], [2, 'peaking', 250, -3])),
  bass('Finger Funk', comp(-22, 5, 0.012, 0.1), curve([1, 'peaking', 90, 2], [3, 'peaking', 700, 3], [5, 'peaking', 2500, 2])),
  bass('Dirty Bass', fx('octaver', { dry: 1, oct1: 0.2 }), fx('gritty-distortion', { drive: 3, level: 4 }), fx('cabinet', { irType: '8x10Ampeg' }), comp(-20, 4, 0.005, 0.1)),
  bass('Pumping Sub', curve([7, 'lowpass', 1200]), fx('overdrive', { amount: 1.5, outputGain: 7 }), fx('pump', { amount: 0.6, period: 'quarterNote' })),
  bass('Phone Speaker Friendly', fx('exciter', { tune: 700, harmonics: 60, mix: -8 }), comp(-20, 4, 0.008, 0.12)),

  drums('Tight Kit', fx('transient-shaper', { transientGain: 4, sustainGain: -3 }), comp(-18, 3, 0.02, 0.1), curve([2, 'peaking', 350, -3], [6, 'highshelf', 8000, 2])),
  drums('Smashed Room', fx('place-reverb', { irType: 'drumBooth2', dryWetMix: 0.35 }), fx('peak-compressor', { gain: 20, makeup: -9, attack: 6, release: 7, ratio: '12' })),
  drums('Lo-Fi Break', fx('lo-fi', { bitDepth: 11, downsample: 3 }), fx('tape', { drive: 4, wow: 40 }), curve([0, 'highpass', 50], [7, 'lowpass', 9000])),
  drums('Punchy Beat', fx('transient-shaper', { transientGain: 6 }), curve([1, 'peaking', 60, 3], [2, 'peaking', 300, -4], [5, 'peaking', 5000, 2]),
    fx('clean-limiter', { input: 3, threshold: -1, attack: 'fast' })),
  drums('Warehouse', fx('overdrive', { amount: 4, tone: 9000, outputGain: -0.5 }), fx('hybrid-reverb', { irType: 'chamberShort', roomSize: 2.5, dryWetMix: 0.2 }), comp(-24, 6, 0.01, 0.08)),
  drums('Brushed and Soft', curve([0, 'highpass', 40], [6, 'highshelf', 7000, -2]), fx('smooth-compressor', { threshold: -6 }), fx('quick-room', { intensity: 25 })),

  keys('Grand Hall', curve([0, 'highpass', 45], [2, 'peaking', 300, -2]), fx('hybrid-reverb', { roomSize: 3.5, dryWetMix: 0.25 })),
  keys('Late Night Electric', fx('tremolo', { rate: 4.2, depth: 0.35, spread: 180 }), fx('overdrive', { amount: 1.5, tone: 6000, outputGain: 7.5 }), fx('spring-reverb', { intensity: 15 })),
  keys('Swirling Organ', fx('overdrive', { amount: 3, tone: 5000, outputGain: 4.5 }), fx('vibrato', { amount: 20, speed: 6.2 }), fx('auto-pan', { rateHz: 6.2, spread: 0.4 })),
  keys('Dreamy Pad', fx('spatial-chorus', { preset: '03' }), fx('studio-reverb', { mix: 4.5, size: 8, color: 4 })),
  keys('Bouncing Pluck', fx('ping-pong-delay', { delayTimeBeats: 'eighthNoteDotted', feedback: 0.4, dryWetMix: 0.3 }), fx('stereo-widener', { upperIntensity: 0.6 })),
  keys('Dusty Piano', fx('tape', { drive: 3, wow: 60 }), curve([0, 'highpass', 120], [7, 'lowpass', 6500]), fx('quick-room', { intensity: 20 })),

  mix('Gentle Glue', comp(-14, 2, 0.03, 0.2), curve([0, 'highpass', 25], [6, 'highshelf', 11000, 1])),
  mix('Clear and Open', curve([0, 'highpass', 28], [2, 'peaking', 280, -1.5, 0.7], [6, 'highshelf', 10000, 2]), fx('stereo-widener', { lowerIntensity: 0, upperIntensity: 0.4 })),
  mix('Tape Finish', fx('tape', { drive: 2, wow: 5, speed: 30 }), comp(-16, 2, 0.03, 0.25), fx('clean-limiter', { input: 2, threshold: -1 })),
  mix('Loud and Ready', fx('multiband-compressor', { band0_threshold: -22, band3_threshold: -26 }), fx('loudness-limiter', { gain: 5, masterLevel: -1 })),
  mix('Last Check Limiter', fx('clean-limiter', { input: 0, threshold: -1, truePeak: true })),

  creative('Underwater', fx('filter', { filterType: 'lowpass', frequency: 500, q: 4 }), fx('vibrato', { amount: 30, speed: 0.8 }), fx('studio-reverb', { mix: 5, size: 7, color: 2 })),
  creative('Backwards World', fx('reverser', { intervalUnitSelection: 'intervalTimeBeats', intervalTimeBeats: 'halfNote', dryWetMix: 0.6 }), fx('studio-reverb', { mix: 5, size: 8 })),
  creative('Broken Radio', curve([0, 'highpass', 600], [7, 'lowpass', 3500]), fx('digital-wreck', { crush: 0.5, fidelity: 0.4 }), fx('chopper', { depth: 0.3, period: 'sixteenthNote' })),
  creative('Trance Slicer', fx('chopper', { depth: 1, period: 'eighthNote' }), fx('ping-pong-delay', { delayTimeBeats: 'eighthNoteDotted', feedback: 0.45 }), fx('studio-reverb', { mix: 3, size: 5 })),
  creative('Stacked Octaves', fx('harmonizer', { fifthUp: 0, octaveUp: 0.4, octaveDown: 0.4 }), fx('ensemble-chorus', { depth: 6 }), fx('hybrid-reverb', { dryWetMix: 0.25 })),
  creative('Endless Space', beatEcho('quarterNote', 0.65, 0.4, 3000), fx('studio-reverb', { mix: 8, size: 10, color: 6 })),
  creative('Slow Swirl', fx('phaser', { rate: 0.12 }), fx('auto-pan', { rateHz: 0.2, spread: 0.6 }), fx('wide-delay', { feedback: 0.4, wet: 0.35 })),
];

/** The preset a chain still is, setting for setting, looking through `mine` first. Undefined once something was changed. */
export function presetOf(chain: readonly Effect[], mine: readonly (Chain & { name: string })[]): string | undefined {
  return [...mine, ...presets].find(({ effects }) => effects.length === chain.length && effects.every((item, i) => item.type === chain[i]!.type)
    && effects.map(toEffect).every((made, i) => {
      const now = chain[i]!;
      return made.bypass === now.bypass && Object.keys({ ...made.params, ...now.params }).every((key) => made.params[key] === now.params[key]);
    }))?.name;
}
