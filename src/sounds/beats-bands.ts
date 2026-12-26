/** The beats made from packs-bands.ts. How an arrangement is written down is in beats.ts. */
import type { BeatText } from './beats.ts';

const KICK = 36, RIM = 37, SNARE = 38, CLAP = 39, LOW = 41, HAT = 42, OPEN = 46, HIGH = 48, CRASH = 49, SHAKER = 70;
/** On top of the first bar of a section. */
const crash = { [CRASH]: '7--- ---- ---- ----' };
/** The last hit of a beat that ends on one. */
const end = { [KICK]: '9--- ---- ---- ----', [CRASH]: '7--- ---- ---- ----' };
/** A bar of eighths on one note or chord. */
const eighths = (a: string, count = 8): string => Array.from({ length: count }, (_, i) => `${a}/2${i % 4 === 0 ? '!' : i % 2 ? '?' : ''}`).join(' ');

export const bandTexts: BeatText[] = [
  {
    name: 'Your Jumper, Still', pack: 'Arms Folded', drive: 13.5,
    about: 'Two ringing strings under the verse, everything at once in the hook. The bridge starts from almost nothing.',
    chords: { Am: 'C3 E3 A3 D4', am: 'E4 A4 D5', a5: 'A2 E3 A3', orgg: 'D4 G4 B4' },
    tracks: [
      ['Drums', 'rock-kit', { db: -15, room: 0.08 }, {
        A: { loop: 'Verse' }, B: { loop: 'Chorus on the ride, half time' }, C: crash, Z: end,
        V: { [KICK]: '9--- ---- 9--- ----  9--- --7- 9--- ----', [RIM]: '---- 8--- ---- 8---  ---- 8--- ---- 8---', [HAT]: '7-5- 7-5- 7-5- 7-5-  7-5- 7-5- 7-5- 7-5-' },
        H: { [KICK]: '9--- --8- 9-8- ----  9--- --8- 9--- --7-', [SNARE]: '---- X--- ---- X---  ---- X--- ---- X---', [OPEN]: '7--- 7--- 7--- 7---  7--- 7--- 7--- 7---' },
        F: { [KICK]: '9--- ---- 9--- ----', [SNARE]: '---- X--- 8-8- ----', [HIGH]: '---- ---- ---- 88--', [LOW]: '---- ---- ---- --89' },
        S: { [KICK]: '9--- ---- ---- ----', [SNARE]: '---- X--- ---- ----' },
        T: { [KICK]: '9--- 9--- 9--- 9---', [LOW]: '6-6- 6-6- 7-7- 8-8-' },
      }],
      ['Tambourine', 'percussion-kit', { db: -16, pan: 0.35, room: 0.1 }, { A: { loop: 'Tambourine, two and four' } }],
      ['Bass', 'pick-bass', { db: -8 }, {
        A: { loop: 'Walks between chords' },
        V: 'C2/6! C2/2? C2/8 | B1/6! B1/2? B1/8 | E2/6! E2/2? E2/8 | D2/6! D2/2? D2/4 A1/2 B1/2',
        R: 'A1/16 | E2/16 | C2/16 | D2/8 D2/2 D2 D2 D2',
        Z: 'G1/16!',
      }],
      ['Ringing guitar', 'clean-guitar', { db: -15, pan: -0.35, room: 0.15, dip: 2 }, {
        A: { loop: 'Two strings keep ringing' }, R: 'Am/2! E3? A3? D4? Am/8? | E3/2! B3? D4? G4? Em/8? | C3/2! G3? D4? G4? C/8? | D3/2! A3? D4? G4? D/8?', Z: 'g5/16',
      }],
      ['Loud guitar', 'drive-guitar', { db: -18, pan: 0.4, room: 0.08, dip: 3 }, {
        A: { loop: 'Loud under the chorus' }, H: ['c5', 'g5', 'e5', 'd5'].map((c) => eighths(c)).join(' | '), Z: 'g5/16!',
      }],
      ['Organ', 'drawbar-organ', { db: -22, pan: 0.1, room: 0.2, dip: 4 }, { A: { loop: 'Organ holds on' }, R: 'am/16? | org/16? | org/16? | orgd/12? -/4' }],
      ['Lead', 'soft-lead', { db: -15, pan: 0.05, room: 0.25 }, {
        A: { loop: 'Lead stays high' },
        H: 'E5/4 D5/2 B4/2 D5/8 | D5/4 B4/2 A4/2 G4/8 | E5/4 G5/2 E5/2 D5/8 | D5/4 E5/2 D5/2 B4/4 A4/4',
      }],
    ],
    form: [
      ['Intro', 8, { 'Ringing guitar': 'A*2', Tambourine: '-4 A*4', Drums: '-7 F' }],
      ['Verse', 16, { Drums: 'V+C V*2 V/1 F V*3 V/1 S', Bass: 'V*4', 'Ringing guitar': 'A*4', Tambourine: '-8 A*8' }],
      ['Hook', 16, { Drums: 'H+C H*2 H/1 F H+C H*2 H/1 F', Tambourine: 'A*16', Bass: 'A*4', 'Ringing guitar': 'A*4', 'Loud guitar': 'A*2 H*2', Organ: 'A*4', Lead: 'A*2 H A' }],
      ['Verse 2', 12, { Drums: 'A+C A*2 A/1 F A A/1 S', Bass: 'V A V', 'Ringing guitar': 'A*3', Organ: '-4 A*2', Tambourine: 'A*12' }],
      ['Hook 2', 16, { Drums: 'H+C H*2 H/1 F B+C B*2 B/1 F', Tambourine: 'A*16', Bass: 'A*4', 'Ringing guitar': 'A*4', 'Loud guitar': 'H*2 A*2', Organ: 'A*4', Lead: 'H A H*2' }],
      ['Bridge', 8, { 'Ringing guitar': 'R*2', Bass: '-4 R', Organ: 'R*2', Drums: '-4 T*3 F' }],
      ['Hook 3', 8, { Drums: 'H+C H*2 H/1 F', Tambourine: 'A*8', Bass: 'A*2', 'Ringing guitar': 'A*2', 'Loud guitar': 'H*2', Organ: 'A*2', Lead: 'A H' }],
      ['Outro', 4, { Drums: 'V S Z', Bass: 'V/1-3 Z', 'Ringing guitar': 'A/1-3 Z', 'Loud guitar': '-3 Z' }],
    ],
  },
  {
    name: 'Landlord\'s Upstairs', pack: 'Elbows', drive: 13.3,
    about: 'Short, loud and over before anybody knocks. The guitar plays single hits in the verse, so your words get through.',
    chords: { fs5: 'F#2 C#3 F#3' },
    tracks: [
      ['Drums', 'rock-kit', { db: -19, room: 0.06 }, {
        A: { loop: 'Snare between every kick' }, B: { loop: 'Toms before the shout' }, C: crash, Z: end,
        V: { [KICK]: '9--- ---- 9-9- ----  9--- ---- 9-9- ----', [SNARE]: '---- X--- ---- X---  ---- X--- ---- X---', [HAT]: '9--- 8--- 9--- 8---  9--- 8--- 9--- 8---' },
        H: { [KICK]: '9--- 9--- 9--- 9---', [SNARE]: '--9- --9- --9- --X-', [OPEN]: '7--- 7--- 7--- 7---' },
        F: { [KICK]: '9--- ---- 9--- ----', [SNARE]: '--9- --9- 9-9- XXXX' },
        S: { [KICK]: '9--- ---- ---- ----', [SNARE]: '--X- ---- ---- ----' },
        T: { [LOW]: '8--- 8--- 8-8- 8---', [KICK]: '9--- ---- 9--- ----' },
      }],
      ['Claps', 'studio-kit', { db: -19, pan: 0.2, room: 0.15 }, { A: { loop: 'Claps for a crowd' } }],
      ['Bass', 'pick-bass', { db: -8 }, {
        A: { loop: 'Down strokes' }, H: { loop: 'Climbs into the four' },
        R: [eighths('F#1'), eighths('F#1'), eighths('D2'), eighths('E2')].join(' | '),
        Z: 'A1/16!',
      }],
      ['Left guitar', 'drive-guitar', { db: -13, pan: -0.55, room: 0.05, dip: 3 }, {
        A: { loop: 'Power chords, no pause' }, V: 'a5/2! -/14 | a5/2! -/6 a5/2 -/6 | d5/2! -/14 | e5/2! -/6 e5/2 -/6',
        R: [eighths('fs5'), eighths('fs5'), eighths('d5'), eighths('e5')].join(' | '), Z: 'a5/16!',
      }],
      ['Right guitar', 'crunch-guitar', { db: -17, pan: 0.55, room: 0.05, dip: 3 }, {
        A: { loop: 'Hit and let it ring' }, R: 'fs5/16! | fs5/12! fs5/2 fs5/2 | d5/16! | e5/12! e5/2 e5/2', Z: 'a5/16!',
      }],
      ['Lead', 'saw-lead', { db: -16, room: 0.15, dip: 2 }, {
        A: { loop: 'Shout along' },
        H: 'A4/4 C#5/4 E5/8 | A4/4 C#5/4 F#5/4 E5/4 | F#5/8 D5/4 F#5/4 | E5/8 G#5/4 E5/4',
      }],
    ],
    form: [
      ['Intro', 8, { 'Left guitar': 'A*2', 'Right guitar': '-4 A', Drums: '-4 T*3 F' }],
      ['Verse', 16, { Drums: 'V+C V*2 V/1 F V*3 V/1 F', Bass: 'A*4', 'Left guitar': 'V*2 A*2' }],
      ['Hook', 16, { Drums: 'H+C H*6 F H*6 B', Bass: 'H*4', 'Left guitar': 'A*4', 'Right guitar': 'A*4', Lead: '-8 A*2', Claps: '-8 A*4' }],
      ['Verse 2', 16, { Drums: 'A+C A*6 F V*3 V/1 S', Bass: 'A*2 H A', 'Left guitar': 'A*2 V*2', 'Right guitar': '-4 A -8' }],
      ['Hook 2', 16, { Drums: 'H+C H*6 F H*6 B', Bass: 'H*4', 'Left guitar': 'A*4', 'Right guitar': 'A*4', Lead: 'A H A H', Claps: '-8 A*4' }],
      ['Bridge', 16, { Drums: 'T*7 F V+C V*2 B', Bass: '-4 R*3', 'Left guitar': '-8 R*2', 'Right guitar': 'R*4', Claps: 'A*4 -8' }],
      ['Hook 3', 16, { Drums: 'H+C H*6 F H+C H*6 F', Bass: 'H*4', 'Left guitar': 'A*4', 'Right guitar': 'A*4', Lead: 'H*2 A H', Claps: 'A*8' }],
      ['Outro', 4, { Drums: 'H+C H F Z', Bass: 'A/1-2 A/4 Z', 'Left guitar': 'A/1-2 A/4 Z', 'Right guitar': 'A/1-2 A/4 Z' }],
    ],
  },
  {
    name: 'Wrong Floor, Stay', pack: 'Hips First', drive: 15.5,
    about: 'Close and dark in the verses, with the marimba waiting outside. The bridge drops to a guitar and a heartbeat.',
    chords: { A: 'E3 A3 C#4', a: 'E4 C#5 A5' },
    tracks: [
      ['Drums', 'dembow-kit', { db: -21, room: 0.05 }, {
        A: { loop: 'Three, three, two' }, B: { loop: 'Rough and fast' }, C: crash, Z: end,
        V: { [KICK]: '9--- ---- 9--- ----  9--- ---- 9--- ----', [RIM]: '---7 --7- ---7 --7-  ---7 --7- ---7 --7-' },
        F: { [KICK]: '9--- 9--- ---- ----', [SNARE]: '---8 --8- 8--8 --88' },
        S: { [KICK]: '9--- ---- ---- ----', [SNARE]: '---8 --8- ---- ----' },
        N: { [KICK]: '7--7 ---- ---- ----' },
      }],
      ['Bongos', 'percussion-kit', { db: -20, pan: 0.35, room: 0.1 }, { A: { loop: 'Bongo fills the gaps' } }],
      ['Bass', 'sub-bass', { db: -10 }, {
        A: { loop: 'With the snare, not the kick' },
        V: 'E2/14! F#2/2 | F#2/14! B1/2 | B1/14! A1/2 | G1/14! D2/2',
        R: 'G1/14 -/2 | A1/14 -/2 | B1/14 -/2 | F#1/10 -/6',
        Z: 'B1/16!',
      }],
      ['Plucks', 'square-pluck', { db: -19, pan: -0.3, room: 0.15, dip: 3 }, {
        A: { loop: 'Plucked chords' }, V: 'Em/3! -/11 Fsm/2? | Fsm/3! -/11 Bm/2? | Bm/3! -/11 G/2? | G/3! -/11 Em/2?',
      }],
      ['Guitar', 'nylon-guitar', { db: -15, pan: 0.3, room: 0.2, dip: 2 }, {
        A: { loop: 'Nylon, up high' }, R: 'G3/2 D4 B4 D4 G4 D4 B4 D4 | A3 E4 C#5 E4 A4 E4 C#5 E4 | B3 F#4 D5 F#4 B4 F#4 D5 F#4 | F#3 C#4 A4 C#4 F#4/8',
        Z: 'Bm/16',
      }],
      ['Dim pad', 'warm-pad', { db: -21, pan: -0.1, room: 0.25, dip: 4 }, { A: { loop: 'Dim light' }, R: 'g/16? | a/16? | bm/16? | fsm/12? -/4', Z: 'bm/16?' }],
      ['Marimba', 'marimba', { db: -14, pan: 0.05, room: 0.25 }, {
        A: { loop: 'Marimba hook' },
        H: 'E5/3 G5/3 F#5/2 E5/3 D5/3 B4/2 | C#5/3 A4/3 C#5/2 D5/2 C#5/4 -/2 | F#5/3 D5/3 B4/2 D5/3 C#5/3 B4/2 | D5/6 B4/2 A4/3 G4/3 -/2',
      }],
      ['Voices', 'choir-ooh', { db: -22, room: 0.35, dip: 3 }, { A: 'em/16? | fsm/16? | bm/16? | g/16?' }],
    ],
    form: [
      ['Intro', 4, { Guitar: 'A', 'Dim pad': 'A', Drums: '-3 F' }],
      ['Verse', 12, { Drums: 'V+C V*2 V/1 F A*3 S', Bass: 'V*2 A', Plucks: 'V*3', Bongos: '-8 A*2' }],
      ['Hook', 8, { Drums: 'A+C A*6 F', Bongos: 'A*4', Bass: 'A*2', Plucks: 'A*2', Marimba: 'A H', 'Dim pad': 'A*2' }],
      ['Verse 2', 12, { Drums: 'V+C V A*3 F V V/1 S', Bass: 'V A V', Plucks: 'V*3', Guitar: '-4 A*2', Bongos: '-4 A*4' }],
      ['Hook 2', 8, { Drums: 'B+C B*2 B/1 F', Bongos: 'A*4', Bass: 'A*2', Plucks: 'A*2', Marimba: 'H A', 'Dim pad': 'A*2', Voices: 'A*2' }],
      ['Bridge', 8, { Guitar: 'R*2', Bass: 'R*2', 'Dim pad': '-4 R', Drums: 'N*4 V V/1 F' }],
      ['Hook 3', 8, { Drums: 'A+C A*3 B B/1 F', Bongos: 'A*4', Bass: 'A*2', Plucks: 'A*2', Marimba: 'H*2', Guitar: 'A*2', 'Dim pad': 'A*2', Voices: 'A*2' }],
      ['Outro', 4, { Drums: 'A*2 S Z', Bass: 'A/1-3 Z', Guitar: 'A/1-3 Z', 'Dim pad': 'A/1-3 Z', Marimba: 'A/1-2 -2' }],
    ],
  },
  {
    name: 'Auntie Goes First', pack: 'Small Steps', drive: 16.8,
    about: 'Everybody knows the steps by the second hook. The trumpets wait until you have finished your line.',
    chords: { Fm: 'Ab4 C5 F5', Bb7: 'F4 Bb4 D5', Eb: 'G4 Bb4 Eb5', fm: 'C3 Ab3 F4', bb: 'Bb2 F3 D4', eb: 'Eb3 Bb3 G4', one: 'C3 G3 C4 Eb4' },
    tracks: [
      ['Drums', 'studio-kit', { db: -12, room: 0.08 }, {
        A: { loop: 'Bell on the beat' }, B: { loop: 'Fuller, for the chorus' }, C: crash, Z: end,
        V: { [KICK]: '9--- ---- 9--- ----', [RIM]: '---- 6--- ---- 6---', [SHAKER]: '6-45 6-45 6-45 6-45' },
        F: { [KICK]: '9--- ---- ---- ----', [SNARE]: '---- 6--- 7-77 ----', [HIGH]: '---- ---- ---- 7-7-', [LOW]: '---- ---- ---- -7-8' },
        S: { [KICK]: '9--- ---- ---- ----', [RIM]: '---- 7--- ---- ----' },
      }],
      ['Scraper', 'percussion-kit', { db: -18, pan: 0.35, room: 0.1 }, { A: { loop: 'Scraper and low drum' } }],
      ['Bass', 'electric-bass', { db: -10 }, {
        A: { loop: 'Long, short, short' },
        V: 'C2/4! -/4 G1/4 -/4 | G1/4! -/4 D2/4 -/4 | G1/4! -/4 B1*/4 -/4 | C2/4! -/4 G1/4 -/4',
        R: 'F1/4! Ab1/2. C2/2. F1/4! Ab1/2. C2/2. | Bb1/4! D2/2. F2/2. Bb1/4! D2/2. F2/2. | Eb2/4! G2/2. Bb2/2. Eb2/4! D2/2. C2/2. | G1/4! B1*/2. D2/2. G1/2 -/6',
        Z: 'C2/2! G1/2 C2/12',
      }],
      ['Organ', 'reed-organ', { db: -18, pan: -0.3, room: 0.1, dip: 3 }, {
        A: { loop: 'Squeezed between beats' }, R: ['Fm', 'Bb7', 'Eb', 'G7'].map((c) => `-/2 ${c}/2.! `.repeat(4)).join('| '),
      }],
      ['Guitar', 'nylon-guitar', { db: -20, pan: 0.3, room: 0.12, dip: 2 }, {
        A: { loop: 'Bass note, then strum' },
        R: 'F3/4! fm/2? fm/2 C3/4! fm/2? fm/2 | Bb2/4! bb/2? bb/2 F3/4! bb/2? bb/2 | Eb3/4! eb/2? eb/2 Bb2/4! eb/2? eb/2 | G2/4! g7/2? g7/2 g7/2! -/6',
        Z: 'one/16',
      }],
      ['Clarinet', 'clarinet', { db: -16, pan: -0.1, room: 0.2 }, {
        A: { loop: 'Clarinet leads the way' },
        H: 'Eb5/2 D5/2 C5/2 G4/2 C5/4 Eb5/4 | D5/2 C5/2 B4*/2 G4/2 B4*/4 D5/4 | F5/2 D5/2 B4*/2 D5/2 F5/4 D5/4 | Eb5/4 C5/2 G4/2 C5/4 -/4',
        R: 'Ab4/4 C5/4 F5/6 Eb5/2 | D5/4 Bb4/4 F4/8 | G4/4 Bb4/4 Eb5/6 D5/2 | B4*/4 D5/4 G4/2 -/6',
        Z: 'C5/16',
      }],
      ['Trumpets', 'mariachi-trumpets', { db: -20, pan: 0.15, room: 0.2 }, {
        A: { loop: 'Two trumpets reply' }, H: '-/8 G4+C5/2. G4+C5/2. C5+Eb5/4 | -/8 D5+F5/2. D5+F5/2. B4*+D5/4 | -/8 F5/2. D5+F5/2. B4*+D5/4 | -/8 C5+Eb5/2. D5+F5/2. C5+Eb5/4', Z: 'C5+Eb5/2! -/14',
      }],
      ['Accordion', 'button-accordion', { db: -20, pan: -0.4, room: 0.15, dip: 3 }, { A: 'Cm/12? -/4 | G7/12? -/4 | G7/12? -/4 | Cm/12? -/4', H: 'Eb5/2. C5/2. G4/2. C5/2. Eb5/4 -/4 | D5/2. B4*/2. G4/2. B4*/2. D5/4 -/4 | F5/2. D5/2. B4*/2. D5/2. F5/4 -/4 | Eb5/2. D5/2. C5/2. B4*/2. C5/4 -/4' }],
    ],
    form: [
      ['Intro', 8, { Guitar: 'A*2', Scraper: '-2 A*3', Clarinet: '-4 A', Drums: '-7 F' }],
      ['Verse', 8, { Drums: 'V+C V*6 F', Bass: 'V*2', Guitar: 'A*2', Scraper: '-4 A*2' }],
      ['Hook', 8, { Drums: 'B+C B*2 B/1 F', Scraper: 'A*4', Bass: 'A*2', Organ: 'A*2', Guitar: 'A*2', Clarinet: 'A H', Trumpets: 'A*2' }],
      ['Verse 2', 8, { Drums: 'A+C A*6 S', Bass: 'V A', Guitar: 'A*2', Accordion: '-4 A', Trumpets: '-4 A', Scraper: 'A*4' }],
      ['Hook 2', 8, { Drums: 'B+C B*2 B/1 F', Scraper: 'A*4', Bass: 'A*2', Organ: 'A*2', Guitar: 'A*2', Clarinet: 'H A', Trumpets: 'H*2', Accordion: '-4 H' }],
      ['Bridge', 8, { Drums: 'V*7 F', Bass: 'R*2', Guitar: 'R*2', Organ: '-4 R', Clarinet: '-4 R' }],
      ['Hook 3', 8, { Drums: 'B+C B A*3 F', Scraper: 'A*4', Bass: 'A*2', Organ: 'A*2', Guitar: 'A*2', Clarinet: 'A H', Trumpets: 'H*2', Accordion: 'H*2' }],
      ['Outro', 4, { Drums: 'A*2 F Z', Bass: 'A/1-3 Z', Guitar: 'A/1-3 Z', Clarinet: 'H/1-3 Z', Trumpets: '-3 Z', Scraper: 'A -2' }],
    ],
  },
  {
    name: 'Sand in Everything', pack: 'Pulled onto the Floor', drive: 17.5,
    about: 'Sunny from the first strum. The lift holds its breath before each hook, and the last one brings the whole street.',
    chords: { Dm: 'F3 A3 D4 E4', G: 'F3 G3 B3 D4', dm: 'F4 A4 D5', g: 'G4 B4 D5', Em: 'E3 G3 B3 D4', em: 'E4 G4 B4', one: 'C3 G3 C4 E4' },
    tracks: [
      ['Drums', 'studio-kit', { db: -12.5, room: 0.06 }, {
        A: { loop: 'Radio beat' }, B: { loop: 'Kick with a skip' }, C: crash, Z: end,
        V: { [KICK]: '9--- --7- 9--- ----  9--- --7- 9--- ----', [RIM]: '---- 7--- ---- 7---  ---- 7--- ---7 ----', [SHAKER]: '5-43 5-43 5-43 5-43  5-43 5-43 5-43 5-43' },
        P: { [KICK]: '9--- 9--- 9--- 9---', [CLAP]: '---- 6--- ---- 6---' },
        F: { [KICK]: '9--- ---- ---- ----', [SNARE]: '---- 9--- 77-7 --88', [HIGH]: '---- ---- ---- 8---' },
        S: { [KICK]: '9--- ---- ---- ----', [CLAP]: '---- 8--- ---- ----' },
      }],
      ['Claves and congas', 'percussion-kit', { db: -19, pan: 0.35, room: 0.12 }, { A: { loop: 'Claves lead, congas follow' } }],
      ['Bass', 'electric-bass', { db: -10 }, {
        A: { loop: 'Arrives early' },
        V: 'C2/6! -/4 G1/2? C2/2 -/2 | A1/6! -/4 E1/2? A1/2 -/2 | F1/6! -/4 C2/2? F1/2 -/2 | E1/6! -/4 B1/2? E1/2 -/2',
        P: 'D2/14! -/2 | E2/14! -/2 | F2/14! -/2 | G1/8! -/8',
        R: 'F1/8 C2/8 | G1/8 D2/8 | E1/8 B1/8 | A1/8 E2/8',
        Z: 'C2/16!',
      }],
      ['Guitar', 'nylon-guitar', { db: -22, pan: -0.35, room: 0.12, dip: 2 }, {
        A: { loop: 'Strummed, up on the end' },
        P: 'Dm/4! Dm/2? Dm/4 Dm/2? Dm/2 Dm/2? | Em/4! Em/2? Em/4 Em/2? Em/2 Em/2? | F/4! F/2? F/4 F/2? F/2 F/2? | G/8! -/8',
        R: 'F/16? | G/16? | Em/16? | Am/16?', Z: 'one/16',
      }],
      ['Piano', 'bright-piano', { db: -17, pan: 0.2, room: 0.15, dip: 3 }, {
        A: { loop: 'Piano in octaves' }, R: 'f/8? A4/4 C5/4 | g/8? B4/4 D5/4 | em/8? G4/4 B4/4 | am/8? C5/4 E5/4',
      }],
      ['Horns', 'brass-section', { db: -19, pan: 0.1, room: 0.18, dip: 2 }, { A: { loop: 'Bright on the off-beat' }, P: '-/16 | -/16 | -/16 | g/2.! g/2. g/4! -/8', Z: 'c/2! -/14' }],
      ['Steel pan', 'steel-pan', { db: -16, pan: -0.1, room: 0.25 }, {
        A: { loop: 'Easy to hum' },
        H: 'E5/2 G5/4 E5/2 D5/4 C5/4 | C5/2 E5/4 D5/2 C5/4 A4/4 | A4/2 C5/4 F5/2 E5/4 C5/4 | D5/6 B4/2 G#4*/4 -/4',
      }],
      ['Ukulele', 'island-ukulele', { db: -20, pan: 0.45, room: 0.12, dip: 2 }, { A: ['c', 'am', 'f', 'e7'].map((c) => `-/2 ${c}/2. -/2 ${c}/1. ${c}/1? -/2 ${c}/2. -/2 ${c}/2.`).join(' | ') }],
    ],
    form: [
      ['Intro', 8, { Guitar: 'A*2', 'Claves and congas': '-4 A*2', 'Steel pan': '-4 A', Drums: '-7 F' }],
      ['Verse', 12, { Drums: 'V+C V*2 V/1 F V V/1 F', Bass: 'V*3', Guitar: 'A*3', 'Claves and congas': '-4 A*4' }],
      ['Lift', 4, { Drums: 'P*3 S', Bass: 'P', Guitar: 'P', Horns: 'P' }],
      ['Hook', 8, { Drums: 'A+C A*2 A/1 F', 'Claves and congas': 'A*4', Bass: 'A*2', Guitar: 'A*2', Piano: 'A*2', Horns: 'A*2', 'Steel pan': 'A H' }],
      ['Verse 2', 8, { Drums: 'V+C V B B/1 F', Bass: 'V A', Guitar: 'A*2', Ukulele: 'A*2', 'Claves and congas': 'A*4' }],
      ['Lift 2', 4, { Drums: 'P*3 S', Bass: 'P', Guitar: 'P', Horns: 'P', 'Claves and congas': 'A A/1 -' }],
      ['Hook 2', 8, { Drums: 'B+C B*2 B/1 F', 'Claves and congas': 'A*4', Bass: 'A*2', Guitar: 'A*2', Piano: 'A*2', Horns: 'A*2', Ukulele: 'A*2', 'Steel pan': 'H A' }],
      ['Bridge', 8, { Bass: 'R*2', Guitar: 'R*2', Piano: '-4 R', Drums: '-4 P*3 F' }],
      ['Hook 3', 8, { Drums: 'B+C A B A/1 F', 'Claves and congas': 'A*4', Bass: 'A*2', Guitar: 'A*2', Piano: 'A*2', Horns: 'A*2', Ukulele: 'A*2', 'Steel pan': 'H*2' }],
      ['Outro', 4, { Drums: 'A F Z', Bass: 'A/1-3 Z', Guitar: 'A/1-3 Z', Horns: '-3 Z', 'Steel pan': 'A/1-2 -2' }],
    ],
  },
];
