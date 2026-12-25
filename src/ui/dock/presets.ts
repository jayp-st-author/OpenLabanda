/** Starting chains for common jobs, made for this app from its own effects. */
import type { Effect, ParamValue } from '../../model/types.ts';
import { type Chain, type ChainItem, toEffect } from './chain.ts';

export const PRESET_GROUPS = ['Vocals', 'Guitar', 'Bass', 'Drums', 'Keys', 'Mix', 'Creative'] as const;
export type PresetGroup = (typeof PRESET_GROUPS)[number];
/** `part` is what it is for inside its group. */
export interface Preset extends Chain { name: string; group: PresetGroup; part: string }

const fx = (type: string, params: Record<string, ParamValue> = {}): ChainItem => ({ type, params });
const make = (group: PresetGroup) => (part: string, name: string, ...effects: ChainItem[]): Preset => ({ name, group, part, effects, fxMix: 1 });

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

/** Levels the end of a chain with the sound that goes in, so that trying one after another compares the sound and not the loudness. */
const out = (gain: number): ChainItem => fx('gain', { gain });
/** One knob, or a few, of an effect that is otherwise at its defaults. */
const deEss = (threshold = -14, frequency = 5500): ChainItem => fx('de-esser', { threshold, frequency });
const lowCut = (hz: number) => [0, 'highpass', hz] as [number, string, number];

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
  vocals('Lead', 'Pop Lead', curve([0, 'highpass', 90], [2, 'peaking', 280, -3], [5, 'peaking', 3800, 2.5], [6, 'highshelf', 9000, 2]),
    comp(-22, 3.5, 0.005, 0.12), fx('de-esser', { frequency: 5500, threshold: -14 }), fx('vocal-reverb', { dryWetMix: 0.12, size: 2.5 })),
  vocals('Lead', 'Natural Voice', curve([0, 'highpass', 80], [2, 'peaking', 350, -2], [6, 'highshelf', 10000, 1.5]),
    fx('leveler', { threshold: 5, makeupGain: 4 }), fx('de-esser', { frequency: 6000, threshold: -13 })),
  vocals('Rap', 'Rap Lead', curve([0, 'highpass', 100], [2, 'peaking', 300, -4], [4, 'peaking', 1800, 2], [5, 'peaking', 4500, 3]),
    fx('peak-compressor', { gain: 6, makeup: 2.5, attack: 5, release: 6 }), fx('de-esser', { threshold: -14 }), fx('quick-room', { intensity: 10 })),
  vocals('Live room', 'Big Hall', curve([0, 'highpass', 90], [6, 'highshelf', 8000, 2]), fx('leveler', { threshold: 6, makeupGain: 3.5 }),
    fx('vocal-reverb', { dryWetMix: 0.3, size: 7, duckingActive: true, duckingAmount: 6 })),
  vocals('Lead', 'Slapback', curve([0, 'highpass', 110], [5, 'peaking', 3000, 2]), comp(-20, 3, 0.01, 0.15, 0.6),
    fx('echo', { delayUnitSelection: 'delayTime', delayTime: 0.11, feedback: 0.08, cutoff: 3500, dryWetMix: 0.25 })),
  vocals('Backing', 'Airy Backing', curve([0, 'highpass', 180], [2, 'peaking', 400, -3], [6, 'highshelf', 7000, 3]), comp(-26, 4, 0.003, 0.1, 0.6),
    fx('vocal-doubler', { depth: 0.6, spread: 1 }), fx('vocal-reverb', { dryWetMix: 0.25, size: 5 })),
  vocals('Creative', 'Telephone', curve([0, 'highpass', 450], [3, 'peaking', 1400, 6], [7, 'lowpass', 3200]), fx('overdrive', { amount: 3, tone: 4000, outputGain: 3.5 })),
  vocals('Spoken word', 'Warm Podcast', curve([0, 'highpass', 75], [1, 'peaking', 130, 2], [2, 'peaking', 350, -3], [5, 'peaking', 4000, 2]),
    fx('gate', { threshold: -50, release: 0.3 }), comp(-24, 4, 0.004, 0.12, 0.78), fx('de-esser', { threshold: -13 })),
  vocals('Creative', 'Robot Voice', fx('vocoder', { chord: 'minor', pulse: 0.35, saw: 0.7, bands: 30, release: 40, sibilance: 0.6 }),
    curve([0, 'highpass', 90], [5, 'peaking', 2400, 3]), beatEcho('eighthNote', 0.22, 0.1), fx('gain', { gain: 4.5 })),
  vocals('Backing', 'Chamber Choir', fx('vocal-harmonizer', { level1: 0.38, pan1: -0.65, level2: 0.32, pan2: 0.65,
    level3: 0.24, spread3: 0.65, level4: 0.2, spread4: 0.85 }), fx('studio-reverb', { size: 2.6, mix: 2.5, color: 6 })),
  vocals('Creative', 'Lo-Fi Memo', curve([0, 'highpass', 190], [4, 'peaking', 950, 3], [7, 'lowpass', 3800]),
    fx('lo-fi', { bitDepth: 9, downsample: 5, dryWetMix: 0.75 }), fx('quick-room', { intensity: 14 })),
  vocals('Rap', 'Hard Tune', fx('vocal-tune', { scale: 'major', strength: 1 }), fx('de-esser', { threshold: -12 }),
    beatEcho('sixteenthNote', 0.18, 0.12), fx('gain', { gain: 1.5 })),
  vocals('Spoken word', 'Voice Clean-Up', fx('noise-removal', { amount: 15 }), fx('de-esser', { frequency: 6200, threshold: -15 }),
    curve([0, 'highpass', 75], [2, 'peaking', 320, -1.5], [5, 'peaking', 3200, 1.5]), fx('gain', { gain: 2 })),
  vocals('Creative', 'Dub Throws', curve([0, 'highpass', 120]), comp(-22, 3, 0.006, 0.15, 0.8), beatEcho('quarterNoteDotted', 0.5, 0.3, 2200),
    fx('vocal-reverb', { dryWetMix: 0.15, size: 4 })),
  vocals('Lead', 'Front and Centre', curve(lowCut(95), [2, 'peaking', 250, -3], [4, 'peaking', 1500, 1.5], [5, 'peaking', 4200, 3]), comp(-26, 4, 0.003, 0.09), deEss(), fx('quick-room', { intensity: 8 }), out(-1.2)),
  vocals('Lead', 'Silk Lead', curve(lowCut(85), [2, 'peaking', 320, -2.5], [5, 'peaking', 3000, -1.5], [6, 'highshelf', 10000, 4]), comp(-26, 3, 0.002, 0.18), deEss(-18, 6500), fx('vocal-reverb', { dryWetMix: 0.14, size: 3 }), out(1.7)),
  vocals('Lead', 'Close and Breathy', curve(lowCut(70), [1, 'peaking', 170, 2.5], [6, 'highshelf', 9000, 5]), comp(-32, 5, 0.002, 0.08), deEss(-20, 6000), out(1.1)),
  vocals('Lead', 'Wide Chorus Lead', curve(lowCut(110), [5, 'peaking', 3500, 2]), comp(-24, 3.5, 0.005, 0.12), fx('vocal-doubler', { depth: 0.45, spread: 1 }), fx('vocal-reverb', { dryWetMix: 0.16, size: 4 }), out(-4.9)),
  vocals('Lead', 'Dark Velvet', curve(lowCut(65), [1, 'peaking', 200, 2], [7, 'lowpass', 7500]), fx('tape', { drive: 3, wow: 8 }), fx('leveler', { threshold: 9 }), fx('studio-reverb', { mix: 1.8, size: 4, color: 3 }), out(2.8)),
  vocals('Lead', 'Soaring Ballad', curve(lowCut(90), [2, 'peaking', 300, -2], [6, 'highshelf', 8500, 3]), comp(-22, 3, 0.012, 0.2), beatEcho('quarterNote', 0.25, 0.12, 3500), fx('vocal-reverb', { dryWetMix: 0.24, size: 6.5 }), out(-2.7)),
  vocals('Lead', 'Cut Through Anything', curve(lowCut(140), [2, 'peaking', 350, -5], [4, 'peaking', 2200, 4], [5, 'peaking', 5000, 3]), fx('peak-compressor', { gain: 14, makeup: 0, attack: 7, release: 7, ratio: '8' }), deEss(-16), fx('clean-limiter', { input: 0, threshold: -4, attack: 'fast' }), out(1.2)),
  vocals('Rap', 'Hard Punch', curve(lowCut(105), [2, 'peaking', 260, -4], [4, 'peaking', 2000, 3]), fx('peak-compressor', { gain: 12, makeup: 0, attack: 6, release: 7, ratio: '8' }), fx('one-knob-punch', { amount: 0.5 }), deEss(), out(-1.7)),
  vocals('Rap', 'Late Night Verse', curve(lowCut(80), [1, 'peaking', 150, 2], [5, 'peaking', 3600, -2], [7, 'lowpass', 10000]), comp(-26, 4, 0.004, 0.1), fx('studio-reverb', { mix: 1.5, size: 5, color: 3 }), out(-3)),
  vocals('Rap', 'Ad-Libs Far Left and Right', curve(lowCut(250), [4, 'peaking', 1800, 3], [7, 'lowpass', 6500]), comp(-28, 6, 0.002, 0.08), fx('ping-pong-delay', { delayTimeBeats: 'eighthNote', feedback: 0.35, dryWetMix: 0.35 }), fx('stereo-widener', { upperIntensity: 0.7 }), out(-4.1)),
  vocals('Rap', 'Melodic Trap', fx('vocal-tune', { scale: 'chromatic', strength: 0.95 }), curve(lowCut(110), [6, 'highshelf', 9000, 4]), comp(-26, 4, 0.002, 0.08), beatEcho('eighthNoteDotted', 0.3, 0.18, 3000), fx('vocal-reverb', { dryWetMix: 0.2, size: 5 }), out(-2.1)),
  vocals('Rap', 'Boom Bap Booth', curve(lowCut(90), [2, 'peaking', 220, 1.5], [7, 'lowpass', 9000]), fx('lo-fi', { bitDepth: 12, downsample: 2, dryWetMix: 0.5 }), fx('peak-compressor', { gain: 10, makeup: 0, attack: 5, release: 6 }), fx('place-reverb', { irType: 'drumBooth2', dryWetMix: 0.1 }), out(-4.6)),
  vocals('Rap', 'Drill Whisper', curve(lowCut(130), [2, 'peaking', 300, -4], [6, 'highshelf', 7000, 4]), comp(-34, 8, 0.001, 0.06), deEss(-26, 6000), fx('quick-room', { intensity: 6 }), fx('clean-limiter', { input: 6, threshold: -8, attack: 'fast' }), out(1.8)),
  vocals('Rap', 'Megaphone Hype', curve(lowCut(380), [4, 'peaking', 1700, 7], [7, 'lowpass', 4500]), fx('gritty-distortion', { drive: 4, mid: 7, level: 3 }), comp(-20, 6, 0.002, 0.08), out(-3.4)),
  vocals('Rap', 'Double-Time Clarity', curve(lowCut(120), [2, 'peaking', 280, -5], [5, 'peaking', 3800, 4]), fx('transient-shaper', { transientGain: 4, sustainGain: -3 }), comp(-22, 5, 0.002, 0.05), deEss(-16, 5800), out(-1.6)),
  vocals('Backing', 'Tucked Behind', curve(lowCut(200), [5, 'peaking', 3500, -4], [7, 'lowpass', 8000]), comp(-30, 6, 0.004, 0.1), fx('vocal-reverb', { dryWetMix: 0.3, size: 4 }), out(-2)),
  vocals('Backing', 'Wide Doubles', curve(lowCut(180), [2, 'peaking', 350, -3]), comp(-26, 5, 0.003, 0.1), fx('vocal-doubler', { depth: 0.8, spread: 1 }), fx('stereo-widener', { lowerIntensity: 0.3, upperIntensity: 0.8 }), out(-8.2)),
  vocals('Backing', 'Thirds in the Wings', fx('vocal-harmonizer', { dry: 0.6, level1: 0.5, pan1: -0.9, level2: 0.5, pan2: 0.9 }), curve(lowCut(160), [6, 'highshelf', 8000, 2]), fx('vocal-reverb', { dryWetMix: 0.22, size: 4 }), out(2.5)),
  vocals('Backing', 'Gospel Stack', fx('vocal-harmonizer', { interval1: 2, level1: 0.5, pan1: -0.6, interval2: 4, level2: 0.45, pan2: 0.6, interval3: -3, level3: 0.4, pan3: -0.3 }), comp(-22, 3, 0.008, 0.15), fx('hybrid-reverb', { roomSize: 2.5, dryWetMix: 0.22 }), out(-3.6)),
  vocals('Backing', 'Ooh and Aah Pad', curve(lowCut(220), [7, 'lowpass', 5500]), fx('ensemble-chorus', { speed: 0.4, depth: 6, wet: 6 }), fx('studio-reverb', { mix: 5, size: 7, color: 4 }), out(2.1)),
  vocals('Backing', 'Gang Shout', curve(lowCut(170), [4, 'peaking', 1600, 4]), fx('vocal-doubler', { depth: 1, spread: 1 }), fx('overdrive', { amount: 3, tone: 7000 }), fx('place-reverb', { irType: 'studentUnionStairwellTop', dryWetMix: 0.2 }), out(1.8)),
  vocals('Backing', 'Octave Underlay', fx('octaver', { dry: 1, oct1: 0.5, tone: 0.6 }), curve(lowCut(60), [2, 'peaking', 300, -3]), comp(-24, 4, 0.004, 0.12), out(-4.3)),
  vocals('Spoken word', 'Radio Host', curve(lowCut(65), [1, 'peaking', 120, 3], [2, 'peaking', 400, -3], [5, 'peaking', 4500, 3]), fx('peak-compressor', { gain: 12, makeup: 0, attack: 5, release: 6, ratio: '8' }), deEss(-15), out(-2.7)),
  vocals('Spoken word', 'Audiobook', curve(lowCut(80), [2, 'peaking', 300, -2], [5, 'peaking', 3500, 1]), fx('noise-removal', { amount: 10 }), fx('leveler', { threshold: 10 }), deEss(-16, 6000), out(3.4)),
  vocals('Spoken word', 'Interview Rescue', fx('voice-cleaner', { amount: 0.9 }), comp(-26, 4, 0.006, 0.15), deEss(-16), out(-1.6)),
  vocals('Spoken word', 'Kitchen Table Fix', fx('voice-cleaner', { amount: 0.7, noise: false }), curve(lowCut(100), [5, 'peaking', 3000, 2]), fx('leveler', { threshold: 8 }), out(0.8)),
  vocals('Spoken word', 'Video Voice-Over', curve(lowCut(90), [2, 'peaking', 280, -3], [6, 'highshelf', 8000, 3]), fx('gate', { threshold: -48, release: 0.25 }), comp(-28, 5, 0.003, 0.1), fx('clean-limiter', { input: 0, threshold: -3 }), out(-3.8)),
  vocals('Spoken word', 'Poetry by Candlelight', curve(lowCut(60), [1, 'peaking', 180, 2], [6, 'highshelf', 9000, -2]), fx('smooth-compressor', { threshold: -18, ratio: 2.5 }), fx('place-reverb', { irType: 'womensInstitute', dryWetMix: 0.14 }), out(4.5)),
  vocals('Live room', 'Small Club', curve(lowCut(120), [4, 'peaking', 2500, 3]), comp(-20, 4, 0.006, 0.12), fx('overdrive', { amount: 1.5, tone: 7000 }), fx('hybrid-reverb', { irType: 'roomShort', roomSize: 1.2, dryWetMix: 0.2 }), out(5.2)),
  vocals('Live room', 'Open-Mic Night', curve(lowCut(140), [2, 'peaking', 450, 2], [7, 'lowpass', 9500]), fx('place-reverb', { irType: 'classroom', dryWetMix: 0.22 }), out(-0.2)),
  vocals('Live room', 'Festival Stage', curve(lowCut(130), [5, 'peaking', 3500, 3]), comp(-24, 5, 0.004, 0.1), beatEcho('eighthNote', 0.2, 0.15, 2500), fx('hybrid-reverb', { irType: 'largeHallShort', roomSize: 4, dryWetMix: 0.25 }), out(-2.4)),
  vocals('Live room', 'Stone Chapel', curve(lowCut(100), [6, 'highshelf', 7000, -1.5]), fx('hybrid-reverb', { irType: 'chamberShort', roomSize: 6, dampening: 5000, dryWetMix: 0.38 }), out(-2.5)),
  vocals('Live room', 'Stairwell Take', curve(lowCut(110)), fx('place-reverb', { irType: 'studentUnionStairwellTop', dryWetMix: 0.35 }), comp(-22, 3, 0.01, 0.2), out(-3.6)),
  vocals('Live room', 'Garage Rehearsal', curve(lowCut(150), [3, 'peaking', 800, 3], [7, 'lowpass', 7000]), fx('quick-room', { intensity: 45 }), fx('one-knob-glue', { amount: 0.6 }), out(-0.1)),
  vocals('Genres', 'Indie Bedroom', curve(lowCut(120), [2, 'peaking', 500, 1.5], [7, 'lowpass', 9000]), fx('tape', { drive: 4, wow: 35 }), fx('chorus', { rate: 0.5, depth: 0.3 }), fx('spring-reverb', { intensity: 22 }), out(-0.7)),
  vocals('Genres', 'Country Road', curve(lowCut(85), [4, 'peaking', 2000, 2], [6, 'highshelf', 9000, 2.5]), fx('leveler', { threshold: 10 }), fx('echo', { delayUnitSelection: 'delayTime', delayTime: 0.13, feedback: 0.12, cutoff: 4000, dryWetMix: 0.16 }), out(1.2)),
  vocals('Genres', 'Soul Kitchen', curve(lowCut(70), [1, 'peaking', 190, 2], [5, 'peaking', 2800, 1.5]), fx('overdrive', { amount: 2, tone: 6500 }), fx('smooth-compressor', { threshold: -20, ratio: 4 }), fx('hybrid-reverb', { irType: 'longPlateShort', roomSize: 2.2, dryWetMix: 0.18 }), out(10.4)),
  vocals('Genres', 'Metal Scream', fx('gate', { threshold: -46, release: 0.12 }), curve(lowCut(130), [2, 'peaking', 400, -4], [5, 'peaking', 3200, 4]), fx('overdrive', { amount: 5, tone: 6000 }), comp(-28, 8, 0.002, 0.07), out(-3.9)),
  vocals('Genres', 'Punk Basement', curve(lowCut(160), [4, 'peaking', 1300, 4]), fx('warm-overdrive', { drive: 3, mid: 7, level: 4 }), fx('quick-room', { intensity: 28 }), out(-2.2)),
  vocals('Genres', 'Reggae Echo Yard', curve(lowCut(110), [7, 'lowpass', 8500]), comp(-22, 3, 0.008, 0.15), beatEcho('eighthNoteTriplet', 0.45, 0.28, 2600), fx('spring-reverb', { intensity: 30 }), out(-3.8)),
  vocals('Genres', 'Synthwave Night', curve(lowCut(110), [6, 'highshelf', 9000, 3]), fx('spatial-chorus', { preset: '02' }), beatEcho('eighthNoteDotted', 0.35, 0.2, 4500), fx('hybrid-reverb', { irType: 'longPlateShort', roomSize: 3.5, dryWetMix: 0.25 }), out(1.4)),
  vocals('Genres', 'Festival House', curve(lowCut(150), [5, 'peaking', 4000, 3], [6, 'highshelf', 10000, 3]), comp(-28, 6, 0.002, 0.08), fx('pump', { amount: 0.35, period: 'quarterNote' }), fx('wide-delay', { feedback: 0.3, wet: 0.2 }), out(-3.3)),
  vocals('Genres', 'Folk Fireside', curve(lowCut(75), [2, 'peaking', 260, -1.5]), fx('leveler', { threshold: 6 }), fx('place-reverb', { irType: 'womensInstitute', dryWetMix: 0.1 }), fx('one-knob-warmth', { amount: 0.3 }), out(1.8)),
  vocals('Genres', 'Jazz Lounge', curve(lowCut(60), [1, 'peaking', 160, 1.5], [6, 'highshelf', 8000, -2]), fx('tape', { drive: 2, wow: 4, speed: 30 }), fx('hybrid-reverb', { irType: 'mediumAmbienceShort', roomSize: 1.6, dryWetMix: 0.2 }), out(0.6)),
  vocals('Creative', 'Ghost in the Hall', fx('reverser', { intervalUnitSelection: 'intervalTimeBeats', intervalTimeBeats: 'eighthNote', dryWetMix: 0.45 }), curve(lowCut(180)), fx('shimmer-reverb', { mix: 0.45, size: 0.8 }), out(5.9)),
  vocals('Creative', 'Alien Broadcast', fx('flanger', { rate: 0.2, depth: 0.8, feedback: 0.7 }), curve(lowCut(250), [7, 'lowpass', 6000]), fx('digital-wreck', { crush: 0.3, fidelity: 0.6 }), out(-0)),
  vocals('Creative', 'Vocoder Chords', fx('vocoder', { chord: 'seventh', root: '9', saw: 1, pulse: 0, bands: 36, sibilance: 0.5 }), fx('ensemble-chorus', { depth: 5 }), fx('studio-reverb', { mix: 2.5, size: 5 }), out(-4.1)),
  vocals('Creative', 'Chopped Breath', fx('chopper', { depth: 0.85, period: 'sixteenthNote' }), beatEcho('eighthNoteDotted', 0.4, 0.25), fx('studio-reverb', { mix: 3, size: 6 }), out(6.1)),
  vocals('Creative', 'Frozen Lake', curve(lowCut(200), [6, 'highshelf', 7000, 3]), fx('shimmer-reverb', { mix: 0.5, shimmer: 0.8, size: 0.9 }), fx('phaser', { rate: 0.1 }), out(3)),

  guitar('Clean', 'Clean Shimmer', fx('ensemble-chorus', { speed: 0.6, depth: 4, wet: 4 }), fx('guitar-amp', { drive: 2, treble: 6, irType: 'twinCab' }),
    fx('studio-reverb', { mix: 3, size: 4 })),
  guitar('Crunch', 'Edge of Breakup', fx('blues-drive', { drive: 3, mid: 5, level: 6 }), fx('guitar-amp', { drive: 4, bass: 4, mid: 6 }), fx('spring-reverb', { intensity: 20 }), out(-8.6)),
  guitar('Crunch', 'Rock Rhythm', fx('warm-overdrive', { drive: 3, mid: 6, level: 7 }), fx('amp-head', { drive: 5, mid: 6, volume: 5, staticModel: 'crunch' }),
    fx('miked-cabinet'), out(-10.7)),
  guitar('Heavy', 'Heavy Wall', fx('gate', { threshold: -48, release: 0.08 }), fx('warm-overdrive', { drive: 1, level: 8, mode: 'hard' }),
    fx('amp-head', { drive: 7, bass: 6, mid: 4, treble: 6 }), fx('miked-cabinet', { cabModel: '4x12MesaBoogie' }), out(-10.7)),
  guitar('Lead', 'Singing Lead', fx('sustainer', { sustain: 15 }), fx('sustain-fuzz', { drive: 4, mid: 7, level: 4 }), fx('guitar-amp', { drive: 4, mid: 7 }),
    beatEcho('eighthNoteDotted', 0.3, 0.2), out(-9.4)),
  guitar('Clean', 'Surf', fx('guitar-amp', { drive: 2, treble: 7, presence: 6, irType: 'twinCab' }), fx('tremolo', { rate: 6, depth: 0.4 }), fx('spring-reverb', { intensity: 55, mode: 'long' })),
  guitar('Clean', 'Funk Quack', fx('auto-wah', { filter: 30, sensitivity: 50, release: 20 }), comp(-24, 5, 0.008, 0.1), fx('guitar-amp', { drive: 2, bass: 4 }), out(-5.3)),
  guitar('Acoustic', 'Acoustic Polish', curve([0, 'highpass', 85], [2, 'peaking', 220, -3], [5, 'peaking', 5000, 2], [6, 'highshelf', 11000, 2]), comp(-20, 2.5, 0.015, 0.2),
    fx('quick-room', { intensity: 18 })),
  guitar('Clean', 'Glass Chimes', comp(-26, 4, 0.01, 0.15), fx('guitar-amp', { drive: 1.5, bass: 4, treble: 7, presence: 7, irType: 'twinCab' }), fx('spatial-chorus', { preset: '01' }), beatEcho('eighthNoteDotted', 0.35, 0.22), out(-5.7)),
  guitar('Clean', 'Jazz Box', fx('guitar-amp', { drive: 1.5, bass: 6, mid: 6, treble: 3, presence: 2, irType: '1x12TweedDeluxe' }), fx('quick-room', { intensity: 18 }), out(0.7)),
  guitar('Clean', 'Reggae Skank', curve(lowCut(220), [4, 'peaking', 1800, 3]), fx('guitar-amp', { drive: 2, bass: 3, treble: 6, irType: 'twinCab' }), fx('spring-reverb', { intensity: 28 }), out(-0.8)),
  guitar('Clean', 'Eighties Arpeggio', comp(-28, 6, 0.004, 0.12), fx('ensemble-chorus', { speed: 0.5, depth: 7, wet: 6 }), fx('guitar-amp', { drive: 1, treble: 6, irType: 'twinCab' }), fx('ping-pong-delay', { delayTimeBeats: 'eighthNote', feedback: 0.3, dryWetMix: 0.2 }), out(-3.9)),
  guitar('Crunch', 'Garage Crunch', fx('guitar-amp', { drive: 6.5, bass: 5, mid: 7, treble: 6, irType: '1x12TweedDeluxe' }), fx('quick-room', { intensity: 25 }), out(-10.4)),
  guitar('Crunch', 'Blues Corner', fx('blues-drive', { drive: 5, mid: 6, level: 5 }), fx('guitar-amp', { drive: 3.5, mid: 6, treble: 5 }), fx('hybrid-reverb', { irType: 'longPlateShort', roomSize: 1.8, dryWetMix: 0.15 }), out(-8.3)),
  guitar('Crunch', 'Classic Stack', fx('amp-head', { drive: 5, bass: 5, mid: 7, treble: 6, staticModel: 'jtm45' }), fx('miked-cabinet', { micModel: 'ribbon' }), out(-3)),
  guitar('Crunch', 'Britpop Jangle', comp(-22, 3, 0.012, 0.15), fx('guitar-amp', { drive: 4, bass: 4, mid: 5, treble: 8, irType: '4x12CelestionVintage30' }), fx('chorus', { rate: 0.6, depth: 0.25 }), out(-11.2)),
  guitar('Heavy', 'Drop-Tuned Chug', fx('gate', { threshold: -42, release: 0.05 }), curve(lowCut(75)), fx('warm-overdrive', { drive: 0.5, level: 9, mode: 'hard' }), fx('amp-head', { drive: 8, bass: 6, mid: 5, treble: 6, presence: 6 }), fx('miked-cabinet', { cabModel: '4x12MesaBoogie' }), out(-11.6)),
  guitar('Heavy', 'Doom Fuzz', fx('sustain-fuzz', { drive: 8, mid: 4, level: 5 }), fx('amp-head', { drive: 4, bass: 8, treble: 4, staticModel: 'orangeGraphic120' }), fx('miked-cabinet', { cabModel: '4x12CelestionVintage30' }), out(3.7)),
  guitar('Heavy', 'Black Forest', fx('metal-distortion', { drive: 8, bass: 3, treble: 7, level: 4 }), fx('cabinet', { irType: '4x12EnglXXL' }), fx('hybrid-reverb', { irType: 'largeHallShort', roomSize: 3, dryWetMix: 0.25 }), out(0)),
  guitar('Lead', 'Stadium Solo', fx('sustainer', { sustain: 18 }), fx('amp-head', { drive: 7, mid: 7, treble: 6 }), fx('miked-cabinet'), fx('studio-delay', { time: 0.42, regen: 30, wet: 28 }), fx('studio-reverb', { mix: 2.5, size: 6 }), out(-9.3)),
  guitar('Lead', 'Crying Pedal', fx('auto-wah', { filter: 35, sensitivity: 60, release: 35, mode: 'bpf' }), fx('blues-drive', { drive: 6, level: 6 }), fx('guitar-amp', { drive: 4, mid: 7 }), fx('spring-reverb', { intensity: 20 }), out(-12.1)),
  guitar('Lead', 'Velvet Octaves', fx('octaver', { dry: 1, oct1: 0.45, tone: 0.7 }), fx('round-fuzz', { drive: 4, level: 4 }), fx('guitar-amp', { drive: 2, treble: 5 }), out(-3.3)),
  guitar('Acoustic', 'Campfire', curve(lowCut(75), [1, 'peaking', 130, 1.5], [6, 'highshelf', 9000, 1.5]), fx('tape', { drive: 2, wow: 8 }), fx('place-reverb', { irType: 'womensInstitute', dryWetMix: 0.12 }), out(0.4)),
  guitar('Acoustic', 'Strummed and Bright', curve(lowCut(140), [2, 'peaking', 300, -4], [6, 'highshelf', 8000, 4]), comp(-26, 4, 0.004, 0.1), fx('stereo-widener', { upperIntensity: 0.6 }), out(-4.3)),
  guitar('Acoustic', 'Fingerpicked Detail', fx('transient-shaper', { transientGain: 3 }), curve(lowCut(70), [5, 'peaking', 3800, 2.5]), fx('smooth-compressor', { threshold: -22, ratio: 2.5 }), fx('hybrid-reverb', { roomSize: 2, dryWetMix: 0.16 }), out(5.9)),

  bass('Clean', 'Steady Low End', fx('leveler', { threshold: 18, makeupGain: 2 }), curve([0, 'highpass', 32], [1, 'peaking', 80, 2], [2, 'peaking', 250, -3])),
  bass('Clean', 'Finger Funk', comp(-22, 5, 0.012, 0.1), curve([1, 'peaking', 90, 2], [3, 'peaking', 700, 3], [5, 'peaking', 2500, 2]), out(-6.8)),
  bass('Driven', 'Dirty Bass', fx('octaver', { dry: 1, oct1: 0.2 }), fx('gritty-distortion', { drive: 3, level: 4 }), fx('cabinet', { irType: '8x10Ampeg' }), comp(-20, 4, 0.005, 0.1)),
  bass('Synth and sub', 'Pumping Sub', curve([7, 'lowpass', 1200]), fx('overdrive', { amount: 1.5, outputGain: 7 }), fx('pump', { amount: 0.6, period: 'quarterNote' })),
  bass('Synth and sub', 'Phone Speaker Friendly', fx('exciter', { tune: 700, harmonics: 60, mix: -8 }), comp(-20, 4, 0.008, 0.12), out(-4.8)),
  bass('Clean', 'Studio DI', curve(lowCut(35), [2, 'peaking', 220, -2], [4, 'peaking', 1100, 2]), comp(-24, 4, 0.01, 0.12), out(-4.5)),
  bass('Clean', 'Motown Thump', curve(lowCut(40), [1, 'peaking', 100, 3], [7, 'lowpass', 2500]), fx('amp-head', { staticModel: 'jtm45', drive: 2, bass: 6, treble: 3 }), fx('cabinet', { irType: '8x10Ampeg' }), out(1.8)),
  bass('Clean', 'Slap and Pop', curve(lowCut(35), [1, 'peaking', 80, 3], [3, 'peaking', 500, -5], [5, 'peaking', 3500, 5]), comp(-26, 6, 0.004, 0.08), out(-4.5)),
  bass('Clean', 'Upright Room', curve(lowCut(45), [2, 'peaking', 180, 2], [7, 'lowpass', 5000]), fx('quick-room', { intensity: 22 }), out(-1.6)),
  bass('Driven', 'Pick and Growl', fx('amp-collection', { model: 'bassDriven', drive: 6, mid: 7, treble: 6 }), comp(-22, 5, 0.006, 0.1), out(-7)),
  bass('Driven', 'Fuzz Monster', fx('round-fuzz', { drive: 7, level: 4 }), curve([1, 'peaking', 70, 5], [7, 'lowpass', 4000]), comp(-22, 6, 0.004, 0.1), out(-6.4)),
  bass('Driven', 'Tube Warmth', fx('amp-collection', { model: 'bassTube', drive: 4, bass: 6 }), fx('leveler', { threshold: 10 }), out(-2.9)),
  bass('Synth and sub', 'Wide Synth Bass', fx('ensemble-chorus', { speed: 0.5, depth: 5, wet: 5, low: 2 }), fx('stereo-widener', { lowerIntensity: 0, upperIntensity: 0.9 }), comp(-20, 4, 0.005, 0.1), out(-4.1)),
  bass('Synth and sub', 'Acid Line', fx('auto-filter', { frequency: 500, resonance: 14, sensitivity: 6, drive: 3 }), fx('overdrive', { amount: 3, tone: 6000 }), out(3.3)),
  bass('Synth and sub', 'Hum You Can Feel', curve([1, 'peaking', 60, 4], [7, 'lowpass', 500]), fx('overdrive', { amount: 2.5, tone: 1500 }), fx('smooth-compressor', { threshold: -20, ratio: 5 }), out(7.9)),

  drums('Punch', 'Tight Kit', fx('transient-shaper', { transientGain: 4, sustainGain: -3 }), comp(-18, 3, 0.02, 0.1), curve([2, 'peaking', 350, -3], [6, 'highshelf', 8000, 2]), out(-5.8)),
  drums('Room', 'Smashed Room', fx('place-reverb', { irType: 'drumBooth2', dryWetMix: 0.35 }), fx('peak-compressor', { gain: 20, makeup: -9, attack: 6, release: 7, ratio: '12' })),
  drums('Colour', 'Lo-Fi Break', fx('lo-fi', { bitDepth: 11, downsample: 3 }), fx('tape', { drive: 4, wow: 40 }), curve([0, 'highpass', 50], [7, 'lowpass', 9000])),
  drums('Punch', 'Punchy Beat', fx('transient-shaper', { transientGain: 6 }), curve([1, 'peaking', 60, 3], [2, 'peaking', 300, -4], [5, 'peaking', 5000, 2]),
    fx('clean-limiter', { input: 3, threshold: -1, attack: 'fast' }), out(-5.3)),
  drums('Room', 'Warehouse', fx('overdrive', { amount: 4, tone: 9000, outputGain: -0.5 }), fx('hybrid-reverb', { irType: 'chamberShort', roomSize: 2.5, dryWetMix: 0.2 }), comp(-24, 6, 0.01, 0.08)),
  drums('Colour', 'Brushed and Soft', curve([0, 'highpass', 40], [6, 'highshelf', 7000, -2]), fx('smooth-compressor', { threshold: -6 }), fx('quick-room', { intensity: 25 })),
  drums('Punch', 'Kick Up Front', curve(lowCut(30), [1, 'peaking', 62, 4], [2, 'peaking', 320, -5], [5, 'peaking', 3500, 2]), fx('one-knob-punch', { amount: 0.7 }), fx('clean-limiter', { input: 0, threshold: -2 }), out(-2.5)),
  drums('Room', 'Big Empty Hall', fx('transient-shaper', { transientGain: 3, sustainGain: 2 }), fx('hybrid-reverb', { irType: 'largeHallShort', roomSize: 3.5, dryWetMix: 0.3 }), out(0.6)),
  drums('Colour', 'Eight-Bit Kit', fx('lo-fi', { bitDepth: 6, downsample: 8 }), fx('transient-shaper', { transientGain: 4 }), out(-2.2)),
  drums('Colour', 'Filtered Loop', fx('auto-filter', { frequency: 900, resonance: 6, sensitivity: 5 }), fx('tape', { drive: 3, wow: 10 }), out(3.2)),

  keys('Piano', 'Grand Hall', curve([0, 'highpass', 45], [2, 'peaking', 300, -2]), fx('hybrid-reverb', { roomSize: 3.5, dryWetMix: 0.25 })),
  keys('Electric and organ', 'Late Night Electric', fx('tremolo', { rate: 4.2, depth: 0.35, spread: 180 }), fx('overdrive', { amount: 1.5, tone: 6000, outputGain: 7.5 }), fx('spring-reverb', { intensity: 15 })),
  keys('Electric and organ', 'Swirling Organ', fx('overdrive', { amount: 3, tone: 5000, outputGain: 4.5 }), fx('vibrato', { amount: 20, speed: 6.2 }), fx('auto-pan', { rateHz: 6.2, spread: 0.4 })),
  keys('Synths', 'Dreamy Pad', fx('spatial-chorus', { preset: '03' }), fx('studio-reverb', { mix: 4.5, size: 8, color: 4 })),
  keys('Synths', 'Bouncing Pluck', fx('ping-pong-delay', { delayTimeBeats: 'eighthNoteDotted', feedback: 0.4, dryWetMix: 0.3 }), fx('stereo-widener', { upperIntensity: 0.6 })),
  keys('Piano', 'Dusty Piano', fx('tape', { drive: 3, wow: 60 }), curve([0, 'highpass', 120], [7, 'lowpass', 6500]), fx('quick-room', { intensity: 20 })),
  keys('Piano', 'Upright in the Corner', curve(lowCut(90), [3, 'peaking', 700, 3], [7, 'lowpass', 5000]), fx('place-reverb', { irType: 'classroom', dryWetMix: 0.2 }), comp(-24, 3, 0.01, 0.2), out(-4.3)),
  keys('Piano', 'Pop Piano', curve(lowCut(100), [2, 'peaking', 350, -4], [5, 'peaking', 3500, 3], [6, 'highshelf', 9000, 3]), comp(-26, 5, 0.006, 0.1), out(-4.8)),
  keys('Electric and organ', 'Seventies Phase', fx('phase-pedal', { speed: 0.4 }), fx('guitar-amp', { drive: 2.5, irType: 'twinCab' }), fx('spring-reverb', { intensity: 12 }), out(-2.1)),
  keys('Synths', 'Sidechained Wash', fx('studio-reverb', { mix: 5, size: 8 }), fx('pump', { amount: 0.75, period: 'quarterNote' }), fx('stereo-widener', { upperIntensity: 0.8 }), out(5.8)),

  mix('Polish', 'Gentle Glue', comp(-14, 2, 0.03, 0.2), curve([0, 'highpass', 25], [6, 'highshelf', 11000, 1])),
  mix('Polish', 'Clear and Open', curve([0, 'highpass', 28], [2, 'peaking', 280, -1.5, 0.7], [6, 'highshelf', 10000, 2]), fx('stereo-widener', { lowerIntensity: 0, upperIntensity: 0.4 })),
  mix('Colour', 'Tape Finish', fx('tape', { drive: 2, wow: 5, speed: 30 }), comp(-16, 2, 0.03, 0.25), fx('clean-limiter', { input: 2, threshold: -1 }), out(-5.3)),
  mix('Loud', 'Loud and Ready', fx('multiband-compressor', { band0_threshold: -22, band3_threshold: -26 }), fx('loudness-limiter', { gain: 5, masterLevel: -1 })),
  mix('Loud', 'Last Check Limiter', fx('clean-limiter', { input: 0, threshold: -1, truePeak: true })),
  mix('Polish', 'Vocal Room Maker', curve(lowCut(28), [3, 'peaking', 700, -2], [4, 'peaking', 2500, -3], [6, 'highshelf', 11000, 2.5]), comp(-18, 2, 0.03, 0.2), out(-3.4)),
  mix('Polish', 'Warm Vinyl Night', curve(lowCut(35), [1, 'peaking', 110, 1.5], [6, 'highshelf', 9000, -2.5]), fx('tape', { drive: 2.5, wow: 6 }), out(-1)),
  mix('Colour', 'Old Transistor', curve(lowCut(180), [4, 'peaking', 1400, 4], [7, 'lowpass', 5000]), fx('overdrive', { amount: 2, tone: 5000 }), out(4.1)),
  mix('Colour', 'Wide Screen', fx('stereo-widener', { lowerIntensity: 0, upperIntensity: 0.9 }), curve(lowCut(26), [1, 'peaking', 90, 2.5], [3, 'peaking', 700, -2], [6, 'highshelf', 9000, 3]), fx('hybrid-reverb', { irType: 'mediumAmbienceShort', roomSize: 1, dryWetMix: 0.06 }), out(0.2)),
  mix('Loud', 'Glued and Dense', fx('multiband-compressor', { band0_threshold: -26, band1_threshold: -26, band2_threshold: -28, band3_threshold: -30 }), fx('one-knob-glue', { amount: 0.5 }), fx('clean-limiter', { input: 0, threshold: -1 }), out(4.6)),

  creative('Places', 'Underwater', fx('filter', { filterType: 'lowpass', frequency: 500, q: 4 }), fx('vibrato', { amount: 30, speed: 0.8 }), fx('studio-reverb', { mix: 5, size: 7, color: 2 })),
  creative('Movement', 'Backwards World', fx('reverser', { intervalUnitSelection: 'intervalTimeBeats', intervalTimeBeats: 'halfNote', dryWetMix: 0.6 }), fx('studio-reverb', { mix: 5, size: 8 }), out(9.7)),
  creative('Broken', 'Broken Radio', curve([0, 'highpass', 600], [7, 'lowpass', 3500]), fx('digital-wreck', { crush: 0.5, fidelity: 0.4 }), fx('chopper', { depth: 0.3, period: 'sixteenthNote' })),
  creative('Movement', 'Trance Slicer', fx('chopper', { depth: 1, period: 'eighthNote' }), fx('ping-pong-delay', { delayTimeBeats: 'eighthNoteDotted', feedback: 0.45 }), fx('studio-reverb', { mix: 3, size: 5 }), out(6)),
  creative('Layers', 'Stacked Octaves', fx('harmonizer', { fifthUp: 0, octaveUp: 0.4, octaveDown: 0.4 }), fx('ensemble-chorus', { depth: 6 }), fx('hybrid-reverb', { dryWetMix: 0.25 })),
  creative('Places', 'Endless Space', beatEcho('quarterNote', 0.65, 0.4, 3000), fx('studio-reverb', { mix: 8, size: 10, color: 6 }), out(6.9)),
  creative('Movement', 'Slow Swirl', fx('phaser', { rate: 0.12 }), fx('auto-pan', { rateHz: 0.2, spread: 0.6 }), fx('wide-delay', { feedback: 0.4, wet: 0.35 }), out(6)),
];

/** The preset a chain still is, setting for setting, looking through `mine` first. Undefined once something was changed. */
export function presetOf(chain: readonly Effect[], mine: readonly (Chain & { name: string })[]): string | undefined {
  return [...mine, ...presets].find(({ effects }) => effects.length === chain.length && effects.every((item, i) => item.type === chain[i]!.type)
    && effects.map(toEffect).every((made, i) => {
      const now = chain[i]!;
      return made.bypass === now.bypass && Object.keys({ ...made.params, ...now.params }).every((key) => made.params[key] === now.params[key]);
    }))?.name;
}
