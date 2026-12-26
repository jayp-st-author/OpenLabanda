/** The beats made from packs-beats.ts. How an arrangement is written down is in beats.ts. */
import type { BeatText } from './beats.ts';

const KICK = 36, RIM = 37, SNARE = 38, LOW = 41, HAT = 42, MID = 45, HIGH = 48, CRASH = 49;
/** On top of the first bar of a section. */
const crash = { [CRASH]: '6--- ---- ---- ----' };
/** The last hit of a beat that ends on one. */
const end = { [KICK]: '9--- ---- ---- ----', [CRASH]: '6--- ---- ---- ----' };

export const beatTexts: BeatText[] = [
  {
    name: 'Kettle\'s On', pack: 'Nodding Off', drive: 14.5,
    about: 'The piano leaves the verses to you and answers in the hooks. The bridge finds a warmer chord and gives it back.',
    chords: { Bb: 'F3 A3 Bb3 D4', C6: 'E3 G3 A3 C4', Am7: 'G3 A3 C4 E4', bb: 'Bb3 F4 D5', c: 'C4 G4 E5', am: 'C4 E4 A4' },
    tracks: [
      ['Drums', 'dusty-kit', { db: -17, room: 0.08 }, {
        A: { loop: 'Rim instead of snare' }, B: { loop: 'Kick drops out' }, C: crash,
        V: { [KICK]: '8--- ---- --7- ----  8--- ---5 ---- ----', [RIM]: '---- 7--- ---- 7---  ---- 7--- ---- 7--3', [HAT]: '5--- 4--- 5--- 4---  5--- 4--- 5--- 4-3-' },
        F: { [KICK]: '8--- ---- ---- ----', [SNARE]: '---- 6--- --4- 6-46', [HAT]: '5-3- 5-3- 5--- ----' },
        S: { [KICK]: '8--- ---- ---- ----', [HAT]: '5-3- 5--- ---- ----' },
      }],
      ['Shaker', 'percussion-kit', { db: -12, pan: 0.35, room: 0.1 }, { A: { loop: 'Shaker and a knock' } }],
      ['Bass', 'upright-bass', { db: -8 }, {
        A: { loop: 'Sinks a half step' },
        V: 'G1/10 -/6 | F1/10 -/2 A1/2? C2/2 | Eb2*/10 -/6 | D2/8 -/4 A1/2? C2/2',
        H: 'G1/4 -/2 Bb1/2 D2/4 F2/2 G2/2 | F2/4 -/2 C2/2 A1/4 C2/4 | Eb2*/4 -/2 G1/2 Bb1/4 D2/4 | D2/6 -/2 A1/2 C2/2 D2/2 F2/2',
        R: 'Bb1/8 -/2 F2/2 D2/4 | C2/8 -/2 G2/2 E2/4 | A1/8 -/2 E2/2 C2/4 | D2/10 -/6',
        Z: 'G1/12 -/4 | D2/16',
      }],
      ['Keys', 'tine-piano', { db: -14, pan: -0.2, room: 0.2, dip: 3 }, {
        A: { loop: 'Chords after the beat' },
        V: '-/2 Gm9/6? -/8 | -/2 Dm9/6? -/8 | -/2 Eb9/6? -/8 | Dm11/8? -/8',
        R: 'Bb/8 Bb/4? -/4 | C6/8 C6/4? -/4 | Am7/8 Am7/4? -/4 | Dm9/12 -/4',
        Z: 'Gm9/12? -/4 | Dm9/16?',
      }],
      ['Felt piano', 'felt-piano', { db: -13, pan: 0.15, room: 0.3 }, {
        A: { loop: 'Five notes and a wait' },
        H: 'D5/3 F5/1 D5/4 C5/2 A4/6 | C5/2 A4/2 F4/4 G4/2 A4/6 | G4/2 Bb4/2 D5/4 F5/2 D5/6 | E5/4 D5/2 C5/2 A4/4 -/4',
        V: '-/16 | -/8 C5/2? A4/2 F4/4 | -/16 | -/16',
      }],
      ['Guitar', 'nylon-guitar', { db: -17, pan: -0.45, room: 0.2, dip: 2 }, { A: { loop: 'Picked thumb and finger' } }],
      ['Strings', 'warm-strings', { db: -21, pan: 0.2, room: 0.3, dip: 4 }, {
        A: { loop: 'One line under it all' }, R: 'bb/16? | c/16? | am/16? | dm/16?', Z: 'gm/16? | dm/16?',
      }],
    ],
    form: [
      ['Intro', 4, { Keys: 'A', 'Felt piano': '-2 A/3-4', Shaker: '-2 A' }],
      ['Verse', 8, { Drums: 'V+C V*2 V/1 F', Bass: 'V V', Keys: 'V V', Shaker: '-4 A*2' }],
      ['Hook', 8, { Drums: 'A+C A*2 A/1 S', Shaker: 'A*4', Bass: 'A H', Keys: 'A*2', 'Felt piano': 'A H', Strings: 'A*2' }],
      ['Verse 2', 8, { Drums: 'V+C V A A/1 F', Bass: 'V A', Keys: 'V*2', Guitar: '-4 A', 'Felt piano': 'V -4', Shaker: 'A*3 A/1 -' }],
      ['Hook 2', 8, { Drums: 'B+C B*2 B/1 F', Shaker: 'A*4', Bass: 'H A', Keys: 'A*2', 'Felt piano': 'H A', Guitar: 'A*2', Strings: 'A*2' }],
      ['Bridge', 4, { Bass: 'R', Keys: 'R', Strings: 'R', Drums: '-3 F' }],
      ['Hook 3', 8, { Drums: 'B+C A B B/1 S', Shaker: 'A*4', Bass: 'H*2', Keys: 'A*2', 'Felt piano': 'A H', Guitar: 'A*2', Strings: 'A R/1-2 A/3-4' }],
      ['Outro', 4, { Bass: 'A/1-2 Z', Keys: 'A/1-2 Z', 'Felt piano': 'A/1-2 -2', Shaker: 'A -2', Strings: '-2 Z' }],
    ],
  },
  {
    name: 'Change for the Bus', pack: 'Chin Up', drive: 14,
    about: 'Stabs on one and three, nothing on top of you. Flute and horns only turn up for the hook.',
    chords: { am: 'E3 A3 C4', cm: 'E3 G3 C4', bm: 'D#3* A3 B3' },
    tracks: [
      ['Drums', 'boom-kit', { db: -17, room: 0.06 }, {
        A: { loop: 'Kick skips to three' }, B: { loop: 'Open hat on the turn' }, C: crash,
        V: { [KICK]: '9--4 ---- -78- ----  9--- ---7 --8- --5-', [SNARE]: '---- 9--- ---- 9---  ---- 9--- -3-- 9---', [HAT]: '7-4- 7-4- 7-4- 7-4-  7-4- 7-4- 7-4- 7---' },
        F: { [KICK]: '9--4 ---- --8- ----', [SNARE]: '---- 9--3 -5-7 8-99', [HAT]: '8-5- 8-5- ---- ----' },
        S: { [KICK]: '9--- ---- ---- ----', [SNARE]: '---- 9--- ---- ----', [HAT]: '8-5- 8--- ---- ----' },
      }],
      ['Tambourine', 'percussion-kit', { db: -17, pan: 0.4, room: 0.08 }, { A: { loop: 'Tambourine with the snare' } }],
      ['Bass', 'electric-bass', { db: -9 }, {
        A: { loop: 'Holds, then climbs' },
        V: 'E1/6 -/1 E1/1? G1/4 -/4 | E1/6 -/2 D2/2? E2/2 -/4 | C2/6 -/10 | A1/6 -/2 B1/6 -/2',
        R: 'A1/8 C2/4 A1/4 | E1/8 G1/4 E1/4 | C2/8 G1/4 C2/4 | B1/10 -/6',
        Z: 'C2/8 B1/8 | E1/16',
      }],
      ['Low end', 'sub-bass', { db: -9 }, { A: 'E1/14 -/2 | E1/14 -/2 | C2/14 -/2 | A1/8 B1/6 -/2' }],
      ['Keys', 'reed-piano', { db: -14, pan: -0.25, room: 0.12, dip: 3 }, {
        A: { loop: 'Short stabs' },
        V: 'Em7/3 -/13 | -/8 Em7/2? -/6 | Cmaj7/3 -/13 | Am7/3 -/5 B7/3? -/5',
        R: 'Am7/12? -/4 | Em7/12? -/4 | Cmaj7/12? -/4 | B7/10? -/6',
        Z: 'Cmaj7/6 -/2 B7/6 -/2 | Em7/16',
      }],
      ['Horns', 'brass-section', { db: -18, pan: 0.25, room: 0.2, dip: 2 }, { A: { loop: 'Answers on the last beat' }, H: 'horns/2! horns/1? -/9 horns/2! horns/1? -/1 | -/16 | hornc/2! hornc/1? -/9 hornc/2! hornc/1? -/1 | -/8 hornb/6! -/2' }],
      ['Flute', 'flute', { db: -15, pan: 0.1, room: 0.3 }, {
        A: { loop: 'Flute comes in late' },
        H: 'E5/3 D5/1 B4/4 G4/2 A4/2 B4/4 | D5/3 B4/1 A4/4 -/8 | E5/3 G5/1 E5/4 D5/2 C5/2 B4/4 | C5/4 A4/4 D#5*/4 F#5/4',
      }],
      ['Plucked strings', 'pizzicato', { db: -17, pan: -0.4, room: 0.2, dip: 2 }, { A: { loop: 'Plucked figure' } }],
      ['Strings', 'low-strings', { db: -21, pan: 0.2, room: 0.25, dip: 3 }, { R: 'am/16? | e5/16? | cm/16? | bm/12? -/4' }],
    ],
    form: [
      ['Intro', 4, { Keys: 'A', 'Plucked strings': 'A', Drums: '-3 F' }],
      ['Verse', 16, { Drums: 'V+C V*2 V/1 F A*3 A/1 S', Bass: 'V*2 A V', Keys: 'V*2 A V', Tambourine: '-8 A*4' }],
      ['Hook', 8, { Drums: 'B+C B*2 B/1 F', Bass: 'A*2', 'Low end': 'A*2', Keys: 'A*2', Horns: 'A H', Flute: 'A H', Tambourine: 'A*4' }],
      ['Verse 2', 12, { Drums: 'A+C A V V/1 F V V/1 S', Bass: 'V A V', Keys: 'V*3', 'Plucked strings': '-4 A -4', Tambourine: '-4 A*4' }],
      ['Hook 2', 8, { Drums: 'B+C B A A/1 F', Bass: 'A*2', 'Low end': 'A*2', Keys: 'A*2', Horns: 'H*2', Flute: 'H A', Tambourine: 'A*4' }],
      ['Bridge', 4, { Bass: 'R', Keys: 'R', Strings: 'R', Tambourine: 'A A/1 -' }],
      ['Hook 3', 8, { Drums: 'B+C A B B/1 F', Bass: 'A*2', 'Low end': 'A*2', Keys: 'A*2', Horns: 'H A', Flute: 'H*2', 'Plucked strings': 'A*2', Tambourine: 'A*4' }],
      ['Outro', 4, { Drums: 'V S -', Bass: 'V/1-2 Z', Keys: 'V/1-2 Z', 'Plucked strings': 'A/1-2 -2' }],
    ],
  },
  {
    name: 'Nobody Texted Back', pack: 'Shoulder Lean', drive: 13.5,
    about: 'Verses are the long bass, a bell every other bar and a lot of air. The bridge climbs a step and comes home angry.',
    chords: { e: 'G#3 B3 E4' },
    tracks: [
      ['Drums', 'trap-kit', { db: -21, room: 0.05 }, {
        A: { loop: 'Hats that roll' }, B: { loop: 'Snare on three, room around it' }, C: crash,
        V: { [KICK]: 'X--- ---- ---- --7-  ---- 8--- ---- ----', [SNARE]: '---- ---- 9--- ----  ---- ---- 9--- ----', [HAT]: '7--- 5--- 7--- 5---  7--- 5--- 7--- 5-55' },
        F: { [KICK]: 'X--- ---- ---- ----', [SNARE]: '---- ---- 9--- 5-79', [HAT]: '8-5- 8-5- 8555 ----' },
        S: { [KICK]: 'X--- ---- ---- ----', [HAT]: '8-5- 8--- ---- ----' },
        H: { [RIM]: '---- ---- 7--- ----  ---- ---- 7--- --4-', [HAT]: '9--- 7--- 9--- 7---  9--- 7--- 9--- 7-77' },
      }],
      ['Woodblock', 'percussion-kit', { db: -16, pan: 0.4, room: 0.15 }, { A: { loop: 'Woodblock triplet feel' } }],
      ['Bass', 'boom-bass', { db: -5 }, {
        A: { loop: 'Long and tuned' },
        V: 'F#1/14! -/2 | D2/14! -/2 | B1/14! -/2 | C#2/10! -/6',
        H: 'F#1/6! -/2 F#1/3 F#1/3 A1/2 | D2/6! -/2 D2/3 D2/3 C#2/2 | B1/6! -/2 B1/3 B1/3 D2/2 | C#2/6! -/2 C#2/3 E2/3 C#2/2',
        R: 'D2/14 -/2 | E2/14 -/2 | C#2/14 -/2 | F#1/14 -/2',
        Z: 'F#1/16!',
      }],
      ['Choir', 'choir-ooh', { db: -20, pan: -0.15, room: 0.35, dip: 4 }, { A: { loop: 'Choir far back' }, R: 'd/16? | e/16? | csm/16? | fsm/16?', Z: 'fsm/16?' }],
      ['Bell', 'glass-bell', { db: -17, pan: 0.2, room: 0.35 }, {
        A: { loop: 'Bell over nothing' }, V: 'C#5/3 A4/3 F#4/2 -/8 | -/16 | D5/3 B4/3 F#4/2 -/8 | -/16', Z: 'F#4/16',
      }],
      ['Pluck', 'soft-pluck', { db: -18, pan: -0.4, room: 0.2, dip: 2 }, { A: { loop: 'Plucks in threes' } }],
      ['Low strings', 'string-ensemble', { db: -20, pan: 0.25, room: 0.2, dip: 3 }, { A: { loop: 'Low pulse' }, R: 'd/16? | e/16? | csm/16? | fsm/8 -/8' }],
      ['Lead', 'hollow-lead', { db: -15, pan: 0.05, room: 0.3 }, { A: 'F#4/6 E4/2 C#4/8 | D4/6 F#4/2 A4/8 | B4/6 A4/2 F#4/8 | G#4/6 E4/2 C#4/8' }],
    ],
    form: [
      ['Intro', 8, { Choir: 'A*2', Bell: '-4 A', Drums: '-4 H H/1 F' }],
      ['Verse', 16, { Drums: 'V+C V*2 V/1 F V*3 V/1 S', Bass: 'V*4', Bell: 'V -4 V -4', Choir: '-8 A*2' }],
      ['Hook', 16, { Drums: 'A+C A*2 A/1 F A*3 A/1 F', Woodblock: 'A*8', Bass: 'A*2 H*2', Bell: 'A*4', Pluck: '-8 A*2', 'Low strings': 'A*4', Choir: 'A*4' }],
      ['Verse 2', 16, { Drums: 'B+C B*2 B/1 F V*3 V/1 S', Bass: 'V*2 A V', Pluck: 'A -4 A -4', Bell: '-4 V -4 V', Woodblock: '-8 A*4' }],
      ['Bridge', 8, { Bass: 'R*2', Choir: 'R*2', 'Low strings': 'R*2', Lead: '-4 A/2-4 -', Drums: '-4 H H/1 F' }],
      ['Hook 2', 16, { Drums: 'A+C A*2 A/1 F B*3 B/1 F', Woodblock: 'A*8', Bass: 'H*4', Bell: 'A*2 -8', Pluck: 'A*4', 'Low strings': 'A*4', Lead: '-8 A*2', Choir: 'A*4' }],
      ['Outro', 8, { Bass: 'V -3 Z', Choir: 'A A/1-3 Z', Bell: 'V V/1-2 - Z', Drums: 'H*2 S -3' }],
    ],
  },
  {
    name: 'Dishes Can Wait', pack: 'Slow Turn', drive: 15.5,
    about: 'Low lights and wide chords. Four bars climb before each hook, so you know when to come in big.',
    chords: { Fm9: 'Ab3 C4 Eb4 G4', Gm7: 'F3 Bb3 D4 G4', Eb9: 'G3 Bb3 D4 F4', fm: 'C4 F4 Ab4', gm: 'Bb3 D4 G4', eb: 'Bb3 Eb4 G4' },
    tracks: [
      ['Drums', 'studio-kit', { db: -10, room: 0.1 }, {
        A: { loop: 'Snare sits back' }, B: { loop: 'Clap and little else' }, C: crash,
        V: { [KICK]: '9--- ---- --7- ----  9--- ---- ---5 ----', [RIM]: '---- 7--- ---- 7---  ---- 7--- ---- 7---', [HAT]: '5--- 4--- 5--- 4-3-  5--- 4--- 5--- 4---' },
        P: { [KICK]: '8--- ---- 8--- ----  8--- ---- 8--- ----', [HAT]: '4-4- 4-4- 4-4- 4-4-  5-5- 5-5- 5-5- 5-5-' },
        F: { [KICK]: '9--- ---- ---- ----', [SNARE]: '---- 8--- ---5 8---', [LOW]: '---- ---- ---- --78', [HIGH]: '---- ---- --7- ----' },
        S: { [KICK]: '9--- ---- ---- ----', [SNARE]: '---- 8--- ---- ----' },
      }],
      ['Congas', 'percussion-kit', { db: -13, pan: 0.35, room: 0.15 }, { A: { loop: 'Finger snaps, nearly' } }],
      ['Bass', 'electric-bass', { db: -9 }, {
        A: { loop: 'Slides under the voice' },
        V: 'Ab1/10 -/6 | G1/10 -/6 | C2/10 -/2 Bb1/4? | Bb1/10 -/6',
        H: 'Ab1/3 Ab1/3 Eb2/2 -/2 C2/2 Eb2/2 Ab1/2 | G1/3 G1/3 D2/2 -/2 F2/2 D2/2 G1/2 | C2/3 C2/3 G2/2 -/2 Eb2/2 G2/2 C2/2 | Bb1/3 Bb1/3 F2/2 -/2 D2/2 F2/2 Bb1/2',
        P: 'F1/14 -/2 | G1/14 -/2 | Ab1/14 -/2 | Bb1/8 -/8',
        R: 'C2/12 G1/4 | F1/12 C2/4 | Ab1/12 Eb2/4 | Bb1/10 -/6',
        Z: 'Bb1/12 -/4 | Eb2/16',
      }],
      ['Keys', 'tine-piano', { db: -13, pan: -0.15, room: 0.2, dip: 3 }, {
        A: { loop: 'Four chords, wide apart' },
        V: 'Ab9/8? -/8 | G7/8? -/8 | Cm9/8? -/8 | Bb13/8? -/8',
        P: 'Fm9/14? -/2 | Gm7/14? -/2 | Ab9/14 -/2 | Bb13/8 -/8',
        R: 'Cm9/14? -/2 | Fm9/14? -/2 | Ab9/14? -/2 | Bb13/12? -/4',
        Z: 'Bb13/12? -/4 | Eb9/16?',
      }],
      ['Guitar', 'clean-guitar', { db: -18, pan: -0.45, room: 0.2, dip: 2 }, { A: { loop: 'Double stops' } }],
      ['Lead', 'soft-lead', { db: -15, pan: 0.15, room: 0.3 }, {
        A: { loop: 'Sung without words' },
        H: 'Bb4/3 C5/1 Eb5/4 C5/2 Bb4/2 G4/4 | F4/2 G4/2 Ab4/4 G4/2 F4/2 D4/4 | G4/3 Bb4/1 D5/4 C5/2 Bb4/2 G4/4 | F4/2 Ab4/2 C5/4 Bb4/4 -/4',
      }],
      ['Strings', 'warm-strings', { db: -20, pan: 0.2, room: 0.3, dip: 4 }, {
        A: { loop: 'Three voices, close' }, P: 'fm/16? | gm/16? | ab/16 | bb/8 -/8', R: 'cm/16? | fm/16? | ab/16? | bb/16?', Z: 'bb/16? | eb/16?',
      }],
      ['Choir', 'humming-choir', { db: -22, room: 0.4, dip: 3 }, { R: 'cm/16? | fm/16? | ab/16? | bb/14? -/2', H: 'ab/16? | g/16? | cm/16? | bb/16?' }],
    ],
    form: [
      ['Intro', 4, { Keys: 'A', Guitar: '-2 A/3-4', Congas: '-2 A' }],
      ['Verse', 8, { Drums: 'V+C V*2 V/1 F', Bass: 'V*2', Keys: 'V*2', Congas: '-4 A*2' }],
      ['Lift', 4, { Drums: 'P P/1 S', Bass: 'P', Keys: 'P', Strings: 'P' }],
      ['Hook', 8, { Drums: 'A+C A*2 A/1 F', Congas: 'A*4', Bass: 'A H', Keys: 'A*2', Lead: 'A H', Strings: 'A*2' }],
      ['Verse 2', 8, { Drums: 'V+C V B B/1 F', Bass: 'V A', Keys: 'V*2', Guitar: 'A*2', Congas: 'A*4' }],
      ['Hook 2', 8, { Drums: 'A+C A B B/1 F', Congas: 'A*4', Bass: 'H*2', Keys: 'A*2', Lead: 'H A', Guitar: '-4 A', Strings: 'A*2', Choir: 'H*2' }],
      ['Bridge', 4, { Bass: 'R', Keys: 'R', Strings: 'R', Choir: 'R', Drums: '-3 F' }],
      ['Outro', 4, { Drums: 'A+C S -', Bass: 'A/1-2 Z', Keys: 'A/1-2 Z', Lead: 'A/1-2 -2', Strings: 'A/1-2 Z', Choir: 'H/1-2 -2' }],
    ],
  },
  {
    name: 'Borrowed Shoes', pack: 'Heel and Toe', drive: 21.5,
    about: 'The verse stays on one chord and leaves every other bar open. The hook finally goes somewhere.',
    chords: { a9: 'E4 G#4 B4 C#5', b6: 'F#4 G#4 B4 D#5', ah: 'C#5 E5 A5', bh: 'B4 D#5 F#5', one: 'E4 G#4 C#5' },
    tracks: [
      ['Drums', 'studio-kit', { db: -13, room: 0.06 }, {
        A: { loop: 'Ghosts between the snares' }, B: { loop: 'Four on the floor, open hats' }, C: crash, Z: end,
        F: { [KICK]: '9--7 ---- ---- ----', [SNARE]: '---- 9--4 6-66 ----', [HIGH]: '---- ---- ---- 8-8-', [LOW]: '---- ---- ---- -7-9' },
        S: { [KICK]: '9--- ---- ---- ----', [SNARE]: '---- 9--- ---- ----', [HAT]: '8465 8--- ---- ----' },
        K: { [KICK]: '9--- 9--- 9--- 9---', [HAT]: '--6- --6- --6- --6-' },
      }],
      ['Cowbell and congas', 'percussion-kit', { db: -22.5, pan: 0.35, room: 0.1 }, { A: { loop: 'Cowbell and congas' } }],
      ['Bass', 'electric-bass', { db: -10.5 }, {
        A: { loop: 'All on the one' },
        V: 'C#2/2! -/6 B1/1 C#2/2. -/5 | C#2/2! -/6 G#1/2. B1/2. -/4',
        H: 'A1/2! -/1 A1/1? A2/1. -/1 A1/2 E2/2. -/2 F#2/2 G#2/2 | B1/2! -/1 B1/1? B2/1. -/1 B1/2 F#2/2. -/2 G#2/2 B2/2 | C#2/2! -/1 C#2/1? C#3/1. -/1 C#2/2 G#2/2. -/2 B2/2 G#2/2 | C#2/2! -/2 E2/2. F#2/2. -/2 F#2/1 E2/1 C#2/2 B1/2',
        Z: 'C#2/2! -/14',
      }],
      ['Guitar', 'muted-guitar', { db: -26, pan: -0.45, room: 0.08, dip: 2 }, {
        A: { loop: 'Sixteenths, mostly muted' },
        V: 'm9/1! -/1 m9/1? m9/1. -/12 | -/8 x13/1! -/1 x13/1? x13/1. -/4',
        H: ['a9', 'b6', 'm9', 'x13'].map((c) => `${c}/1! -/1 ${c}/1? ${c}/1. -/2 ${c}/2. -/2 ${c}/1! ${c}/1? -/2 ${c}/2.`).join(' | '),
        Z: 'one/1! -/15',
      }],
      ['Clavinet', 'funk-keys', { db: -21, pan: 0.3, room: 0.1, dip: 5 }, { A: { loop: 'Wound-up strings' }, V: '-/16 | C#3/2! E4+G#4/1. C#3/1? B3+E4/2. -/10' }],
      ['Horns', 'soul-horns', { db: -20, pan: 0.15, room: 0.15 }, {
        A: { loop: 'Two hits and a fall' },
        H: 'ah/2! -/6 ah/2. -/6 | bh/2! -/6 bh/2. bh/2. -/4 | hit/2! -/14 | -/8 hit/2. low/2. F#4+A#4*+C#5/4',
        Z: 'hit/2! -/14',
      }],
      ['Organ', 'rock-organ', { db: -21.5, pan: -0.2, room: 0.15, dip: 3 }, { A: { loop: 'Organ keeps teasing' }, D: 'm9/16? | m9/16? | x13/16? | x13/12? -/4' }],
      ['Strings', 'disco-strings', { db: -22.5, pan: 0.05, room: 0.25, dip: 2 }, { H: 'C#5/4 E5/4 G#5/8 | B4/4 D#5/4 F#5/8 | G#5/12 E5/4 | C#5/8 -/8' }],
    ],
    form: [
      ['Intro', 8, { Guitar: 'A*4', Drums: '-3 F A*2', Bass: '-4 A*2', 'Cowbell and congas': '-4 A*2' }],
      ['Verse', 16, { Drums: 'A+C A*2 A/1 F A*3 A/1 S', Bass: 'V*4 A*4', Guitar: 'V*8', Clavinet: '-8 V*4', 'Cowbell and congas': '-8 A*4' }],
      ['Hook', 8, { Drums: 'B+C B*6 F', Bass: 'H*2', Guitar: 'H*2', Horns: 'H*2', Strings: 'H*2', 'Cowbell and congas': 'A*4' }],
      ['Verse 2', 12, { Drums: 'A+C A*2 A/1 F A A/1 S', Bass: 'A*4 V*2', Guitar: 'V*6', Clavinet: 'A*2 V*4', Horns: '-4 A -6', 'Cowbell and congas': 'A*6' }],
      ['Hook 2', 8, { Drums: 'B+C B*2 F B*3 F', Bass: 'H*2', Guitar: 'H*2', Horns: 'H*2', Clavinet: 'A*4', Strings: 'H*2', 'Cowbell and congas': 'A*4' }],
      ['Break', 8, { Drums: 'K*7 F', Organ: 'D A A', Bass: '-4 V*2', 'Cowbell and congas': '-4 A*2' }],
      ['Hook 3', 8, { Drums: 'B+C B*2 F B*3 F', Bass: 'H*2', Guitar: 'H*2', Horns: 'H*2', Organ: 'A*4', Strings: 'H*2', 'Cowbell and congas': 'A*4' }],
      ['Outro', 4, { Drums: 'A A/1 Z', Bass: 'A A/1 Z', Guitar: 'A A/1 Z', Horns: 'A - Z' }],
    ],
  },
  {
    name: 'Second Plate', pack: 'Standing All Night', drive: 22,
    about: 'The guitar never sits down. Verses keep to two chords, and the hook opens up to four.',
    chords: { Dbs: 'F4 Ab4 Db5', Ebs: 'G4 Bb4 Eb5', db: 'F4 Ab4 Db5', eb: 'G4 Bb4 Eb5', fm: 'Ab4 C5 F5', bbm: 'F4 Bb4 Db5', cm: 'G4 C5 Eb5' },
    tracks: [
      ['Drums', 'afrobeat-kit', { db: -11.5, room: 0.06 }, {
        A: { loop: 'Snare talks back' }, B: { loop: 'Log drum pulse' }, C: crash, Z: end,
        V: { [KICK]: '8--- ---- --8- ----  8--- ---- --8- ----', [RIM]: '---7 ---7 ---- 7---  ---7 ---7 ---- 7---', [HAT]: '6-4- 6-4- 6-4- 6-4-  6-4- 6-4- 6-4- 6-4-' },
        F: { [KICK]: '8--- --6- 8--- ----', [SNARE]: '---7 ---- 7-77 ----', [HIGH]: '---- ---- ---- 8-7-', [MID]: '---- ---- ---- -7-8' },
        S: { [KICK]: '8--- ---- ---- ----', [RIM]: '---7 ---7 ---- ----' },
      }],
      ['Agogo and shaker', 'percussion-kit', { db: -24, pan: 0.35, room: 0.1 }, { A: { loop: 'Agogo and shaker' } }],
      ['Bass', 'electric-bass', { db: -10.5 }, {
        A: { loop: 'Asks, then answers' },
        V: 'F1/3 -/5 C2/2. Eb2/2. -/4 | Bb1/3 -/5 F1/2. Ab1/2. -/4',
        H: 'Db2/3 -/1 Db2/2. F2/2 -/2 Ab2/2 F2/2. -/2 | Eb2/3 -/1 Eb2/2. G2/2 -/2 Bb2/2 G2/2. -/2 | F2/3 -/1 F2/2. C2/2 -/2 Eb2/2 C2/2. -/2 | Bb1/3 -/1 Bb1/2. Db2/2 -/2 F2/2 Eb2/2 C2/2',
        Z: 'F1/4! -/12',
      }],
      ['Log drum', 'log-drum', { db: -14.5, room: 0.08 }, { A: 'F1/3 F1/3 Ab1/2 -/2 C2/2 Ab1/4 | Bb1/3 Bb1/3 Db2/2 -/2 C2/2 Ab1/4', H: '-/8 Db2/2 -/2 Ab1/4 | -/8 Eb2/2 -/2 Bb1/4 | -/8 F2/2 -/2 C2/4 | -/8 Bb1/2 -/2 F1/4' }],
      ['High guitar', 'clean-guitar', { db: -21, pan: -0.4, room: 0.15, dip: 2 }, {
        A: { loop: 'High single notes' }, V: 'C5/2 Ab4/1. C5/1 -/12 | -/8 Db5/2 Bb4/1. Db5/1 -/4', Z: 'Ab4/1 C5/1 F5/2 -/12',
      }],
      ['Chops', 'muted-guitar', { db: -28, pan: 0.45, room: 0.1, dip: 5 }, {
        A: { loop: 'Chops on the off-beat' },
        H: ['Dbs', 'Ebs', 'Fm7', 'Bbm'].map((c) => `-/2 ${c}/1! ${c}/1? -/2 ${c}/2. -/2 ${c}/1! ${c}/1? -/2 ${c}/2.`).join(' | '),
      }],
      ['Horns', 'brass-section', { db: -21, pan: 0.15, room: 0.2 }, {
        A: { loop: 'Section call' }, H: 'db/4! -/8 db/2. db/2. | eb/4! -/12 | fm/4! -/8 fm/2. fm/2. | bbm/4! cm/4 bbm/4 -/4', Z: 'fm/4! -/12',
      }],
      ['Saxophone', 'reed-lead', { db: -20.5, pan: -0.1, room: 0.25 }, {
        A: { loop: 'Tenor goes round' },
        H: 'F4/2 Ab4/2 Db5/4 C5/2 Ab4/6 | G4/2 Bb4/2 Eb5/4 Db5/2 Bb4/6 | C5/3 Ab4/3 F4/4 -/6 | Db5/2 C5/2 Bb4/2 Ab4/2 F4/4 -/4',
      }],
      ['Choir', 'choir', { db: -24, room: 0.35, dip: 3 }, { R: 'db/16? | eb/16? | fm/16? | fm/16? | db/16? | eb/16? | cm/16? | bbm/12? -/4' }],
    ],
    form: [
      ['Intro', 8, { 'High guitar': 'A*4', 'Agogo and shaker': '-2 A*3', Bass: '-4 V*2', Drums: '-4 V V/1 F' }],
      ['Verse', 16, { Drums: 'V+C V*2 V/1 F A*3 A/1 S', Bass: 'V*4 A*4', 'High guitar': 'V*8', Chops: '-8 A*4', 'Agogo and shaker': 'A*8' }],
      ['Hook', 8, { Drums: 'A+C A*2 A/1 F', Bass: 'H*2', Chops: 'H*2', Horns: 'H*2', Saxophone: '-4 H', 'Agogo and shaker': 'A*4' }],
      ['Verse 2', 12, { Drums: 'V+C V A A/1 F A A/1 S', Bass: 'A*2 V*4', Chops: 'A*6', 'High guitar': '-4 V*4', Saxophone: 'A -10', 'Agogo and shaker': 'A*6' }],
      ['Hook 2', 8, { Drums: 'A+C A*2 A/1 F', Bass: 'H*2', 'Log drum': 'H*2', Chops: 'H*2', Horns: 'H*2', Saxophone: 'H*2', 'Agogo and shaker': 'A*4' }],
      ['Bridge', 8, { Choir: 'R', 'Log drum': 'H/1-3 - H/1-2 -2', 'Agogo and shaker': 'A*4', Drums: '-4 B B/1 F' }],
      ['Hook 3', 8, { Drums: 'B+C A B A/1 F', Bass: 'H*2', 'Log drum': 'H*2', Chops: 'H*2', 'High guitar': '-4 A*2', Horns: 'H*2', Saxophone: 'H*2', 'Agogo and shaker': 'A*4' }],
      ['Outro', 4, { Drums: 'A F Z', Bass: 'A A/1 Z', 'High guitar': 'A A/1 Z', Horns: 'A - Z', 'Agogo and shaker': 'A -2' }],
    ],
  },
];
