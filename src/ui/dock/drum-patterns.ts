/** Ready-made drum patterns, written for this app, and how they become notes in any song. */
import type { Note, Project } from '../../model/types.ts';
import { sortNotes } from '../../model/ops.ts';
import { stepCount, stepGrid, stepStart, type StepKind } from './patterns.ts';

export const PATTERN_STYLES = ['Hip-hop', 'Electronic', 'Pop and rock', 'Funk and soul', 'Caribbean and Latin', 'African', 'Other meters'] as const;

export interface DrumPattern {
  name: string;
  style: (typeof PATTERN_STYLES)[number];
  /** Where it feels at home. A song that is still new takes it over; any other keeps its own. */
  bpm: number;
  meter: [number, number];
  bars: 1 | 2;
  steps: StepKind;
  swing: number;
  /** It means nothing with a part of its bar cut off, so it is only offered in its own meter. */
  whole: boolean;
  /** For each drum a character per step: `-` is silence, 1 to 9 are tenths of the full level, X is the full level. */
  hits: Record<number, string>;
}

const KICK = 36, RIM = 37, SNARE = 38, CLAP = 39, LOW = 41, HAT = 42, PEDAL = 44, MID = 45, OPEN = 46, HIGH = 48, RIDE = 51, TAMBOURINE = 54, BELL = 56, SHAKER = 70, CLAVES = 75;

type More = Partial<Pick<DrumPattern, 'meter' | 'bars' | 'steps' | 'swing' | 'whole'>>;
const make = (style: DrumPattern['style']) => (name: string, bpm: number, more: More, hits: Record<number, string>): DrumPattern => (
  { name, style, bpm, meter: [4, 4], bars: 1, steps: '16', swing: 0, whole: false, ...more, hits }
);
const hiphop = make('Hip-hop');
const electronic = make('Electronic');
const rock = make('Pop and rock');
const soul = make('Funk and soul');
const latin = make('Caribbean and Latin');
const african = make('African');
const other = make('Other meters');

export const drumPatterns: DrumPattern[] = [
  hiphop('Hip-hop', 92, { bars: 2 }, {
    [KICK]: '9--- --6- -8-- ----  9--- --6- -8-7 ----',
    [SNARE]: '---- 9--- ---2 9---  ---- 9--2 ---- 9-3-',
    [HAT]: '8-5- 8-5- 8-5- 8-53  8-5- 8-5- 8-5- 8---',
    [OPEN]: '---- ---- ---- ----  ---- ---- ---- --6-',
  }),
  hiphop('Boom bap', 88, { bars: 2, swing: 0.55 }, {
    [KICK]: '9--4 ---- --8- ----  9--4 ---7 --8- ----',
    [SNARE]: '---- 9--2 ---- 9---  ---- 9--2 -3-- 9--3',
    [HAT]: '8-5- 8-5- 8-5- 8-5-  8-5- 8-53 8-5- 8-5-',
  }),
  hiphop('Trap', 140, { bars: 2, steps: '32', whole: true }, {
    [KICK]: 'X------- ----7--- ----8--- --------  X------- ------8- ----7--- ----6---',
    [SNARE]: '-------- -------- 9------- --------  -------- -------- 9------- ------3-',
    [CLAP]: '-------- -------- 7------- --------  -------- -------- 7------- --------',
    [HAT]: '8---5--- 7---5--- 8---5--- 7-5-7-5-  8---5--- 7-5-7--- 8---5--- 23456789',
  }),
  hiphop('Lo-fi', 76, { bars: 2, swing: 0.6 }, {
    [KICK]: '8--- ---5 --7- ----  8--- ---- -57- --4-',
    [RIM]: '---- 7--- ---- 7---  ---- 7--2 ---- 7---',
    [HAT]: '6-4- 6-4- 6-4- 6-42  6-4- 6-4- 6-4- 6---',
    [OPEN]: '---- ---- ---- ----  ---- ---- ---- --4-',
  }),

  electronic('House', 124, {}, {
    [KICK]: '9--- 9--- 9--- 9---',
    [CLAP]: '---- 8--- ---- 8---',
    [HAT]: '5--3 5--3 5--3 5-43',
    [OPEN]: '--7- --7- --7- --7-',
  }),
  electronic('Techno', 134, { bars: 2 }, {
    [KICK]: 'X--- X--- X--- X---  X--- X--- X--- X---',
    [RIM]: '---5 --4- -5-- 4---  ---5 --4- -5-- 4-3-',
    [CLAP]: '---- ---- ---- ----  ---- 6--- ---- 6---',
    [HAT]: '3-7- 3-7- 3-7- 3-7-  3-7- 3-7- 3-7- 3-75',
  }),
  electronic('Drum & bass', 174, { bars: 2 }, {
    [KICK]: '9--- ---- --9- ----  9--- ---- --9- ----',
    [SNARE]: '---- 9--2 -2-- 9---  ---- 9--2 -3-- 9--3',
    [HAT]: '7-5- 7-5- 7-5- 7-5-  7-5- 7-5- 7-5- 7-5-',
    [RIDE]: '---- ---- ---- ----  5--- ---- 5--- ----',
  }),
  electronic('UK garage', 132, { bars: 2, swing: 0.6 }, {
    [KICK]: '9--- ---- --8- ----  9--- ---5 --8- ----',
    [SNARE]: '---- 9--- ---- 9---  ---- 9--- ---- 9---',
    [RIM]: '---4 ---- -4-- --3-  ---4 ---- -5-- ---4',
    [HAT]: '--7- -47- --7- -4--  --7- -47- --7- -47-',
    [OPEN]: '---- ---- ---- --6-  ---- ---- ---- ----',
  }),
  electronic('Dubstep', 140, { bars: 2, whole: true }, {
    [KICK]: '9--- ---- ---- --6-  9--- --8- ---- ----',
    [SNARE]: '---- ---- X--- ----  ---- ---- X--- ---3',
    [HAT]: '7--5 --6- 7--5 --6-  7--5 --6- 7--5 6-5-',
  }),

  rock('Pop', 112, { bars: 2 }, {
    [KICK]: '9--- ---- 9-7- ----  9--- ---6 9-7- ----',
    [SNARE]: '---- 9--- ---- 9---  ---- 9--- ---- 9---',
    [CLAP]: '---- 5--- ---- 5---  ---- 5--- ---- 5---',
    [HAT]: '8-5- 8-5- 8-5- 8-5-  8-5- 8-5- 8-5- 8-5-',
  }),
  rock('Straight rock', 120, { bars: 2 }, {
    [KICK]: '9--- ---- 9-8- ----  9--- --7- 9--- ----',
    [SNARE]: '---- X--- ---- X---  ---- X--- ---- X---',
    [HAT]: '9-6- 9-6- 9-6- 9-6-  9-6- 9-6- 9-6- 9---',
    [OPEN]: '---- ---- ---- ----  ---- ---- ---- --7-',
  }),
  rock('Half-time rock', 142, { bars: 2, whole: true }, {
    [KICK]: 'X--- --7- ---- --7-  X--- ---- --8- ----',
    [SNARE]: '---- ---- X--- ----  ---- ---- X--- ----',
    [RIDE]: '8--- 6--- 8--- 6---  8--- 6--- 8--- 6-5-',
  }),
  rock('Punk', 184, {}, {
    [KICK]: '9--- 9--- 9--- 9---',
    [SNARE]: '--9- --9- --9- --X-',
    [HAT]: '9--- 8--- 9--- 8---',
  }),

  soul('Funk', 102, { bars: 2 }, {
    [KICK]: '9--7 ---- --8- ----  9--- ---6 --8- -5--',
    [SNARE]: '---- 9--2 -2-- 9--2  ---- 9-2- -3-2 9---',
    [HAT]: '8465 8465 8465 8465  8465 8465 8465 84--',
    [OPEN]: '---- ---- ---- ----  ---- ---- ---- --6-',
  }),
  soul('Disco', 118, {}, {
    [KICK]: '9--- 9--- 9--- 9---',
    [SNARE]: '---- 8--- ---- 8---',
    [HAT]: '6--4 6--4 6--4 6--4',
    [OPEN]: '--8- --8- --8- --8-',
    [TAMBOURINE]: '---- 6--- ---- 6---',
  }),
  soul('R&B', 72, { bars: 2, swing: 0.35 }, {
    [KICK]: '9--- ---6 --8- ----  9--- ---- -6-8 ----',
    [SNARE]: '---- 8--- ---- 8---  ---- 8--- ---- 8--2',
    [RIM]: '---- ---- -3-- ----  ---3 ---- ---- ----',
    [HAT]: '7-4- 7-43 7-4- 7-4-  7-4- 7-4- 7343 7-4-',
  }),
  soul('Motown', 126, { bars: 2 }, {
    [KICK]: '9--- --7- 9--- --7-  9--- --7- 9-6- --7-',
    [SNARE]: '8--- 9--- 8--- 9---  8--- 9--- 8--- 9-5-',
    [HAT]: '6-4- 6-4- 6-4- 6-4-  6-4- 6-4- 6-4- 6-4-',
    [TAMBOURINE]: '--5- 8-5- --5- 8-5-  --5- 8-5- --5- 8-5-',
  }),

  latin('Reggae', 76, { bars: 2, swing: 0.5, whole: true }, {
    [KICK]: '---- ---- 9--- ----  ---- ---- 9--- ----',
    [RIM]: '---- ---- 9--- ----  ---2 ---- 9--- -3--',
    [HAT]: '7-5- 7-5- 7-5- 7-53  7-5- 7-5- 7-5- 7---',
    [OPEN]: '---- ---- ---- ----  ---- ---- ---- --5-',
  }),
  latin('Reggaeton', 94, { whole: true }, {
    [KICK]: '9--- 9--- 9--- 9---',
    [SNARE]: '---8 --8- ---8 --8-',
    [HAT]: '6-4- 6-4- 6-4- 6-4-',
  }),
  latin('Dembow', 116, { bars: 2, whole: true }, {
    [KICK]: '9--- ---- 9--- ----  9--- ---- 9--- --6-',
    [SNARE]: '---8 ---- ---8 ----  ---8 ---- ---8 ----',
    [RIM]: '---- --8- ---- --8-  ---- --8- ---- 6-86',
    [SHAKER]: '6353 6353 6353 6353  6353 6353 6353 6353',
  }),
  latin('Cumbia', 92, { whole: true }, {
    [KICK]: '9--- ---- 9--- ----',
    [LOW]: '---- --7- ---- --8-',
    [RIM]: '---- 6--- ---- 6---',
    [BELL]: '7--- 5--- 7--- 5---',
    [SHAKER]: '8-56 8-56 8-56 8-56',
  }),
  latin('Salsa', 184, { bars: 2, whole: true }, {
    [CLAVES]: '9--- --8- ---- 9---  ---- 8--- 9--- ----',
    [KICK]: '---- --7- ---- ----  ---- --7- ---- ----',
    [BELL]: '8--- 6-5- 8--- 6-5-  8--- 6-5- 8--- 6-5-',
    [HIGH]: '---- 6--- ---- ----  ---- 6--- ---- ----',
    [MID]: '---- ---- ---- 7-8-  ---- ---- ---- 7-8-',
  }),
  latin('Bossa nova', 132, { bars: 2, whole: true }, {
    [KICK]: '7--- --5- 7--- --5-  7--- --5- 7--- --5-',
    [RIM]: '8--- --7- ---- 8---  ---- 7--- --8- ----',
    [PEDAL]: '---- 5--- ---- 5---  ---- 5--- ---- 5---',
    [HAT]: '5-3- 5-3- 5-3- 5-3-  5-3- 5-3- 5-3- 5-3-',
  }),

  african('Afrobeat', 108, { bars: 2, whole: true }, {
    [KICK]: '8--- --6- --8- ----  8-6- ---- --8- -6--',
    [SNARE]: '---- -3-- 7--3 --7-  ---- -3-- 7--- 3-7-',
    [HAT]: '7-5- 7-5- 7-5- 7---  7-5- 7-5- 7-5- 7-53',
    [OPEN]: '---- ---- ---- --6-  ---- ---- ---- ----',
    [SHAKER]: '5353 5353 5353 5353  5353 5353 5353 5353',
  }),
  african('Amapiano', 112, { bars: 2, whole: true }, {
    [KICK]: '7--- 7--- 7--- 7---  7--- 7--- 7--- 7---',
    [LOW]: '---9 --8- ---7 -8--  ---9 --8- -7-- 8-6-',
    [RIM]: '--5- ---6 --5- ----  --5- ---6 ---- 5---',
    [SHAKER]: '5374 5374 5374 5374  5374 5374 5374 5375',
  }),

  other('Waltz', 126, { meter: [3, 4], bars: 2, whole: true }, {
    [KICK]: '8--- ---- ----  8--- ---- --4-',
    [SNARE]: '---- 4--- 5---  ---- 4--- 5---',
    [RIDE]: '7--- 5--- 5-4-  7--- 5-4- 5---',
  }),
  other('Slow six-eight', 90, { meter: [6, 8] }, {
    [KICK]: '9----- ----6-',
    [SNARE]: '------ 9-----',
    [HAT]: '8-5-5- 7-5-5-',
  }),
];

/** 6/8, 9/8 and 12/8 count in threes, so nothing made for quarter notes fits them, nor the other way round. */
const inThrees = ([beats, unit]: readonly [number, number]): boolean => unit >= 8 && beats % 3 === 0;

/** The patterns that make sense in a meter. In 5/4 or 7/8 those are the ones that can be cut, or go on, at the bar line. */
export const patternsFor = (meter: Project['timeSignature']): DrumPattern[] => drumPatterns.filter((d) => (
  d.meter[0] / d.meter[1] === meter[0] / meter[1] ? inThrees(d.meter) === inThrees(meter) : !d.whole && inThrees(d.meter) === inThrees(meter)
));

/** What a kit without a drum plays instead. */
const STAND_INS: Record<number, number> = {
  [RIM]: 75, [CLAP]: SNARE, [LOW]: 64, [PEDAL]: HAT, [MID]: 63, [HIGH]: 60, [RIDE]: TAMBOURINE, [SHAKER]: HAT,
};

/**
 * The pattern's notes, counted from its start. In another meter each bar is cut at its end, or goes on from its beginning.
 * `pads` are the notes the track has a drum for.
 */
export function drumNotes(d: DrumPattern, bar: number, bpm: number, pads: ReadonlySet<number>): Note[] {
  const g = stepGrid(0, d.bars, bar, bpm, d.steps, d.swing);
  const notes = new Map<string, Note>();
  for (const [drum, row] of Object.entries(d.hits)) {
    const levels = row.replaceAll(' ', '');
    const long = levels.length / d.bars;
    const pitch = [Number(drum), STAND_INS[Number(drum)]].find((p) => p !== undefined && pads.has(p));
    if (pitch === undefined) continue;
    for (let step = 0; step < stepCount(g); step++) {
      const level = levels[Math.floor(step / g.perBar) * long + (step % g.perBar) % long]!;
      const velocity = level === '-' ? 0 : level === 'X' ? 1 : Number(level) / 10;
      const key = `${pitch} ${step}`;
      if (velocity > (notes.get(key)?.velocity ?? 0)) notes.set(key, { start: stepStart(g, step), duration: g.stepLength, pitch, velocity });
    }
  }
  return sortNotes([...notes.values()]);
}
