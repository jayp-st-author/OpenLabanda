/** Packs for clubs, night drives and lying down. All written for this app. How they are written down is in score.ts. */
import type { PackText } from './score.ts';

const KICK = 36, RIM = 37, SNARE = 38, CLAP = 39, LOW = 41, HAT = 42, MID = 45, HIGH = 48, RIDE = 51;
/** On the percussion kit. */
const SHORT = 42, LONG = 46, TAMBOURINE = 54, BONGO = 60, BONGO_LOW = 61, MUTED = 62, CONGA = 63, CONGA_LOW = 64, CLAVES = 75, WOOD = 76;

export const clubPacks: PackText[] = [
  {
    name: 'Coat Still On', genre: 'House', genres: ['Electronic', 'Dance'], moods: ['Upbeat', 'Warm', 'Bright'], bpm: 124, key: 'Am',
    about: 'Four chords that only go up, so the loop point feels like a door opening.',
    chords: { Dm9: 'F3 A3 C4 E4', Em7: 'G3 B3 D4 E4', F: 'A3 C4 E4 F4', G6: 'B3 D4 E4 G4', dm: 'D4 A4 F5', em: 'E4 B4 G5', f: 'F4 C5 A5', g: 'G4 D5 B5' },
    parts: [
      ['Drums', 'Off-beat hats', 'house-kit', 'House'],
      ['Drums', 'Before the drop', 'house-kit', { [KICK]: '9--- 9--- 9--- 9---  9--- 9--- ---- ----', [CLAP]: '---- 8--- ---- 8---  ---- 8--- 6-6- 7789', [HAT]: '--6- --6- --6- --6-  --6- --6- ---- ----', [RIDE]: '5--- 5--- 5--- 5---  5--- 5--- ---- ----' }],
      ['Percussion', 'Congas around the kick', 'percussion-kit', { [MUTED]: '--5- ---5 --5- ----  --5- ---5 --5- ----', [CONGA]: '---7 ---- ---7 --7-  ---7 ---- ---7 -7-7', [CONGA_LOW]: '---- --7- ---- ----  ---- --7- ---- ----', [TAMBOURINE]: '--4- 7-4- --4- 7-4-  --4- 7-4- --4- 7-4-' }],
      ['Bass', 'Jumps the octave', 'synth-bass', '-/2 D2/2 -/1 D2/1. D3/2. -/2 D2/2. C2/2 D2/2. | -/2 E2/2 -/1 E2/1. E3/2. -/2 E2/2. D2/2 E2/2. | -/2 F1/2 -/1 F1/1. F2/2. -/2 F1/2. E2/2 F2/2. | -/2 G1/2 -/1 G1/1. G2/2. -/2 G1/2. B1/2 D2/2.'],
      ['Keys', 'Piano pushes', 'bright-piano', 'Dm9/3! Dm9/3 Dm9/2. -/2 Dm9/3 Dm9/3? | Em7/3! Em7/3 Em7/2. -/2 Em7/3 Em7/3? | F/3! F/3 F/2. -/2 F/3 F/3? | G6/3! G6/3 G6/2. -/2 G6/3 G6/3?'],
      ['Synth', 'Organ stab, one per beat', 'drawbar-organ', '-/2 Dm9/1! -/3 Dm9/1 -/3 Dm9/1! -/3 Dm9/1 -/1 | -/2 Em7/1! -/3 Em7/1 -/3 Em7/1! -/3 Em7/1 -/1 | -/2 F/1! -/3 F/1 -/3 F/1! -/3 F/1 -/1 | -/2 G6/1! -/3 G6/1 -/3 G6/1! -/3 G6/1 -/1'],
      ['Melody', 'Hook that rises', 'saw-pluck', 'A4/3 C5/3 D5/2 -/2 E5/2 D5/2 C5/2 | B4/3 D5/3 E5/2 -/2 G5/2 E5/2 D5/2 | C5/3 E5/3 A5/2 -/2 G5/2 E5/2 C5/2 | D5/3 E5/3 G5/4 -/6'],
      ['Strings', 'High and held', 'synth-strings', 'dm/16? | em/16? | f/16? | g/16?'],
    ],
  },
  {
    name: 'Eyes Shut', genre: 'Techno', genres: ['Electronic', 'Dance'], moods: ['Dark', 'Hypnotic', 'Heavy'], bpm: 134, key: 'Ebm',
    about: 'Hardly any notes. Movement comes from where they fall, so stack a few and take them away again.',
    chords: { stab: 'Eb4 Gb4 Bb4', up: 'E4* G4* B4', drone: 'Eb2 Bb2 F3', five: 'Eb3 Bb3 Eb4' },
    parts: [
      ['Drums', 'Kick and a loose rim', 'warehouse-kit', 'Techno'],
      ['Drums', 'Ride opens up', 'warehouse-kit', { [KICK]: 'X--- X--- X--- X---', [RIDE]: '6-8- 6-8- 6-8- 6-8-', [CLAP]: '---- 7--- ---- 7---', [LOW]: '---- ---5 ---- -4--' }],
      ['Percussion', 'Metal and wood', 'percussion-kit', { [WOOD]: '---6 --5- -6-- 5---  ---6 --5- -6-- 5-4-', [CLAVES]: '---- ---- --5- ----  ---- ---- --5- ---5', [SHORT]: '4-7- 4-7- 4-7- 4-7-  4-7- 4-7- 4-7- 4-7-' }],
      ['Bass', 'Rolls behind the kick', 'sub-bass', '-/1 Eb1/1? Eb1/1 Eb1/1 -/1 Eb1/1? Eb1/1 Eb1/1 -/1 Eb1/1? Eb1/1 Eb1/1 -/1 Eb1/1? Eb1/1 Eb1/1! | -/1 Eb1/1? Eb1/1 Eb1/1 -/1 Eb1/1? Eb1/1 Eb1/1 -/1 Eb1/1? Eb1/1 Eb1/1 -/1 F1/1? Bb1/1 Eb1/1!'],
      ['Synth', 'Squelch that wanders', 'acid-bass', 'Eb2/1! Eb2/1? Eb3/1 Eb2/1 -/1 Gb2/1 Eb2/1? Bb2/1! Eb2/1 -/1 Db3/1 Eb2/1? Eb2/1 Ab2/2 Gb2/1 | Eb2/1! Eb2/1? Eb3/1 Eb2/1 -/1 Gb2/1 Eb2/1? Bb2/1! Eb2/1 -/1 F3/1 Eb3/1? Db3/1 Bb2/2 Gb2/1'],
      ['Synth', 'Chord hit, moved up once', 'synth-strings', '-/3 stab/1! -/2 stab/1? -/9 | -/3 stab/1! -/2 stab/1? -/5 up/1 -/3'],
      ['Pad', 'Open drone', 'dark-pad', 'drone/16? | drone/16?'],
      ['Melody', 'Three notes, out of step', 'hollow-lead', 'Eb4/3 Gb4/3 F4/3 Eb4/3 Gb4/3 F4/1 | F4/2 Eb4/3 Gb4/3 F4/3 Eb4/3 -/2'],
    ],
  },
  {
    name: 'Two Stairs at a Time', genre: 'Drum and bass', genres: ['Electronic', 'Jungle'], moods: ['Fast', 'Tense', 'Dreamy'], bpm: 174, key: 'Gm',
    about: 'Drums run, chords stand still. Two bars at home, one step down, one step up.',
    chords: { Gm9: 'F4 A4 Bb4 D5', Eb: 'G4 Bb4 D5 F5', F: 'G4 A4 C5 F5', gm: 'G3 D4 A4', eb: 'G3 Bb3 F4', f: 'A3 C4 G4' },
    parts: [
      ['Drums', 'Straight two-step', 'club-kit', 'Drum & bass'],
      ['Drums', 'Chopped, all over the snare', 'studio-kit', { [KICK]: '9-8- ---- --9- ----  9-8- ---- --89 ----', [SNARE]: '---- 9--4 -4-- 9---  -4-- 9--4 -4-- 9-64', [RIDE]: '7-5- 7-5- 7-5- 7-5-  7-5- 7-5- 7-5- 7-5-' }],
      ['Percussion', 'Bongos running', 'percussion-kit', { [BONGO]: '7-5- -6-5 7-5- -65-  7-5- -6-5 7-5- 6565', [BONGO_LOW]: '---6 ---- ---6 ----  ---6 ---- ---6 ----', [SHORT]: '--5- --5- --5- --5-  --5- --5- --5- --5-' }],
      ['Bass', 'Growls and waits', 'detuned-bass', 'G1/6! -/4 G1/2 Bb1/2 F1/2 | G1/10! -/2 D2/2 C2/2 | Eb2/6! -/4 Eb2/2 D2/2 Bb1/2 | F1/10! -/2 A1/2 C2/2'],
      ['Bass', 'Only the bottom', 'sub-bass', 'G1/14 -/2 | G1/10 -/2 D2/4 | Eb2/14 -/2 | F1/10 -/2 F1/4'],
      ['Keys', 'Chord and its echo', 'glass-piano', 'Gm9/3! -/3 Gm9/2? -/4 Gm9/2? -/2 | -/16 | Eb/3! -/3 Eb/2? -/4 Eb/2? -/2 | F/3! -/3 F/2? -/8'],
      ['Pad', 'Air above it', 'air-pad', 'gm/16? | gm/16? | eb/16? | f/16?'],
      ['Melody', 'Half as fast as the drums', 'soft-lead', 'D5/8 C5/4 Bb4/4 | A4/12 -/4 | G4/4 Bb4/4 D5/8 | C5/6 A4/6 -/4'],
    ],
  },
  {
    name: 'Hands on the Wheel', genre: 'Synthwave', genres: ['Electronic', 'Retro'], moods: ['Nostalgic', 'Driving', 'Bright'], bpm: 100, key: 'Bbm',
    about: 'Eighth notes in the bass from start to end, and a tune that takes its time over them.',
    chords: { Bbm: 'Bb3 Db4 F4', Gb: 'Bb3 Db4 Gb4', Ab: 'C4 Eb4 Ab4', Ebm: 'Bb3 Eb4 Gb4', Fsus: 'Bb3 C4 F4' },
    parts: [
      ['Drums', 'Big snare, plain kick', 'club-kit', { [KICK]: '9--- ---- 9--- ----  9--- ---- 9-7- ----', [SNARE]: '---- X--- ---- X---  ---- X--- ---- X---', [HAT]: '7-5- 7-5- 7-5- 7-5-  7-5- 7-5- 7-5- 7-5-', [CLAP]: '---- 5--- ---- 5---  ---- 5--- ---- 5---' }],
      ['Drums', 'Toms down the hill', 'club-kit', { [KICK]: '9--- ---- 9--- ----  9--- ---- 9--- ----', [SNARE]: '---- X--- ---- X---  ---- X--- ---- ----', [HAT]: '7-5- 7-5- 7-5- 7-5-  7-5- 7-5- ---- ----', [HIGH]: '---- ---- ---- ----  ---- ---- 8-8- ----', [MID]: '---- ---- ---- ----  ---- ---- ---8 8---', [LOW]: '---- ---- ---- ----  ---- ---- ---- -89X' }],
      ['Percussion', 'Tambourine in eighths', 'percussion-kit', { [TAMBOURINE]: '6-4- 8-4- 6-4- 8-4-', [CLAVES]: '---- ---- ---- --5-' }],
      ['Bass', 'Eighths, never stops', 'synth-bass', 'Bb1/2! Bb1. Bb1 Bb1. Bb1 Bb1. Bb1 Bb2. | Gb1! Gb1. Gb1 Gb1. Gb1 Gb1. Gb1 Gb2. | Ab1! Ab1. Ab1 Ab1. Ab1 Ab1. Ab1 Ab2. | Eb2! Eb2. Eb2 Eb2. F2 F2. F2 C2.'],
      ['Synth', 'Up and over', 'saw-pluck', 'Bb3/1 Db4 F4 Bb4 Db5 Bb4 F4 Db4 Bb3 Db4 F4 Bb4 Db5 Bb4 F4 Db4 | Bb3 Db4 Gb4 Bb4 Db5 Bb4 Gb4 Db4 Bb3 Db4 Gb4 Bb4 Db5 Bb4 Gb4 Db4 | C4 Eb4 Ab4 C5 Eb5 C5 Ab4 Eb4 C4 Eb4 Ab4 C5 Eb5 C5 Ab4 Eb4 | Bb3 Eb4 Gb4 Bb4 Eb5 Bb4 Gb4 Eb4 C4 F4 Bb4 C5 F5 C5 Bb4 F4'],
      ['Pad', 'Wide saws', 'bright-pad', 'Bbm/16? | Gb/16? | Ab/16? | Ebm/8? Fsus/8?'],
      ['Brass', 'Fanfare on the push', 'synth-brass', 'Bbm/6! Bbm/2. -/8 | Gb/6! Gb/2. -/8 | Ab/6! Ab/2. -/8 | Ebm/6! Ebm/2 Fsus/8!'],
      ['Melody', 'Long notes, late turns', 'stacked-lead', 'F5/10 Eb5/2 Db5/4 | Bb4/12 Db5/2 Eb5/2 | C5/10 Eb5/2 Ab5/4 | Gb5/6 F5/2 C5/8'],
    ],
  },
  {
    name: 'Lying Down', genre: 'Ambient', genres: ['Cinematic', 'Chill'], moods: ['Calm', 'Dreamy', 'Open'], bpm: 70, key: 'D',
    about: 'Nothing here insists on the beat. The chords share notes, so any two parts can overlap.',
    chords: { D9: 'D3 A3 E4 F#4', G: 'D3 B3 F#4 A4', Bm: 'D3 A3 C#4 F#4', A: 'E3 A3 D4 E4', d: 'F#4 A4 E5', g: 'F#4 B4 D5', b: 'F#4 A4 D5', a: 'E4 A4 D5', gm: 'D3 Bb3* F#4 A4' },
    parts: [
      ['Drums', 'Heartbeat, brushed', 'studio-kit', { [KICK]: '5--4 ---- ---- ----  5--4 ---- ---- ----', [RIDE]: '---- 3--- ---- 3---  ---- 3--- ---- 3-2-', [RIM]: '---- ---- ---- ----  ---- ---- 3--- ----' }],
      ['Drums', 'Slow half-time', 'boom-kit', { [KICK]: '7--- ---- ---- --4-  7--- ---- ---- ----', [SNARE]: '---- ---- 5--- ----  ---- ---- 5--- ----', [HAT]: '3--- 2--- 3--- 2---  3--- 2--- 3--- 2-2-' }],
      ['Percussion', 'Shakers like breath', 'percussion-kit', { [LONG]: '6--- ---- 7--- ----  6--- ---- 7--- ----', [WOOD]: '---- ---- ---- --6-  ---- ---- ---- ----', [CONGA_LOW]: '7--- ---- ---- ----  ---- ---- ---- -6--' }],
      ['Bass', 'One note a bar', 'sub-bass', 'D2/14? -/2 | G1/14? -/2 | B1/14? -/2 | A1/14? -/2'],
      ['Keys', 'Drops of piano', 'felt-piano', 'D9/8? A4/4? E5/4 | -/4 G/8? D5/4? | Bm/8? F#5/4 E5/4? | -/4 A/12?'],
      ['Pad', 'Swells every bar', 'warm-pad', 'D9/16? | G/16? | Bm/16? | A/16?'],
      ['Strings', 'The four chord darkens', 'string-ensemble', 'd/16? | g/16? | b/16? | gm/16?'],
      ['Melody', 'Music box, half remembered', 'music-box', 'F#5/6? E5/2 A4/8? | -/4 B4/4? D5/8? | C#5/6? D5/2? F#5/8? | E5/12? -/4'],
    ],
  },
];
