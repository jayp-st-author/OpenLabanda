/** The live player on an offline context that is paused half-way, so that every sample can be looked at. */
import { expect, test } from 'vitest';
import type { AudioStore } from '../src/engine/audio-store.ts';
import { Player } from '../src/engine/player.ts';
import type { Project } from '../src/model/types.ts';
import { audio, audioTrack, song, SR, standIns } from './engine-kit.ts';

const store = Object.assign(new Map([['a', audio(new Float32Array(8 * SR).fill(0.5))]]), { loadProject: async () => {} }) as unknown as AudioStore;
const long = song(audioTrack('t', [{ duration: 8 }]));
/** Playback begins this long after it is asked for: 50 ms, and on from there to a whole block. */
const LEAD = (18 * 128) / SR;

/** Plays from 0 for a second and calls `change` half-way, and `then` one processing block later. */
async function play(p: Project, change: (player: Player) => void = () => {}, then: typeof change = () => {}): Promise<Float32Array> {
  for (;;) {
    const ctx = new OfflineAudioContext(2, SR, SR);
    // The player waits for a context that isn't running, and this one only runs once it is all set up.
    Object.defineProperty(ctx, 'state', { value: 'running' });
    const player = new Player(store, { deps: standIns(), context: ctx as unknown as AudioContext });
    await player.setProject(p);
    await player.play(0);
    let paused = 0;
    for (const [i, act] of [change, then].entries()) {
      ctx.suspend(0.5 + (i * 128) / SR).then(() => {
        paused++;
        act(player);
        return ctx.resume();
      }).catch(() => {});
    }
    const out = await ctx.startRendering();
    player.stop();
    // Under Node a busy computer can miss the pause.
    if (paused < 2) continue;
    const data = new Float32Array(out.length);
    out.copyFromChannel(data, 0);
    return data;
  }
}
const range = (d: Float32Array, from: number) => {
  const part = d.subarray(Math.round(from * SR));
  return [part.reduce((a, b) => Math.min(a, b)), part.reduce((a, b) => Math.max(a, b))];
};

const to = (time: number) => (p: Player) => p.seek(time);
test.each<[string, (p: Player) => void]>([
  ['once', to(3)],
  ['twice at the same moment', (p) => { p.seek(3); p.seek(5); }],
])('seeking while playing goes over smoothly: %s', async (_, change) => {
  // The two fades may begin a sample apart.
  for (const v of range(await play(long, change), LEAD)) expect(v).toBeCloseTo(0.5, 2);
});

test('seeking again while still fading in doesn\'t click either', async () => {
  const d = (await play(long, to(3), to(5))).subarray(Math.round(LEAD * SR) + 1);
  // Three fades of 5 ms at once are the steepest this can get.
  expect(d.reduce((m, v, i) => Math.max(m, i ? Math.abs(v - d[i - 1]!) : 0), 0)).toBeLessThan((3 * 0.5) / (0.005 * SR));
  expect(d.at(-1)).toBe(0.5);
});

test('starting and looping don\'t fade', async () => {
  const d = await play({ ...long, loop: { start: 0, end: 0.3, enabled: true } });
  const first = Math.round(LEAD * SR);
  expect([d[first - 1], ...range(d, LEAD)]).toEqual([0, 0.5, 0.5]);
});

test('a new tempo goes on at the same beat without a break', async () => {
  let was = 0, now = 0;
  const slow = { ...long, bpm: long.bpm / 2 };
  const d = await play(long, (p) => {
    was = p.position;
    void p.setProject(slow);
    p.retime(2);
    now = p.position;
  });
  // It is there already, and playback joins at that beat a moment later.
  expect(now / 2 - was).toBeGreaterThanOrEqual(0);
  expect(now / 2 - was).toBeLessThan(0.06);
  // The two fades of 5 ms, and no silence between them.
  const [low, high] = range(d, LEAD);
  expect(low).toBeGreaterThan(0.35);
  expect(high).toBeLessThan(0.51);
});
