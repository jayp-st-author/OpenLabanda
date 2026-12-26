import { describe, expect, it } from 'vitest';
import { soundsLikeDrums, soundToDrums } from '../src/analysis/drums.ts';
import { instruments } from '../src/instruments/registry.ts';
import type { Note } from '../src/model/types.ts';
import { type Beat, BEATS, notesOf, secondsOf } from './drum-beats.ts';
import { each, RATE, render } from './instruments-render.ts';

const NAMES: Record<number, string> = { 36: 'kick', 38: 'snare', 42: 'closed hat', 46: 'open hat', 49: 'crash', 41: 'tom', 45: 'tom', 48: 'tom' };

/** Pairs every hit that was played with one that was heard at most 30 ms away, the same drum if there is one. */
function score(played: Note[], heard: Note[]) {
  const left = [...heard];
  const take = (n: Note, same: boolean) => {
    const i = left.findIndex((h) => Math.abs(h.start - n.start) < 0.03 && (!same || NAMES[h.pitch] === NAMES[n.pitch]));
    return i < 0 ? undefined : left.splice(i, 1)[0];
  };
  const rest = played.filter((n) => !take(n, true));
  const missed = rest.filter((n) => !take(n, false));
  return { played: played.length, missed: missed.length, invented: left.length, wrong: rest.length - missed.length };
}
type Score = ReturnType<typeof score>;
const sum = (all: Score[]): Score => all.reduce((a, b) => ({ played: a.played + b.played, missed: a.missed + b.missed, invented: a.invented + b.invented, wrong: a.wrong + b.wrong }));
const say = ({ played, missed, invented, wrong }: Score) => (
  `${played} hits, ${(100 * (played - missed) / played).toFixed(1)} % found, ${missed} missed, ${invented} invented (${(100 * invented / played).toFixed(1)} %), ${wrong} the wrong drum (${(100 * (1 - wrong / (played - missed))).toFixed(1)} % right)`);

describe('drums in a recording', () => {
  // The percussion kit has congas and shakers where the others have kicks and snares.
  // So have the orchestra and the sound effects, and the kits of beeps and noise don't sound like a drummer at all.
  const others = ['percussion-kit', 'orchestra-kit', 'effects-kit', 'pixel-kit', 'voltage-kit'];
  const kits = instruments.filter((i) => i.category === 'drums' && !others.includes(i.id));

  it.each(BEATS.map((b) => [b.name, b] as const))('are found with every kit: %s', async (_, beat) => {
    const notes = notesOf(beat);
    const scores = await each(kits, async (kit) => {
      const sound = await render(kit, secondsOf(beat), (node) => { for (const n of notes) node.play(n.pitch, n.velocity, n.start, n.duration); });
      expect(soundsLikeDrums(sound, RATE), kit.id).toBe(true);
      const heard = soundToDrums(sound, RATE);
      for (const n of heard) expect(n.velocity > 0 && n.velocity <= 1 && n.start >= 0).toBe(true);
      return score(notes, heard);
    });
    const all = sum(scores);
    console.log(`${beat.name}: ${say(all)}`);
    expect(scores.length).toBeGreaterThanOrEqual(6);
    expect(1 - all.missed / all.played).toBeGreaterThan(0.9);
    expect(all.invented / all.played).toBeLessThan(0.02);
    expect(1 - all.wrong / (all.played - all.missed)).toBeGreaterThan(0.95);
    // The dullest kit hides hats under its kick, so a single kit may do worse, but none may fall apart.
    for (const s of scores) {
      expect(1 - s.missed / s.played).toBeGreaterThan(0.7);
      expect(1 - s.wrong / (s.played - s.missed)).toBeGreaterThan(0.85);
    }
  }, 120_000);

  /** Hats as noise that fades 60 dB in so many seconds, over the kicks and snares of a kit. An open one is cut off by the next. */
  async function withHats(beat: Beat, closed: number, open: number): Promise<{ sound: Float32Array[]; notes: Note[] }> {
    const notes = notesOf(beat), hats = notes.filter((n) => n.pitch === 42 || n.pitch === 46);
    const kit = kits.find((k) => k.id === 'studio-kit')!;
    const sound = await render(kit, secondsOf(beat), (node) => { for (const n of notes) if (!hats.includes(n)) node.play(n.pitch, n.velocity, n.start, n.duration); });
    let [seed, last, before] = [1, 0, 0];
    hats.forEach((n, i) => {
      const from = Math.round(n.start * RATE), end = Math.round((hats[i + 1]?.start ?? secondsOf(beat)) * RATE), fall = Math.exp(-6.9 / ((n.pitch === 46 ? open : closed) * RATE));
      let level = 0.12 * n.velocity ** 1.4;
      for (let t = from; t < end; t++, level *= fall) {
        seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
        const noise = seed / 2 ** 31, bright = noise - 2 * last + before;
        [before, last] = [last, noise];
        for (const side of sound) side[t]! += (bright / 2) * level * Math.min(1, (t - from) / 20);
      }
    });
    return { sound, notes };
  }

  it.each([[0.06, 0.6], [0.12, 0.9], [0.18, 1.5], [0.25, 1.2]])('are told apart when closed hats last %f s and open ones %f s', async (closed, open) => {
    for (const beat of BEATS.filter((b) => ['rock', 'house', 'break'].includes(b.name))) {
      const { sound, notes } = await withHats(beat, closed, open);
      expect(soundsLikeDrums(sound, RATE), beat.name).toBe(true);
      const s = score(notes, soundToDrums(sound, RATE));
      expect(1 - s.missed / s.played, `${beat.name}: ${say(s)}`).toBeGreaterThan(0.9);
      expect(1 - s.wrong / (s.played - s.missed), `${beat.name}: ${say(s)}`).toBeGreaterThan(0.95);
      expect(s.invented / s.played, `${beat.name}: ${say(s)}`).toBeLessThan(0.05);
    }
  }, 60_000);

  it('are heard at the very start of a sound, and not made up where it begins with silence or fades in', async () => {
    const played = notesOf(BEATS[0]!).filter((n) => n.start < 2);
    const sound = await render(kits.find((k) => k.id === 'studio-kit')!, 2.2, (node) => { for (const n of played) node.play(n.pitch, n.velocity, n.start, n.duration); });
    const first = (sides: Float32Array[]) => soundToDrums(sides, RATE).filter((n) => n.start < 0.09).map((n) => n.pitch).sort();
    expect(first(sound.map((side) => side.slice(0.1 * RATE)))).toEqual([36, 42]);
    expect(first(sound)).toEqual([]);
    // The hit that is faded away isn't one, only what comes after it.
    expect(first(sound.map((side) => side.slice(0.42 * RATE).map((v, i) => v * Math.min(1, i / RATE / 0.2))))).toEqual([]);
  });

  it('are louder where they were struck harder', async () => {
    const [soft, hard] = [0.3, 0.9];
    const sound = await render(kits[0]!, 2.5, (node) => [soft, hard, soft, hard].forEach((v, i) => node.play(38, v, 0.1 + i * 0.5, 0.1)));
    const heard = soundToDrums(sound, RATE);
    expect(heard.map((n) => n.pitch)).toEqual([38, 38, 38, 38]);
    expect(heard[1]!.velocity).toBeGreaterThan(heard[0]!.velocity * 1.5);
    expect(heard[3]!.velocity).toBeGreaterThan(heard[2]!.velocity * 1.5);
  });

  it('are not found in silence, in nothing, or taken for them in a melody', async () => {
    expect(soundToDrums([new Float32Array(RATE)], RATE)).toEqual([]);
    expect(soundToDrums([], RATE)).toEqual([]);
    expect(soundsLikeDrums([], RATE)).toBe(false);
    expect(soundsLikeDrums([new Float32Array(3 * RATE)], RATE)).toBe(false);
    const melodic = ['grand-piano', 'saw-pluck', 'flute', 'electric-bass', 'air-pad'].map((id) => instruments.find((i) => i.id === id)).filter((i) => i !== undefined);
    expect(melodic.length).toBeGreaterThan(3);
    await each(melodic, async (def) => {
      const base = def.category === 'bass' ? 36 : 60;
      const sound = await render(def, 5, (node) => [0, 4, 7, 5, 2, 7, 12, 9].forEach((p, i) => node.play(base + p, 0.8, 0.1 + i * 0.6, 0.5)));
      expect(soundsLikeDrums(sound, RATE), def.id).toBe(false);
    });
  }, 60_000);

  it('are not taken for them in plucked notes that start with noise, or in noise that swells', () => {
    let seed = 1;
    const noise = () => { seed = (Math.imul(seed, 1664525) + 1013904223) | 0; return seed / 2 ** 31; };
    for (const [step, burst, ring] of [[0.125, 0.007, 0.13], [0.25, 0.003, 0.17], [0.5, 0.007, 0.27]] as const) {
      const pluck = new Float32Array(8 * RATE);
      for (let n = 0; n * step < 7.5; n++) {
        const hz = 110 * 2 ** ([0, 3, 7, 10, 12, 7, 5, 3][n % 8]! / 12), from = Math.round(n * step * RATE);
        for (let i = 0; i < RATE && from + i < pluck.length; i++) {
          const t = i / RATE;
          for (let h = 1; h < 12; h++) pluck[from + i]! += (0.2 / h) * Math.sin(2 * Math.PI * hz * h * t) * Math.exp((-t / ring) * (1 + 0.4 * h));
          pluck[from + i]! += 0.3 * noise() * Math.exp(-t / burst);
        }
      }
      expect(soundsLikeDrums([pluck], RATE), `a note every ${step} s`).toBe(false);
    }
    for (const seconds of [0.5, 1, 4]) {
      const swell = Float32Array.from({ length: 8 * RATE }, (_, i) => 0.4 * noise() * 10 ** (-3 * (1 - Math.sin((Math.PI * i) / RATE / seconds) ** 2)));
      expect(soundsLikeDrums([swell], RATE), `a swell of ${seconds} s`).toBe(false);
    }
  });

  it('are heard behind a long quiet intro', async () => {
    const beat = BEATS[0]!, notes = notesOf(beat);
    const sound = await render(kits[0]!, secondsOf(beat), (node) => { for (const n of notes) node.play(n.pitch, n.velocity, n.start, n.duration); });
    const late = sound.map((side) => { const out = new Float32Array(20 * RATE + side.length); out.set(side, 20 * RATE); return out; });
    expect(soundsLikeDrums(late, RATE)).toBe(true);
  });
});
