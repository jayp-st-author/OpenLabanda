/** The beats made from packs-club.ts. How an arrangement is written down is in beats.ts. */
import type { BeatText } from './beats.ts';

const KICK = 36, RIM = 37, SNARE = 38, CLAP = 39, LOW = 41, HAT = 42, MID = 45, OPEN = 46, HIGH = 48, CRASH = 49, RIDE = 51, SHAKER = 70;
/** On top of the first bar of a section. */
const crash = { [CRASH]: '6--- ---- ---- ----' };
/** The last hit of a beat that ends on one. */
const end = { [KICK]: '9--- ---- ---- ----', [CRASH]: '6--- ---- ---- ----' };
/** The same bar of eighths on another note, the last one an octave up. */
const eighths = (low: string, high: string): string => `${low}/2! ${low}. ${low} ${low}. ${low} ${low}. ${low} ${high}.`;

export const clubTexts: BeatText[] = [
  {
    name: 'One More Stop', pack: 'Coat Still On', drive: 11.4,
    about: 'Kick and bass carry the verses. The build takes the kick away, and the hook gives it back with the piano.',
    chords: { am: 'E4 A4 C5', low: 'A3 C4 E4' },
    tracks: [
      ['Drums', 'house-kit', { db: -23, room: 0.04 }, {
        A: { loop: 'Off-beat hats' }, B: { loop: 'Before the drop' }, C: crash, Z: end,
        K: { [KICK]: '9--- 9--- 9--- 9---', [RIM]: '---- ---4 ---- --4-' },
        V: { [KICK]: '9--- 9--- 9--- 9---', [CLAP]: '---- 6--- ---- 6---', [HAT]: '4-6- 4-6- 4-6- 4-6-' },
        H: { [KICK]: '9--- 9--- 9--- 9---', [CLAP]: '---- 8--- ---- 8---', [OPEN]: '--7- --7- --7- --7-', [HAT]: '5--3 5--3 5--3 5-43', [RIDE]: '4--- 4--- 4--- 4---' },
        N: { [HAT]: '--5- --5- --5- --5-', [CLAP]: '---- 5--- ---- 5---' },
        F: { [KICK]: '9--- 9--- ---- ----', [CLAP]: '---- 8--- --6- 6-78', [HAT]: '--6- --6- ---- ----' },
        R: { [SNARE]: '3-3- 3-3- 4-4- 4-4-  5-5- 5-5- 6666 7788' },
      }],
      ['Congas', 'percussion-kit', { db: -20, pan: 0.35, room: 0.12 }, { A: { loop: 'Congas around the kick' } }],
      ['Bass', 'synth-bass', { db: -6 }, {
        A: { loop: 'Jumps the octave' },
        V: 'D2/3 D2/3 D2/2. -/8 | E2/3 E2/3 E2/2. -/8 | F1/3 F1/3 F1/2. -/8 | G1/3 G1/3 G1/2. -/4 B1/2 D2/2',
        Z: 'A1/8! -/8',
      }],
      ['Low end', 'sub-bass', { db: -6 }, { A: ['D2', 'E2', 'F1', 'G1'].map((n) => `-/2 ${n}/2. `.repeat(4)).join('| ') }],
      ['Piano', 'dance-piano', { db: -21, pan: -0.15, room: 0.15, dip: 3 }, {
        A: { loop: 'Piano pushes' }, V: 'Dm9/3 -/13 | Em7/3 -/13 | F/3 -/13 | G6/3 -/5 G6/3? -/5', L: 'Dm9/16? | Em7/16? | F/16? | G6/16?', Z: 'low/8! -/8',
      }],
      ['Organ stab', 'house-organ', { db: -19, pan: 0.3, room: 0.12, dip: 3 }, { A: { loop: 'Organ stab, one per beat' } }],
      ['Hook', 'saw-pluck', { db: -17, pan: 0.1, room: 0.25 }, {
        A: { loop: 'Hook that rises' },
        H: 'A4/3 D5/3 F5/2 -/2 E5/2 D5/2 A4/2 | B4/3 E5/3 G5/2 -/2 G5/2 E5/2 B4/2 | C5/3 F5/3 A5/2 -/2 G5/2 F5/2 C5/2 | D5/3 G5/3 B5/2 -/2 A5/2 G5/2 D5/2',
      }],
      ['Strings', 'synth-strings', { db: -21, pan: -0.3, room: 0.3, dip: 4 }, { A: { loop: 'High and held' }, Z: 'am/8 -/8' }],
    ],
    form: [
      ['Intro', 8, { Drums: 'K*7 F', Congas: '-4 A*2', Piano: '-4 V' }],
      ['Verse', 16, { Drums: 'V+C V*6 F V*7 F', Bass: 'V*4', Piano: '-8 V*2', Congas: '-8 A*4' }],
      ['Build', 8, { Drums: 'N*4 R*2', Piano: 'L*2', Strings: '-4 A', Hook: '-4 A/1-3 -' }],
      ['Hook', 16, { Drums: 'H+C H*6 F H+C H*6 F', Congas: 'A*8', Bass: 'A*4', 'Low end': 'A*4', Piano: 'A*4', Hook: 'A*2 H A', 'Organ stab': '-8 A*2', Strings: 'A*4' }],
      ['Verse 2', 8, { Drums: 'A+C A*6 F', Bass: 'V*2', 'Organ stab': 'A*2', Congas: 'A*4' }],
      ['Build 2', 4, { Drums: 'N*2 R', Piano: 'L', Strings: 'A' }],
      ['Hook 2', 16, { Drums: 'H+C H*6 F H+C H*6 F', Congas: 'A*8', Bass: 'A*4', 'Low end': 'A*4', Piano: 'A*4', Hook: 'H A H H', 'Organ stab': 'A*4', Strings: 'A*4' }],
      ['Outro', 8, { Drums: 'A+C A*2 A K*3 Z', Bass: 'V V/1-3 Z', Piano: 'V L/1-3 Z', Congas: 'A*3 -2', Strings: '-4 A/1-3 Z' }],
    ],
  },
  {
    name: 'Cloakroom Ticket', pack: 'Eyes Shut', drive: 13,
    about: 'Things arrive one at a time and leave the same way. The break is the only place with no kick, so say it there.',
    chords: { low: 'Eb3 Gb3 Bb3', cb: 'Eb3 Gb3 B3', ab: 'Eb3 Ab3 B3', bb: 'F3 Bb3 Db4' },
    tracks: [
      ['Drums', 'warehouse-kit', { db: -23, room: 0.04 }, {
        A: { loop: 'Kick and a loose rim' }, B: { loop: 'Ride opens up' }, C: crash, Z: end,
        K: { [KICK]: 'X--- X--- X--- X---' },
        V: { [KICK]: 'X--- X--- X--- X---', [HAT]: '--6- --6- --6- --64' },
        F: { [KICK]: 'X--- X--- ---- ----', [CLAP]: '---- 7--- 6--6 --68' },
        N: { [HAT]: '3-6- 3-6- 3-6- 3-6-', [RIM]: '---5 --4- -5-- 4---' },
        R: { [CLAP]: '3--- 3--- 3--- 3---  4-4- 4-4- 5-5- 6677' },
      }],
      ['Metal and wood', 'percussion-kit', { db: -20, pan: 0.4, room: 0.15 }, { A: { loop: 'Metal and wood' } }],
      ['Bass', 'sub-bass', { db: -3 }, {
        A: { loop: 'Rolls behind the kick' },
        V: '-/2 Eb1/2 -/2 Eb1/2 -/2 Eb1/2 -/2 Eb1/2! | -/2 Eb1/2 -/2 Eb1/2 -/2 Eb1/2 -/1 Gb1/1? F1/2!',
        R: 'B1/14 -/2 | Ab1/14 -/2 | Bb1/14 -/2 | Eb1/14 -/2',
      }],
      ['Squelch', 'acid-bass', { db: -12, pan: -0.2, room: 0.08, dip: 3 }, {
        A: { loop: 'Squelch that wanders' },
        H: 'Eb2/1! Eb3/1 Eb2/1? Bb2/1 -/1 Eb2/1 Gb2/1! Eb2/1? Db3/2 Eb2/1 Bb2/1? Eb2/1! Ab2/1 Gb2/1 F2/1 | Eb2/1! Eb3/1 Eb2/1? Db3/1 -/1 Eb2/1 Bb2/1! Eb2/1? F3/2 Eb3/1 Db3/1? Bb2/1! Ab2/1 Gb2/1 F2/1',
      }],
      ['Chord hit', 'rave-stab', { db: -20, pan: 0.25, room: 0.3, dip: 3 }, { A: { loop: 'Chord hit, moved up once' } }],
      ['Drone', 'dark-pad', { db: -20, room: 0.25, dip: 4 }, { A: { loop: 'Open drone' }, R: 'cb/16? | ab/16? | bb/16? | low/16?', Z: 'five/16?' }],
      ['Lead', 'hollow-lead', { db: -16, pan: -0.1, room: 0.3 }, {
        A: { loop: 'Three notes, out of step' },
        H: 'Bb4/6 Ab4/2 Gb4/8 | B4/6 Bb4/2 Gb4/8 | Ab4/6 Gb4/2 F4/8 | Eb4/12 -/4',
      }],
    ],
    form: [
      ['Intro', 16, { Drums: 'K*7 F V*7 F', 'Metal and wood': '-8 A*4', Drone: '-4 A*6' }],
      ['Verse', 16, { Drums: 'V+C V*6 F A*3 A/1 F', Bass: 'V*8', 'Metal and wood': '-8 A*4', 'Chord hit': '-8 A*4', Drone: 'A*4 -8' }],
      ['Hook', 16, { Drums: 'B+C B*6 F B+C B*6 F', Bass: 'A*8', Squelch: 'A*4 H*4', 'Metal and wood': 'A*8', 'Chord hit': 'A*8', Lead: '-8 A*4' }],
      ['Break', 8, { Drums: 'N*6 R', Bass: 'R -4', Drone: 'R*2', Lead: 'H*2' }],
      ['Verse 2', 8, { Drums: 'V+C V*6 F', Bass: 'V*4', Squelch: '-4 A*2', 'Metal and wood': 'A*4' }],
      ['Hook 2', 16, { Drums: 'B+C B*6 F B+C B*6 F', Bass: 'A*8', Squelch: 'H*8', 'Metal and wood': 'A*8', 'Chord hit': 'A*8', Lead: 'A*4 H*2', Drone: 'A*4 -8' }],
      ['Outro', 8, { Drums: 'V+C V*3 K*3 Z', Bass: 'V*3 -2', Drone: 'A*3 A/1 Z', 'Metal and wood': 'A*2 -4' }],
    ],
  },
  {
    name: 'Late for the Train', pack: 'Two Stairs at a Time', drive: 14.5,
    about: 'The drums sprint and you don\'t have to: sing at half their speed. The bridge lets everybody catch their breath.',
    chords: { cm: 'G3 C4 Eb4', d: 'F#3* A3 D4', bb: 'F3 Bb3 D4', low: 'G3 Bb3 D4' },
    tracks: [
      ['Drums', 'club-kit', { db: -19, room: 0.04 }, {
        A: { loop: 'Straight two-step' }, B: { loop: 'Chopped, all over the snare' }, C: crash, Z: end,
        V: { [KICK]: '9--- ---- --9- ----  9--- ---- --9- ----', [SNARE]: '---- 9--- ---- 9---  ---- 9--- ---- 9---', [HAT]: '5--- 5--- 5--- 5---  5--- 5--- 5--- 5-5-' },
        N: { [HAT]: '6-4- 6-4- 6-4- 6-4-', [RIM]: '---- 5--- ---- 5---' },
        F: { [KICK]: '9--- ---- ---- ----', [SNARE]: '---- 9-9- -7-7 8899' },
        S: { [KICK]: '9--- ---- ---- ----', [SNARE]: '---- 9--- ---- ----' },
        R: { [SNARE]: '3--- 3--- 3--- 3---  4-4- 4-4- 5-5- 6677' },
      }],
      ['Bongos', 'percussion-kit', { db: -21, pan: 0.4, room: 0.1 }, { A: { loop: 'Bongos running' } }],
      ['Bass', 'detuned-bass', { db: -9, dip: 2 }, {
        A: { loop: 'Growls and waits' },
        H: 'G1/4! -/2 G1/2 -/2 Bb1/2 G1/2 F1/2 | G1/6! -/2 G1/2 A1/2 Bb1/2 D2/2 | Eb2/4! -/2 Eb2/2 -/2 F2/2 Eb2/2 D2/2 | F1/6! -/2 F1/2 G1/2 A1/2 C2/2',
      }],
      ['Low end', 'sub-bass', { db: -7 }, {
        A: { loop: 'Only the bottom' }, R: 'C2/14 -/2 | Eb2/14 -/2 | Bb1/14 -/2 | D2/14 -/2', Z: 'G1/16',
      }],
      ['Keys', 'glass-piano', { db: -17, pan: -0.25, room: 0.35, dip: 3 }, { A: { loop: 'Chord and its echo' }, Z: 'Gm9/16?' }],
      ['Air', 'air-pad', { db: -21, pan: 0.15, room: 0.3, dip: 4 }, { A: { loop: 'Air above it' }, R: 'cm/16? | eb/16? | bb/16? | d/16?', Z: 'gm/16?' }],
      ['Lead', 'soft-lead', { db: -14, pan: 0.05, room: 0.35 }, {
        A: { loop: 'Half as fast as the drums' },
        H: 'D5/6 F5/2 D5/8 | C5/6 Bb4/2 A4/8 | Bb4/6 D5/2 G5/8 | F5/6 Eb5/2 C5/8',
      }],
      ['Runner', 'dart-pluck', { db: -20, pan: -0.4, room: 0.2, dip: 2 }, {
        A: 'G4/3 A4 Bb4 D5 Bb4/2 A4 | G4/3 A4 Bb4 D5 F5/2 D5 | G4/3 Bb4 D5 F5 D5/2 Bb4 | A4/3 C5 F5 C5 A4/2 C5',
      }],
    ],
    form: [
      ['Intro', 16, { Keys: 'A*4', Air: 'A*4', Drums: '-8 N*7 F', Bongos: '-8 A*4' }],
      ['Verse', 16, { Drums: 'V+C V*2 V/1 F V*3 V/1 F', 'Low end': 'A*4', Keys: 'A*2 -8', Air: '-8 A*2', Bongos: '-8 A*4' }],
      ['Build', 8, { Drums: 'N*6 R', Air: 'A*2', Lead: 'A/1-4 -4', Runner: '-4 A' }],
      ['Hook', 16, { Drums: 'A+C A*2 A/1 F A*3 A/1 F', Bass: 'A*2 H*2', 'Low end': 'A*4', Keys: 'A*4', Lead: 'A H A H', Runner: '-8 A*2', Bongos: 'A*8', Air: 'A*4' }],
      ['Verse 2', 16, { Drums: 'V+C V*2 V/1 F B*3 B/1 S', 'Low end': 'A*4', Bass: '-8 A*2', Keys: '-8 A*2', Runner: 'A -4 A -4', Bongos: 'A*8' }],
      ['Bridge', 16, { 'Low end': 'R*3 -4', Air: 'R*4', Lead: '-8 A/3-4 A/1-2 -4', Drums: '-8 N*6 R' }],
      ['Hook 2', 16, { Drums: 'B+C B*2 B/1 F A*3 A/1 F', Bass: 'H*4', 'Low end': 'A*4', Keys: 'A*4', Lead: 'H A H*2', Runner: 'A*4', Bongos: 'A*8', Air: 'A*4' }],
      ['Outro', 8, { Drums: 'V+C V S - S Z', 'Low end': 'A A/1-3 Z', Keys: 'A A/1-3 Z', Air: 'A A/1-3 Z' }],
    ],
  },
  {
    name: 'Full Tank', pack: 'Hands on the Wheel', drive: 14.7,
    about: 'The bass drives, the verses stay in the slow lane, and the bridge switches the engine off for a moment.',
    chords: { Db: 'Ab3 Db4 F4', Fm: 'Ab3 C4 F4', one: 'Bb3 Db4 F4 Bb4' },
    tracks: [
      ['Drums', 'club-kit', { db: -18, room: 0.12 }, {
        A: { loop: 'Big snare, plain kick' }, B: { loop: 'Toms down the hill' }, C: crash, Z: end,
        V: { [KICK]: '9--- ---- 9--- ----  9--- ---- 9--- ----', [SNARE]: '---- 9--- ---- 9---  ---- 9--- ---- 9---', [HAT]: '5--- 5--- 5--- 5---  5--- 5--- 5--- 5---' },
        P: { [KICK]: '9--- 9--- 9--- 9---', [HAT]: '6-4- 6-4- 6-4- 6-4-' },
        F: { [KICK]: '9--- ---- 9--- ----', [SNARE]: '---- X--- ---- --89', [HIGH]: '---- ---- 88-- ----', [MID]: '---- ---- --8- ----', [LOW]: '---- ---- ---- 88--' },
        S: { [KICK]: '9--- ---- ---- ----', [SNARE]: '---- X--- ---- ----' },
      }],
      ['Tambourine', 'percussion-kit', { db: -16, pan: 0.35, room: 0.1 }, { A: { loop: 'Tambourine in eighths' } }],
      ['Bass', 'synth-bass', { db: -6 }, {
        A: { loop: 'Eighths, never stops' },
        V: 'Bb1/2! Bb1. -/4 Bb1/2 Bb1. -/4 | Gb1/2! Gb1. -/4 Gb1/2 Gb1. -/4 | Ab1/2! Ab1. -/4 Ab1/2 Ab1. -/4 | Eb2/2! Eb2. -/4 F2/2 F2. -/4',
        P: [['Gb1', 'Gb2'], ['Ab1', 'Ab2'], ['Bb1', 'Bb2'], ['F1', 'F2']].map(([a, b]) => eighths(a!, b!)).join(' | '),
        R: 'Gb1/16 | Db2/16 | Ab1/16 | F1/12 -/4',
        Z: 'Bb1/16!',
      }],
      ['Sequence', 'saw-pluck', { db: -20, pan: -0.35, room: 0.2, dip: 3 }, { A: { loop: 'Up and over' } }],
      ['Wide saws', 'bright-pad', { db: -21, pan: 0.1, room: 0.2, dip: 4 }, { A: { loop: 'Wide saws' }, P: 'Gb/16? | Ab/16? | Bbm/16 | Fsus/8 Fm/8', R: 'Gb/16? | Db/16? | Ab/16? | Fm/12? -/4', Z: 'one/16?' }],
      ['Brass', 'synth-brass', { db: -19, pan: 0.2, room: 0.2, dip: 2 }, {
        A: { loop: 'Fanfare on the push' }, P: '-/16 | -/16 | Bbm/6! Bbm/2. -/8 | Fsus/6! Fsus/2 Fm/8!',
      }],
      ['Lead', 'stacked-lead', { db: -16, pan: -0.05, room: 0.3 }, {
        A: { loop: 'Long notes, late turns' },
        H: 'Db5/6 Eb5/2 F5/8 | Gb5/6 F5/2 Db5/8 | Eb5/6 F5/2 Ab5/8 | Gb5/4 F5/4 C5/8',
        R: 'Bb4/12 Db5/4 | Ab4/12 -/4 | C5/12 Eb5/4 | C5/10 -/6',
        Z: 'Bb4/16',
      }],
    ],
    form: [
      ['Intro', 8, { Sequence: 'A*2', 'Wide saws': '-4 A', Bass: '-4 V', Drums: '-6 P F' }],
      ['Verse', 12, { Drums: 'V+C V*2 V/1 F V V/1 S', Bass: 'V*3', 'Wide saws': '-4 A*2', Tambourine: '-8 A*4' }],
      ['Lift', 4, { Drums: 'P*3 F', Bass: 'P', 'Wide saws': 'P', Tambourine: 'A*4' }],
      ['Hook', 8, { Drums: 'A+C A*2 A/1 F', Tambourine: 'A*8', Bass: 'A*2', Sequence: 'A*2', 'Wide saws': 'A*2', Lead: 'A H' }],
      ['Verse 2', 8, { Drums: 'V+C V A A/1 S', Bass: 'V A', Sequence: 'A*2', Tambourine: 'A*8' }],
      ['Lift 2', 4, { Drums: 'P*2 B', Bass: 'P', 'Wide saws': 'P', Brass: 'P', Tambourine: 'A*4' }],
      ['Hook 2', 8, { Drums: 'A+C A*2 B', Tambourine: 'A*8', Bass: 'A*2', Sequence: 'A*2', 'Wide saws': 'A*2', Brass: 'A*2', Lead: 'H A' }],
      ['Bridge', 4, { Bass: 'R', 'Wide saws': 'R', Lead: 'R', Drums: '-3 F' }],
      ['Hook 3', 8, { Drums: 'A+C A B A/1 F', Tambourine: 'A*8', Bass: 'A*2', Sequence: 'A*2', 'Wide saws': 'A*2', Brass: 'A*2', Lead: 'A H' }],
      ['Outro', 4, { Drums: 'V S Z', Bass: 'V/1-3 Z', Sequence: 'A/1-3 -', 'Wide saws': 'A/1-3 Z', Lead: '-3 Z' }],
    ],
  },
  {
    name: 'Ceiling Fan', pack: 'Lying Down', drive: 15.2,
    about: 'Slow and nearly empty. The one dark chord is kept for the bridge.',
    chords: { em: 'E4 G4 B4', Em9: 'D3 G3 B3 F#4', one: 'D3 A3 D4 F#4' },
    tracks: [
      ['Drums', 'brushed-kit', { db: -10, room: 0.2 }, {
        A: { loop: 'Slow half-time' }, B: { loop: 'Heartbeat, brushed' },
        H: { [KICK]: '7--- ---- ---- --4-  7--- --4- ---- ----', [SNARE]: '---- ---- 6--- ----  ---- ---- 6--- ---3', [HAT]: '4-2- 3-2- 4-2- 3-2-  4-2- 3-2- 4-2- 3-2-', [SHAKER]: '3-2- 3-2- 3-2- 3-2-  3-2- 3-2- 3-2- 3-2-' },
        F: { [KICK]: '7--- ---- ---- ----', [SNARE]: '---- ---- 5--- --34', [LOW]: '---- ---- ---- 5---' },
      }],
      ['Shakers', 'percussion-kit', { db: -20, pan: 0.35, room: 0.3 }, { A: { loop: 'Shakers like breath' } }],
      ['Bass', 'sub-bass', { db: -4 }, {
        A: { loop: 'One note a bar' },
        H: 'D2/8 -/2 A1/2 D2/4 | G1/8 -/2 D2/2 G1/4 | B1/8 -/2 F#2/2 B1/4 | A1/8 -/2 E2/2 A1/4',
        R: 'E2/14? -/2 | G1/14? -/2 | G1/14? -/2 | A1/10? -/6',
        Z: 'D2/16?',
      }],
      ['Piano', 'felt-piano', { db: -12, pan: -0.15, room: 0.35, dip: 2 }, {
        A: { loop: 'Drops of piano' },
        H: 'D9/6 A4/2 E5/8 | G/6 B4/2 D5/8 | Bm/6 A4/2 F#5/8 | A/6 E4/2 A4/8',
        R: 'Em9/14? -/2 | G/14? -/2 | gm/14? -/2 | A/10? -/6',
        Z: 'one/16?',
      }],
      ['Warm pad', 'warm-pad', { db: -18, pan: 0.1, room: 0.2, dip: 4 }, { A: { loop: 'Swells every bar' }, R: 'Em9/16? | G/16? | gm/16? | A/12? -/4', Z: 'one/16?' }],
      ['Strings', 'string-ensemble', { db: -21, pan: 0.25, room: 0.3, dip: 4 }, { A: 'd/16? | g/16? | b/16? | a/16?', R: 'em/16? | g/16? | Bb3*+D4+G4/16? | a/12? -/4', Z: 'd/16?' }],
      ['Music box', 'music-box', { db: -15, pan: -0.35, room: 0.45 }, {
        A: { loop: 'Music box, half remembered' }, H: 'A5/4 F#5/4 E5/8? | B4/4 D5/4 F#5/8? | F#5/4 E5/4 D5/8? | C#5/4 E5/4 A4/8?', Z: 'D5/16?',
      }],
      ['Choir', 'whisper-choir', { db: -22, room: 0.4, dip: 3 }, { A: 'd/16? | g/16? | b/16? | a/16?' }],
    ],
    form: [
      ['Intro', 4, { Piano: 'A', 'Warm pad': '-2 A/3-4', Shakers: '-2 A' }],
      ['Verse', 8, { Drums: 'B*3 B/1 F', Bass: 'A*2', Piano: 'A*2', 'Warm pad': '-4 A' }],
      ['Hook', 8, { Drums: 'A*3 A/1 F', Shakers: 'A*4', Bass: 'H*2', Piano: 'H*2', 'Warm pad': 'A*2', 'Music box': 'A H', Strings: '-4 A' }],
      ['Verse 2', 8, { Drums: 'B*2 A A/1 -', Bass: 'A*2', 'Warm pad': 'A*2', Piano: '-4 A', 'Music box': 'A/1-2 -6', Shakers: 'A*4' }],
      ['Bridge', 4, { Bass: 'R', Piano: 'R', 'Warm pad': 'R', Strings: 'R', Drums: '-3 F' }],
      ['Hook 2', 8, { Drums: 'H*3 H/1 F', Shakers: 'A*4', Bass: 'H*2', Piano: 'H*2', 'Warm pad': 'A*2', 'Music box': 'H A', Strings: 'A*2', Choir: 'A*2' }],
      ['Outro', 4, { Drums: 'B -2', Bass: 'A/1-3 Z', Piano: 'A/1-3 Z', 'Warm pad': 'A/1-3 Z', Strings: '-3 Z', 'Music box': 'A/1-2 - Z' }],
    ],
  },
];
