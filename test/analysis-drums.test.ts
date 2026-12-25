import { describe, expect, it } from 'vitest';
import { soundsLikeDrums, soundToDrums } from '../src/analysis/drums.ts';
import { instruments } from '../src/instruments/registry.ts';
import type { Note } from '../src/model/types.ts';
import { BEATS, notesOf, secondsOf } from './drum-beats.ts';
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
});
