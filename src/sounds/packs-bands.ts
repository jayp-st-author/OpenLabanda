/** Packs for bands and dance floors with a band on them. All written for this app. How they are written down is in score.ts. */
import type { PackText } from './score.ts';

const KICK = 36, RIM = 37, SNARE = 38, CLAP = 39, LOW = 41, HAT = 42, OPEN = 46, HIGH = 48, SHAKER = 70;
/** On the percussion kit. */
const SHORT = 42, LONG = 46, TAMBOURINE = 54, BONGO = 60, BONGO_LOW = 61, MUTED = 62, CONGA = 63, CONGA_LOW = 64, CLAVES = 75;

const eighths = (a: string, count = 8): string => Array.from({ length: count }, (_, i) => `${a}/2${i % 4 === 0 ? '!' : i % 2 ? '?' : ''}`).join(' ');

export const bandPacks: PackText[] = [
  {
    name: 'Arms Folded', genre: 'Indie rock', genres: ['Rock', 'Alternative'], moods: ['Bittersweet', 'Bright', 'Driving'], bpm: 132, key: 'G',
    about: 'The guitar keeps the same two top notes ringing while the bass changes what they mean.',
    chords: { C: 'C3 G3 D4 G4', GB: 'B2 G3 D4 G4', Em: 'E3 B3 D4 G4', D: 'D3 A3 D4 G4', c5: 'C3 G3 C4', g5: 'G2 D3 G3', e5: 'E2 B2 E3', d5: 'D3 A3 D4', org: 'E4 G4 D5', orgb: 'D4 G4 B4', orgd: 'D4 F#4 A4' },
    parts: [
      ['Drums', 'Verse', 'rock-kit', 'Straight rock'],
      ['Drums', 'Chorus on the ride, half time', 'rock-kit', 'Half-time rock'],
      ['Percussion', 'Tambourine, two and four', 'percussion-kit', { [TAMBOURINE]: '4-3- 9-3- 4-3- 9-3-', [LONG]: '---- ---- ---- --4-' }],
      ['Bass', 'Walks between chords', 'pick-bass', 'C2/2! C2 C2 C2 C2 C2 C2 B1 | B1! B1 B1 B1 B1 B1 D2 D2 | E2! E2 E2 E2 E2 E2 E2 D2 | D2! D2 D2 D2 D2 D2 A1 B1'],
      ['Guitar', 'Two strings keep ringing', 'clean-guitar', 'C3/2! G3 D4 G4 D4 G3 G4 D4 | B2! G3 D4 G4 D4 G3 G4 D4 | E3! B3 D4 G4 D4 B3 G4 D4 | D3! A3 D4 G4 D4 A3 G4 F#4'],
      ['Guitar', 'Loud under the chorus', 'drive-guitar', 'c5/6! c5/2? c5/4 c5/4 | g5/6! g5/2? g5/4 g5/4 | e5/6! e5/2? e5/4 e5/4 | d5/6! d5/2? d5/4 d5/4'],
      ['Keys', 'Organ holds on', 'drawbar-organ', 'org/16? | orgb/16? | org/16? | orgd/16?'],
      ['Melody', 'Lead stays high', 'soft-lead', 'D5/6 E5/2 D5/4 B4/4 | D5/6 G5/2 D5/8 | B4/4 D5/4 E5/6 D5/2 | A4/8 B4/4 -/4'],
    ],
  },
  {
    name: 'Elbows', genre: 'Punk', genres: ['Rock'], moods: ['Angry', 'Fast', 'Loud'], bpm: 184, key: 'A',
    about: 'Three chords. The guitars and basses have no major or minor in them, so they fit a song in either.',
    chords: { a5: 'A2 E3 A3', d5: 'D3 A3 D4', e5: 'E2 B2 E3' },
    parts: [
      ['Drums', 'Snare between every kick', 'rock-kit', 'Punk'],
      ['Drums', 'Toms before the shout', 'rock-kit', { [KICK]: '9--- 9--- 9--- 9---  9--- 9--- 9--- 9---', [SNARE]: '9-9- 9-9- 9-9- 9-9-  ---- ---- ---- X-X-', [LOW]: '---- ---- ---- ----  9-9- 9-9- 9-9- ----', [HIGH]: '---- ---- ---- ----  7--- 7--- 7--- ----' }],
      ['Percussion', 'Claps for a crowd', 'studio-kit', { [CLAP]: '---- 9--- ---- 9---  ---- 9--- 7-8- 9---' }],
      ['Bass', 'Down strokes', 'pick-bass', `${eighths('A1')} | ${eighths('A1')} | ${eighths('D2')} | ${eighths('E2')}`],
      ['Bass', 'Climbs into the four', 'pick-bass', `${eighths('A1')} | ${eighths('A1', 4)} A1/2 B1 B1 E2 | ${eighths('D2')} | ${eighths('E2', 4)} E2/2 D2 B1 B1`],
      ['Guitar', 'Power chords, no pause', 'drive-guitar', `${eighths('a5')} | ${eighths('a5')} | ${eighths('d5')} | ${eighths('e5')}`],
      ['Guitar', 'Hit and let it ring', 'drive-guitar', 'a5/16! | a5/12! a5/2 a5/2 | d5/16! | e5/12! e5/2 e5/2'],
      ['Melody', 'Shout along', 'saw-lead', 'E5/4 C#5/4 A4/4 C#5/4 | E5/6 F#5/2 E5/4 -/4 | F#5/4 D5/4 A4/4 D5/4 | E5/4 D5/4 B4/4 -/4'],
    ],
  },
  {
    name: 'Hips First', genre: 'Reggaeton', genres: ['Dembow', 'Latin'], moods: ['Dark', 'Confident', 'Romantic'], bpm: 94, key: 'Bm',
    about: 'The chords change on the last push of the bar before, a moment sooner than you expect.',
    chords: { Em: 'G3 B3 E4', Fsm: 'F#3 A3 C#4', Bm: 'F#3 B3 D4', G: 'G3 B3 D4', em: 'E4 B4 G5', fsm: 'F#4 C#5 A5', bm: 'D4 B4 F#5', g: 'D4 B4 G5' },
    parts: [
      ['Drums', 'Three, three, two', 'boom-kit', 'Reggaeton'],
      ['Drums', 'Rough and fast', 'club-kit', 'Dembow'],
      ['Percussion', 'Bongo fills the gaps', 'percussion-kit', { [BONGO]: '6-5- --7- 6-5- --7-  6-5- --7- 6-5- 7-77', [BONGO_LOW]: '---7 ---- ---7 ----  ---7 ---- ---7 ----', [SHORT]: '5-4- 5-4- 5-4- 5-4-  5-4- 5-4- 5-4- 5-4-' }],
      ['Bass', 'With the snare, not the kick', 'sub-bass', 'E2/3! E2/3 E2/2 E2/3 E2/3 F#2/2 | F#2/3! F#2/3 F#2/2 F#2/3 F#2/3 B1/2 | B1/3! B1/3 B1/2 B1/3 B1/3 A1/2 | G1/3! G1/3 G1/2 G1/3 G1/3 D2/2'],
      ['Synth', 'Plucked chords', 'square-pluck', 'Em/3! Em/3 Em/2. Em/3 Em/3 Fsm/2 | Fsm/3! Fsm/3 Fsm/2. Fsm/3 Fsm/3 Bm/2 | Bm/3! Bm/3 Bm/2. Bm/3 Bm/3 G/2 | G/3! G/3 G/2. G/3 G/3 Em/2'],
      ['Guitar', 'Nylon, up high', 'nylon-guitar', 'E4/3 G4/3 B4/2 G4/3 B4/3 A4/2 | F#4/3 A4/3 C#5/2 A4/3 C#5/3 D5/2 | B4/3 D5/3 F#5/2 D5/3 B4/3 A4/2 | G4/3 B4/3 D5/2 B4/3 G4/3 F#4/2'],
      ['Pad', 'Dim light', 'warm-pad', 'em/16? | fsm/16? | bm/16? | g/16?'],
      ['Melody', 'Marimba hook', 'marimba', 'B4/3 E5/3 D5/2 B4/3 G4/3 A4/2 | A4/3 C#5/3 B4/2 A4/6 -/2 | F#4/3 B4/3 D5/2 C#5/3 B4/3 A4/2 | B4/6 D5/2 G4/6 -/2'],
    ],
  },
  {
    name: 'Small Steps', genre: 'Cumbia', genres: ['Latin'], moods: ['Playful', 'Sunny', 'Nostalgic'], bpm: 92, key: 'Cm',
    about: 'Home, away for two bars, home again. Scraper on every beat, chords only between them.',
    chords: { Cm: 'G4 C5 Eb5', G7: 'F4 B4* D5', cm: 'C3 G3 Eb4', g7: 'B2* G3 F4' },
    parts: [
      ['Drums', 'Bell on the beat', 'studio-kit', 'Cumbia'],
      ['Drums', 'Fuller, for the chorus', 'studio-kit', { [KICK]: '9--- ---- 9--- ----  9--- ---- 9--- --5-', [SNARE]: '---- 6--- ---- 6---  ---- 6--- ---- 6-55', [HAT]: '7-45 7-45 7-45 7-45  7-45 7-45 7-45 7---', [LOW]: '---- --7- ---- --8-  ---- --7- ---- --8-', [OPEN]: '---- ---- ---- ----  ---- ---- ---- 5---' }],
      ['Percussion', 'Scraper and low drum', 'percussion-kit', { [LONG]: '8--- 8--- 8--- 8---  8--- 8--- 8--- 8---', [SHORT]: '--56 --56 --56 --56  --56 --56 --56 --56', [CONGA_LOW]: '---- --8- ---- --8-  ---- --8- ---- 6-8-', [MUTED]: '---- 6--- ---- 6---  ---- 6--- ---- ----' }],
      ['Bass', 'Long, short, short', 'electric-bass', 'C2/4! Eb2/2. G2/2. C2/4! Eb2/2. G2/2. | G1/4! B1*/2. D2/2. G1/4! B1*/2. D2/2. | G1/4! B1*/2. D2/2. F2/4! D2/2. B1*/2. | C2/4! Eb2/2. G2/2. C2/4! G1/2. B1*/2.'],
      ['Keys', 'Squeezed between beats', 'reed-organ', `${'-/2 Cm/2.! '.repeat(4)}| ${'-/2 G7/2.! '.repeat(4)}| ${'-/2 G7/2.! '.repeat(4)}| ${'-/2 Cm/2.! '.repeat(4)}`],
      ['Guitar', 'Bass note, then strum', 'nylon-guitar', 'C3/4! cm/2? cm/2 G2/4! cm/2? cm/2 | G2/4! g7/2? g7/2 D3/4! g7/2? g7/2 | G2/4! g7/2? g7/2 D3/4! g7/2? g7/2 | C3/4! cm/2? cm/2 G2/4! cm/2? cm/2'],
      ['Melody', 'Clarinet leads the way', 'clarinet', 'G4/2 C5/2 Eb5/2 D5/2 C5/4 G4/4 | F4/2 B4*/2 D5/2 F5/2 D5/4 B4*/4 | F5/2 Eb5/2 D5/2 C5/2 B4*/4 G4/4 | C5/6 D5/2 C5/4 -/4'],
      ['Brass', 'Two trumpets reply', 'trumpet', '-/16 | -/8 D5+F5/2. D5+F5/2. D5+F5/4 | -/16 | -/8 C5+Eb5/2. D5+F5/2. C5+Eb5/4'],
    ],
  },
  {
    name: 'Pulled onto the Floor', genre: 'Latin pop', genres: ['Pop', 'Latin'], moods: ['Sunny', 'Upbeat', 'Romantic'], bpm: 112, key: 'C',
    about: 'Bright until the last bar, where one borrowed note lifts it back to the start.',
    chords: { C: 'E3 G3 C4 G4', Am: 'E3 A3 C4 G4', F: 'F3 A3 C4 G4', E7: 'E3 G#3* D4 E4', c: 'E4 G4 C5', am: 'E4 A4 C5', f: 'F4 A4 C5', e7: 'E4 G#4* D5' },
    parts: [
      ['Drums', 'Radio beat', 'studio-kit', 'Pop'],
      ['Drums', 'Kick with a skip', 'house-kit', { [KICK]: '9--- --7- 9--- --7-  9--- --7- 9--- --7-', [RIM]: '---7 ---- ---7 ----  ---7 ---- ---7 --6-', [CLAP]: '---- 8--- ---- 8---  ---- 8--- ---- 8---', [SHAKER]: '6-54 6-54 6-54 6-54  6-54 6-54 6-54 6-54' }],
      ['Percussion', 'Claves lead, congas follow', 'percussion-kit', { [CLAVES]: '9--9 --9- ---- ----  --9- 9--- ---- ----', [CONGA]: '---- ---- ---- 7-7-  ---- ---- ---- 7-7-', [MUTED]: '5-5- 7-5- 5-5- ----  5-5- 7-5- 5-5- ----', [CONGA_LOW]: '---- ---- ---7 ----  ---- ---- ---7 ----' }],
      ['Bass', 'Arrives early', 'electric-bass', 'C2/6! G2/4 G2/2? A1/4 | A1/6! E2/4 E2/2? F1/4 | F1/6! C2/4 C2/2? E2/4 | E2/6! B1/4 G#1*/2 E1/4'],
      ['Guitar', 'Strummed, up on the end', 'nylon-guitar', 'C/4! C/2? C/4 C/2? C/2 C/2? | Am/4! Am/2? Am/4 Am/2? Am/2 Am/2? | F/4! F/2? F/4 F/2? F/2 F/2? | E7/4! E7/2? E7/4 E7/2? E7/2 E7/2?'],
      ['Keys', 'Piano in octaves', 'bright-piano', 'C4+C5/3 E4+E5/3 G4+G5/4 E4+E5/2. C4+C5/2. -/2 | A3+A4/3 C4+C5/3 E4+E5/4 C4+C5/2. A3+A4/2. -/2 | F4+F5/3 A4+A5/3 C5+C6/4 A4+A5/2. F4+F5/2. -/2 | E4+E5/3 G#4*+G#5*/3 B4+B5/4 G#4*+G#5*/2. E4+E5/2. -/2'],
      ['Brass', 'Bright on the off-beat', 'brass-section', '-/6 c/2.! -/2 c/4 -/2 | -/6 am/2.! -/2 am/4 -/2 | -/6 f/2.! -/2 f/4 -/2 | e7/6! -/2 e7/2. e7/2. e7/4!'],
      ['Melody', 'Easy to hum', 'steel-pan', 'G4/2 E5/4 D5/2 C5/4 -/4 | A4/2 C5/4 B4/2 A4/4 G4/4 | A4/2 C5/4 D5/2 C5/4 A4/4 | B4/6 D5/2 E5/4 -/4'],
    ],
  },
];
