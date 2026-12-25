/** Starter kits for the sampler, as recipes: which of our own drums and instruments each pad is played on. Nothing here is a recording. */
import type { SamplerPad } from '../../model/types.ts';
import { TRACK_COLORS } from '../../model/ops.ts';
import { defaultInstrumentParams, instrumentById } from '../../instruments/registry.ts';
import { dropTwin, part } from '../../engine/audio-store.ts';
import { render } from './preview.ts';

export interface StarterPad {
  pitch: number;
  name: string;
  /** Id in the instrument registry, the keys to press there, and for how many seconds. */
  on: string;
  keys: number[];
  hold: number;
  pad: Partial<SamplerPad>;
}
export interface StarterKit { id: string; name: string; style: string; pads: StarterPad[] }

const [AMBER, TEAL, ORANGE, GREEN, PINK, BLUE, , PURPLE] = TRACK_COLORS;

/** A drum of a kit. */
const drum = (on: string, key: number, name: string, color: string, pad: Partial<SamplerPad> = {}) => ({ name, on, keys: [key], hold: 0.1, pad: { color, ...pad } });
/** Notes of an instrument. Instruments are quieter than drums, so they are brought to one level. */
const notes = (on: string, keys: number[], name: string, hold: number, color: string, pad: Partial<SamplerPad> = {}) => (
  { name, on, keys, hold, pad: { color, normalised: true, gain: 0.62, ...pad } }
);
/** Goes on for as long as the pad is held. The repeat leaves out how the sound begins. */
const held = (on: string, keys: number[], name: string, color: string) => (
  notes(on, keys, name, 3.2, color, { offset: 1, length: 2, loop: true, oneShot: false, attack: 0.06, release: 0.5 })
);
/** A cymbal backwards, to lead into something. */
const swell = (on: string, name = 'Swell') => drum(on, 49, name, PURPLE, { reversed: true, length: 1.2, gain: 0.8 });

/** The drums where our drum patterns look for them, so that these play on every kit; the rest is free. */
const basics = (on: string) => ({
  36: drum(on, 36, 'Kick', AMBER), 37: drum(on, 37, 'Rim', TEAL), 38: drum(on, 38, 'Snare', ORANGE), 39: drum(on, 39, 'Clap', ORANGE),
  41: drum(on, 41, 'Low tom', TEAL), 42: drum(on, 42, 'Closed hat', GREEN, { chokeGroup: 1 }), 46: drum(on, 46, 'Open hat', GREEN, { chokeGroup: 1 }), 49: swell(on),
});

const kit = (id: string, name: string, style: string, pads: Record<number, Omit<StarterPad, 'pitch'>>): StarterKit => (
  { id, name, style, pads: Object.entries(pads).map(([pitch, pad]) => ({ ...pad, pitch: Number(pitch) })) }
);

export const starterKits: StarterKit[] = [
  kit('slow-kettle', 'Slow Kettle', 'Lo-fi', {
    ...basics('dusty-kit'),
    40: drum('percussion-kit', 42, 'Shaker', TEAL), 43: notes('upright-bass', [38], 'Bass D', 0.9, BLUE), 44: notes('upright-bass', [43], 'Bass G', 0.9, BLUE), 45: notes('upright-bass', [36], 'Bass C', 0.9, BLUE),
    47: notes('tine-piano', [50, 57, 60, 64, 65], 'Keys Dm9', 1.6, PINK, { tone: 3500 }), 48: notes('tine-piano', [43, 53, 59, 64], 'Keys G13', 1.6, PINK, { tone: 3500 }),
    50: notes('tine-piano', [48, 55, 59, 62, 64], 'Keys Cmaj9', 1.6, PINK, { tone: 3500 }), 51: notes('tine-piano', [45, 55, 59, 60, 64], 'Keys Am9', 1.6, PINK, { tone: 3500 }),
  }),
  kit('wet-asphalt', 'Wet Asphalt', 'Trap', {
    ...basics('trap-kit'),
    40: drum('trap-kit', 70, 'Shaker', TEAL), 43: notes('boom-bass', [36], 'Long bass C', 1.8, BLUE, { chokeGroup: 2 }), 44: notes('boom-bass', [32], 'Long bass A flat', 1.8, BLUE, { chokeGroup: 2 }),
    45: notes('boom-bass', [34], 'Long bass B flat', 1.8, BLUE, { chokeGroup: 2 }), 47: held('choir-ooh', [48, 55, 60, 63], 'Choir Cm', PINK), 48: held('choir-ooh', [44, 56, 60, 63], 'Choir A flat', PINK),
    50: notes('glass-bell', [75], 'Bell E flat', 0.8, PURPLE), 51: notes('glass-bell', [79], 'Bell G', 0.8, PURPLE),
  }),
  kit('kitchen-lights', 'Kitchen Lights', 'House', {
    ...basics('house-kit'),
    40: drum('house-kit', 70, 'Shaker', TEAL), 43: notes('synth-bass', [33], 'Bass A', 0.25, BLUE), 44: notes('synth-bass', [29], 'Bass F', 0.25, BLUE), 45: notes('synth-bass', [31], 'Bass G', 0.25, BLUE),
    47: notes('bright-piano', [57, 60, 64, 67], 'Piano Am7', 0.35, PINK), 48: notes('bright-piano', [53, 57, 60, 64], 'Piano Fmaj7', 0.35, PINK),
    50: notes('bright-piano', [55, 59, 62, 65], 'Piano G7', 0.35, PINK), 51: held('drawbar-organ', [57, 60, 64], 'Organ Am', PURPLE),
  }),
  kit('bay-door-nine', 'Bay Door Nine', 'Techno', {
    ...basics('warehouse-kit'),
    40: notes('fm-bass', [62], 'Metal hit', 0.1, TEAL), 43: notes('acid-bass', [33], 'Squelch low', 0.15, BLUE), 44: notes('acid-bass', [45], 'Squelch high', 0.15, BLUE), 45: notes('acid-bass', [36], 'Squelch C', 0.15, BLUE),
    47: notes('synth-strings', [57, 60, 64], 'Stab Am', 0.12, PINK), 48: notes('synth-strings', [58, 61, 65], 'Stab B flat minor', 0.12, PINK),
    50: held('dark-pad', [33, 45, 52], 'Drone', PURPLE), 51: drum('warehouse-kit', 51, 'Ride', GREEN),
  }),
  kit('tin-and-palm', 'Tin and Palm', 'Hand percussion', {
    36: drum('percussion-kit', 36, 'Box drum low', AMBER), 37: drum('percussion-kit', 75, 'Claves', TEAL), 38: drum('percussion-kit', 38, 'Box drum slap', ORANGE), 39: drum('percussion-kit', 76, 'Woodblock', TEAL),
    40: drum('percussion-kit', 62, 'Muted conga', ORANGE, { chokeGroup: 2 }), 41: drum('percussion-kit', 64, 'Low conga', AMBER), 42: drum('percussion-kit', 42, 'Short shaker', GREEN), 43: drum('percussion-kit', 63, 'Open conga', ORANGE, { chokeGroup: 2 }),
    44: drum('percussion-kit', 54, 'Tambourine', GREEN), 45: drum('percussion-kit', 61, 'Low bongo', AMBER), 46: drum('percussion-kit', 46, 'Long shaker', GREEN), 47: drum('percussion-kit', 60, 'High bongo', ORANGE),
    48: notes('kalimba', [67], 'Thumb piano G', 0.6, PINK), 49: notes('kalimba', [69], 'Thumb piano A', 0.6, PINK), 50: notes('kalimba', [72], 'Thumb piano C', 0.6, PINK), 51: notes('kalimba', [74], 'Thumb piano D', 0.6, PINK),
  }),
  kit('borrowed-van', 'Borrowed Van', 'Rock', {
    ...basics('rock-kit'),
    40: drum('percussion-kit', 56, 'Cowbell', TEAL), 43: notes('pick-bass', [28], 'Bass E', 0.6, BLUE), 44: notes('pick-bass', [31], 'Bass G', 0.6, BLUE), 45: notes('pick-bass', [33], 'Bass A', 0.6, BLUE),
    47: notes('drive-guitar', [40, 47, 52], 'Guitar E5', 1.2, PINK, { chokeGroup: 2 }), 48: notes('drive-guitar', [43, 50, 55], 'Guitar G5', 1.2, PINK, { chokeGroup: 2 }),
    50: notes('drive-guitar', [45, 52, 57], 'Guitar A5', 1.2, PINK, { chokeGroup: 2 }), 51: notes('muted-guitar', [40, 47], 'Muted E5', 0.12, PURPLE, { chokeGroup: 2 }),
  }),
];

/** Seconds a sound may ring on after its keys are let go. */
const RING = 2.4;

export async function renderPad({ on, keys, hold }: Partial<StarterPad> & Pick<StarterPad, 'on' | 'keys' | 'hold'>): Promise<AudioBuffer> {
  const def = instrumentById(on)!;
  const all = await render(hold + RING, (ctx) => def.create(ctx, defaultInstrumentParams(def), { bpm: 120, pads: [], getAudio: () => undefined }), keys.map((key) => [key, 0, hold, 1]));
  const sound = dropTwin(all);
  let end = 1;
  for (let c = 0; c < sound.numberOfChannels; c++) end = Math.max(end, sound.getChannelData(c).findLastIndex((v) => Math.abs(v) > 2e-4) + 1);
  return part(sound, sound.numberOfChannels, 0, end);
}
