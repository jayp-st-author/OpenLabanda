/** Packs for beats. All written for this app. How they are written down is in score.ts. */
import type { PackText } from './score.ts';

const KICK = 36, RIM = 37, SNARE = 38, CLAP = 39, HAT = 42, OPEN = 46;
/** On the percussion kit. */
const SHORT = 42, LONG = 46, TAMBOURINE = 54, BELL = 56, BONGO = 60, BONGO_LOW = 61, MUTED = 62, CONGA = 63, CONGA_LOW = 64, AGOGO = 67, AGOGO_LOW = 68, CLAVES = 75, WOOD = 76;

export const beatPacks: PackText[] = [
  {
    name: 'Nodding Off', genre: 'Lo-fi', genres: ['Hip-hop', 'Chill'], moods: ['Calm', 'Warm', 'Sleepy'], bpm: 78, key: 'Dm', swing: 0.6,
    about: 'The third chord slips a half step above home and sinks back. Everything leans behind the beat.',
    chords: { Gm9: 'F3 A3 Bb3 D4', Dm9: 'F3 A3 C4 E4', Eb9: 'G3 Bb3 D4 F4', Dm11: 'F3 G3 C4 E4', gm: 'G3 D4 Bb4', dm: 'A3 F4 C5', eb: 'Bb3 F4 D5' },
    parts: [
      ['Drums', 'Rim instead of snare', 'dusty-kit', 'Lo-fi'],
      ['Drums', 'Kick drops out', 'dusty-kit', { [KICK]: '8--- ---- ---- ---5  ---- ---- -7-- ----', [SNARE]: '---- 6--- ---- 6--2  ---- 6--- ---- 6---', [HAT]: '5-3- 5-32 5-3- 5-3-  5-3- 5-3- 5-32 5---' }],
      ['Percussion', 'Shaker and a knock', 'percussion-kit', { [SHORT]: '5-36 5-36 5-36 5-36  5-36 5-36 5-36 5-3-', [WOOD]: '---- ---4 ---- ----  ---- ---4 --3- ----', [CONGA_LOW]: '---- ---- --5- ----  ---- ---- --5- -4--' }],
      ['Bass', 'Sinks a half step', 'upright-bass', 'G1/6 -/2 G1/2? D2/4 F2/2 | F1/7 -/1 A1/4 C2/4 | Eb2*/6 -/2 Bb1/4 Eb2*/4 | D2/8 -/2 A1/2? C2/2 D2/2'],
      ['Keys', 'Chords after the beat', 'tine-piano', '-/2 Gm9/6 Gm9/3? -/5 | Dm9/7 Dm9/2? -/7 | -/2 Eb9/10 Eb9/2? -/2 | Dm11/12 -/4'],
      ['Melody', 'Five notes and a wait', 'felt-piano', '-/4 D5/3 C5/1 A4/4 -/4 | -/2 F4/2 A4/2 C5/6 -/4 | D5/3 Bb4/1 G4/4 F4/2 G4/6 | A4/12 -/4'],
      ['Guitar', 'Picked thumb and finger', 'nylon-guitar', 'G3/2 D4? A4 F4? Bb4 A4? F4 D4? | F3 C4? A4 E4? C5 A4? E4 C4? | G3 D4? Bb4 F4? D5 Bb4? F4 D4? | A3 E4? F4 C5? E5/4 -/4'],
      ['Strings', 'One line under it all', 'warm-strings', 'gm/16? | dm/16? | eb/16? | dm/12? A3+E4+C5/4?'],
    ],
  },
  {
    name: 'Chin Up', genre: 'Boom bap', genres: ['Hip-hop'], moods: ['Gritty', 'Confident', 'Dusty'], bpm: 90, key: 'Em', swing: 0.55,
    about: 'Two bars that stay put and two that climb back in, for a voice in the middle.',
    chords: { Em7: 'G3 B3 D4 E4', Cmaj7: 'G3 B3 C4 E4', Am7: 'G3 A3 C4 E4', B7: 'A3 B3 D#4* F#4', e5: 'E3 B3 E4', horns: 'G4 B4 E5', hornc: 'G4 C5 E5', hornb: 'F#4 A4 D#5*' },
    parts: [
      ['Drums', 'Kick skips to three', 'dusty-kit', 'Boom bap'],
      ['Drums', 'Open hat on the turn', 'boom-kit', 'Hip-hop'],
      ['Percussion', 'Tambourine with the snare', 'percussion-kit', { [TAMBOURINE]: '3-2- 8-2- 3-2- 8-2-  3-2- 8-2- 3-2- 8-24', [BONGO]: '---- ---- ---5 -4--  ---- ---- ---5 -46-', [BONGO_LOW]: '---- ---- ---- --6-  ---- ---- ---- ---6' }],
      ['Bass', 'Holds, then climbs', 'electric-bass', 'E1/6 -/1 E1/1? G1/4 -/2 D2/2 | E1/6 -/2 B1/2? D2/2 E2/3. -/1 | C2/6 -/2 C2/2? G1/2 A1/2 B1/2 | A1/6 -/2 B1/4 D#2*/2 F#2/2'],
      ['Keys', 'Short stabs', 'reed-piano', 'Em7/3! -/5 Em7/2? -/6 | -/6 Em7/2? Em7/3! -/5 | Cmaj7/3! -/5 Cmaj7/2? -/6 | Am7/3! -/5 B7/6 -/2'],
      ['Brass', 'Answers on the last beat', 'brass-section', '-/12 horns/2! horns/1? -/1 | -/16 | -/12 hornc/2! hornc/1? -/1 | -/8 hornb/6! -/2'],
      ['Melody', 'Flute comes in late', 'flute', '-/2 B4/2 D5/1 E5/3 -/2 D5/2 B4/4 | -/2 G4/2 A4/1 B4/7 -/4 | -/2 E5/2 D5/1 C5/3 B4/2 G4/6 | A4/4 C5/4 B4/6 -/2'],
      ['Strings', 'Plucked figure', 'pizzicato', 'E4/2 B4? G4 B4? D5 B4? G4 F#4? | E4 B4? G4 B4? D5 B4? G4 B3? | E4 C5? G4 C5? E5 C5? B4 G4? | A4 E4? C5 A4? D#4*/4 F#4/4'],
    ],
  },
  {
    name: 'Shoulder Lean', genre: 'Trap', genres: ['Hip-hop'], moods: ['Dark', 'Tense', 'Heavy'], bpm: 142, key: 'F#m',
    about: 'Half as fast as it counts. The long bass is tuned, so it is the bass line and the kick at once.',
    chords: { fsm: 'F#3 C#4 A4', d: 'F#3 D4 A4', bm: 'F#3 B3 D4', cs: 'G#3 C#4 E#4', csm: 'G#3 C#4 E4' },
    parts: [
      ['Drums', 'Hats that roll', 'trap-kit', 'Trap'],
      ['Drums', 'Snare on three, room around it', 'trap-kit', { [KICK]: 'X--- ---- ---7 ----  --8- ---- ---- -7--', [SNARE]: '---- ---- 9--- ----  ---- ---- 9--- --3-', [HAT]: '8-5- 8-5- 8-5- 8555  8-5- 8-5- 8-5- 8---', [OPEN]: '---- ---- ---- ----  ---- ---- ---- --6-' }],
      ['Percussion', 'Woodblock triplet feel', 'percussion-kit', { [WOOD]: '7--5 --7- ---- ----  7--5 --7- ---- -5-6', [SHORT]: '--4- --4- --4- --4-  --4- --4- --4- --4-', [AGOGO_LOW]: '---- ---- ---- ---5  ---- ---- ---- ----' }],
      ['Bass', 'Long and tuned', 'boom-bass', 'F#1/10! -/1 F#1/3 -/2 | D2/10! -/2 D2/2 C#2/2 | B1/10! -/1 B1/3 -/2 | C#2/8! -/4 E2/2 C#2/2'],
      ['Pad', 'Choir far back', 'choir-ooh', 'fsm/16? | d/16? | bm/16? | csm/16?'],
      ['Melody', 'Bell over nothing', 'glass-bell', 'C#5/3 A4/3 F#4/2 -/4 G#4/2 A4/2 | F#4/3 A4/3 D5/6 -/4 | D5/3 B4/3 F#4/2 -/4 G#4/2 B4/2 | C#5/3 G#4/3 E4/6 -/4'],
      ['Synth', 'Plucks in threes', 'soft-pluck', 'F#4/3 C#5 A4 F#4 G#4/2 A4 | F#4/3 D5 A4 F#4 A4/2 D5 | F#4/3 D5 B4 F#4 G#4/2 B4 | E4/3 C#5 G#4 E4 G#4/2 C#5'],
      ['Strings', 'Low pulse', 'string-ensemble', 'F#3+C#4/2! F#3+C#4? F#3+C#4? F#3+C#4? F#3+C#4 F#3+C#4? A3+C#4 G#3+C#4? | F#3+D4! F#3+D4? F#3+D4? F#3+D4? F#3+D4 F#3+D4? A3+D4 F#3+D4? | F#3+B3! F#3+B3? F#3+B3? F#3+B3? F#3+B3 F#3+B3? D4+B3 F#3+B3? | G#3+C#4! G#3+C#4? G#3+C#4? G#3+C#4? G#3+C#4 G#3+C#4? E4+C#4 G#3+C#4?'],
    ],
  },
  {
    name: 'Slow Turn', genre: 'R&B', genres: ['Soul'], moods: ['Warm', 'Romantic', 'Smooth'], bpm: 72, key: 'Eb', swing: 0.35,
    about: 'Starts on the four chord and takes three bars to admit where home is. The dominant is the borrowed one.',
    chords: { Ab9: 'G3 C4 Eb4 Bb4', G7: 'F3 B3* Eb4 Ab4', Cm9: 'Eb3 Bb3 D4 G4', Bb13: 'Ab3 D4 G4 C5', ab: 'C4 Eb4 G4', g: 'B3* D4 F4', cm: 'Bb3 Eb4 G4', bb: 'Ab3 D4 F4' },
    parts: [
      ['Drums', 'Snare sits back', 'studio-kit', 'R&B'],
      ['Drums', 'Clap and little else', 'boom-kit', { [KICK]: '9--- ---- --7- ---5  9--- ---- -7-- ----', [CLAP]: '---- 8--- ---- 8---  ---- 8--- ---- 8---', [HAT]: '--5- --5- --5- --54  --5- --5- --5- 3-5-', [RIM]: '---- ---- ---3 ----  ---- ---3 ---- ----' }],
      ['Percussion', 'Finger snaps, nearly', 'percussion-kit', { [WOOD]: '---- 6--- ---- 6---  ---- 6--- ---- 6---', [LONG]: '--4- ---- --4- ----  --4- ---- --4- ----', [CONGA_LOW]: '---- ---- ---- -5-4  ---- ---- ---- ---5' }],
      ['Bass', 'Slides under the voice', 'electric-bass', 'Ab1/7 -/1 Ab1/2? Eb2/2 G2/4 | G1/7 -/1 G1/2? D2/2 F2/4 | C2/7 -/1 C2/2? G1/2 Bb1/4 | Bb1/7 -/1 Bb1/2? F2/2 D2/4'],
      ['Keys', 'Four chords, wide apart', 'tine-piano', 'Ab9/10 -/2 Ab9/2? -/2 | G7/10 -/2 G7/2? -/2 | Cm9/10 -/2 Cm9/2? -/2 | Bb13/12 -/4'],
      ['Guitar', 'Double stops', 'clean-guitar', '-/4 Eb4+G4/2 F4+Ab4/2 G4+Bb4/4. -/4 | -/4 D4+F4/2 F4+Ab4/2 F4+B4*/4 -/4 | -/4 Eb4+G4/2 D4+F4/2 Eb4+G4/4 -/4 | -/4 D4+F4/2 F4+Ab4/2 F4+Bb4/6 -/2'],
      ['Melody', 'Sung without words', 'soft-lead', 'G4/2 Bb4/2 C5/3 Bb4/1 G4/4 -/4 | -/4 Ab4/2 G4/2 F4/3 G4/1 D4/4 | Eb4/2 G4/2 Bb4/3 C5/1 D5/4 Bb4/4 | C5/3 Bb4/1 Ab4/2 F4/2 Eb4/4 -/4'],
      ['Strings', 'Three voices, close', 'warm-strings', 'ab/16? | g/16? | cm/16? | bb/12? Ab3+D4+F4/4?'],
    ],
  },
  {
    name: 'Heel and Toe', genre: 'Funk', genres: ['Soul', 'Disco'], moods: ['Upbeat', 'Playful', 'Tight'], bpm: 104, key: 'C#m',
    about: 'One chord, and everybody taking turns to leave a hole in it. The raised sixth keeps it from getting sad.',
    chords: { m9: 'E4 G#4 B4 D#5', x13: 'E4 A#4* C#5 F#5', hit: 'B4 E5 G#5', low: 'E4 G#4 B4' },
    parts: [
      ['Drums', 'Ghosts between the snares', 'studio-kit', 'Funk'],
      ['Drums', 'Four on the floor, open hats', 'house-kit', 'Disco'],
      ['Percussion', 'Cowbell and congas', 'percussion-kit', { [BELL]: '8--- 6--- 8--- 6-5-  8--- 6--- 8--5 6---', [MUTED]: '--5- -5-- --5- -5--  --5- -5-- --5- ----', [CONGA]: '---- --7- ---- --7-  ---- --7- ---- -7-7', [CONGA_LOW]: '---- ---7 ---- ----  ---- ---7 ---- ----' }],
      ['Bass', 'All on the one', 'electric-bass', 'C#2/2! -/1 C#2/1? -/2 B1/1. C#2/2. -/1 E2/1 -/1 F#2/1 G#1/2 B1/1 | C#2/2! -/2 G#2/1. -/1 B2/1. G#2/1. -/2 F#2/1 E2/1 C#2/2 B1/2'],
      ['Guitar', 'Sixteenths, mostly muted', 'muted-guitar', 'm9/1! -/1 m9/1? m9/1. -/1 m9/1 -/2 x13/1! -/1 x13/1? -/1 x13/1. -/3 | m9/1! -/1 m9/1? m9/1. -/1 m9/1 -/2 x13/1! x13/1? -/1 x13/1 -/2 m9/2'],
      ['Keys', 'Wound-up strings', 'funk-keys', 'C#3/2! E4+G#4/1. C#3/1? B3+E4/2. -/1 C#4/1 E4/1. F#4/1 G#4/2. F#4/1 E4/1 B3/1 C#4/1 | C#3/2! E4+G#4/1. C#3/1? B3+E4/2. -/1 G#3/1 B3/1. C#4/1 E4/2. C#4/1 B3/1 G#3/1 B3/1'],
      ['Brass', 'Two hits and a fall', 'brass-section', 'hit/1! -/2 hit/1! -/12 | -/8 hit/2 low/2 F#4+A#4*+C#5/2 low/2?'],
      ['Melody', 'Organ keeps teasing', 'rock-organ', '-/4 G#4/1 B4/1 C#5/2 -/2 B4/1 C#5/1 E5/2 C#5/2 | -/4 F#5/1 E5/1 C#5/2 -/2 B4/1 G#4/1 A#4*/2 C#5/2'],
    ],
  },
  {
    name: 'Standing All Night', genre: 'Afrobeat', genres: ['Afrobeats', 'African'], moods: ['Upbeat', 'Hypnotic', 'Sunny'], bpm: 108, key: 'Fm',
    about: 'Short figures that never quite line up, over a two-bar turn between home and the four chord.',
    chords: { Fm7: 'Eb4 Ab4 C5', Bbm: 'F4 Bb4 Db5', horn: 'Ab4 C5 Eb5', hornb: 'Bb4 Db5 F5' },
    parts: [
      ['Drums', 'Snare talks back', 'studio-kit', 'Afrobeat'],
      ['Drums', 'Log drum pulse', 'club-kit', 'Amapiano'],
      ['Percussion', 'Agogo and shaker', 'percussion-kit', { [AGOGO]: '8--- 6--- --6- 6---  8--- 6--- --6- 6---', [AGOGO_LOW]: '--6- --6- 7--- --6-  --6- --6- 7--- --6-', [SHORT]: '7354 7354 7354 7354  7354 7354 7354 7354', [CLAVES]: '7--7 ---7 ---- ----  --7- 7--- ---- ----' }],
      ['Bass', 'Asks, then answers', 'electric-bass', 'F1/3 -/1 Ab1/2. C2/2 -/2 Eb2/2 C2/2. -/2 | Bb1/3 -/1 Db2/2. F2/2 -/2 Eb2/2 C2/2 Ab1/2'],
      ['Guitar', 'High single notes', 'clean-guitar', 'C5/2 Ab4/1. C5/1 -/1 Eb5/1 C5/2 Ab4/2 F4/1. Ab4/1 -/1 C5/1 Ab4/2 | Db5/2 Bb4/1. Db5/1 -/1 F5/1 Db5/2 C5/2 Ab4/1. C5/1 -/1 Bb4/1 Ab4/2'],
      ['Guitar', 'Chops on the off-beat', 'muted-guitar', '-/2 Fm7/1! Fm7/1? -/2 Fm7/2. -/2 Fm7/1! Fm7/1? -/2 Fm7/2. | -/2 Bbm/1! Bbm/1? -/2 Bbm/2. -/2 Fm7/1! Fm7/1? -/2 Fm7/2.'],
      ['Brass', 'Section call', 'brass-section', '-/4 horn/2. horn/2. -/2 horn/2 -/4 | hornb/4! horn/2. -/2 C5+Eb5/2 Bb4+Db5/2 Ab4+C5/4'],
      ['Melody', 'Tenor goes round', 'reed-lead', 'F4/2 Ab4/2 Bb4/2 C5/4 Bb4/2 C5/4 | Db5/3 C5/1 Bb4/2 Ab4/4 F4/2 Eb4/2 -/2'],
    ],
  },
];
