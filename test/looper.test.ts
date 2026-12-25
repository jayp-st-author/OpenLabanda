/** Which loop plays from when to when. */
import { describe, expect, it } from 'vitest';
import { changedFrom, contextOf, heardBetween, intoRound, jump, lineAfter, moved, press, stateOf, stopFrom, type Stretch, timeOf } from '../src/engine/looper.ts';

const BAR = 2, BEAT = 0.5;
const on = (pad: string, from: number, to = Infinity): Stretch => ({ pad, from, to });

describe('lines', () => {
  it('are bars, beats or right now, and one that is reached counts', () => {
    expect([lineAfter(3.1, 'bar', BEAT, BAR), lineAfter(3.1, 'beat', BEAT, BAR), lineAfter(3.1, 'now', BEAT, BAR)]).toEqual([4, 3.5, 3.1]);
    expect([lineAfter(4, 'bar', BEAT, BAR), lineAfter(4 + 1e-9, 'bar', BEAT, BAR), lineAfter(4.001, 'bar', BEAT, BAR)]).toEqual([4, 4, 6]);
  });
  it('do not drift: after an hour a bar begins where it was counted from the start', () => {
    const bar = 240 / 142, clock = { at: 12345 / 44100, time: 0 };
    let t = 0;
    for (let n = 1; n <= 2130; n++) {
      t = lineAfter(t + 0.01, 'bar', bar / 4, bar);
      expect(t).toBe(n * bar);
    }
    expect(Math.round(contextOf(clock, t) * 44100)).toBe(Math.round(2130 * bar * 44100 + 12345));
    expect(timeOf(clock, contextOf(clock, t))).toBeCloseTo(t, 9);
    expect(intoRound(t, 4 * bar)).toBeCloseTo((2130 % 4) * bar, 6);
  });
});

describe('a press', () => {
  it('starts at the line, stops at the next one, and starts over', () => {
    let all = press([], 'a', 2);
    expect(all).toEqual([on('a', 2)]);
    all = press(all, 'a', 6);
    expect(all).toEqual([on('a', 2, 6)]);
    expect(press(all, 'a', 6)).toEqual([on('a', 2, 6), on('a', 6)]);
  });
  it('takes back a start that has not come yet, also when another kind of line is chosen meanwhile', () => {
    expect(press([on('a', 4)], 'a', 4)).toEqual([]);
    expect(press([on('a', 4)], 'a', 3.1)).toEqual([]);
    expect(press([on('a', 0, 4)], 'a', 3)).toEqual([on('a', 0, 3), on('a', 3)]);
  });
  it('stops its rivals at the same line, and nobody else', () => {
    expect(press([on('a', 0), on('b', 0), on('c', 4)], 'd', 4, ['a', 'c'])).toEqual([on('a', 0, 4), on('b', 0), on('d', 4)]);
    expect(stopFrom([on('a', 0), on('b', 4), on('c', 0, 2)], 4)).toEqual([on('a', 0, 4), on('c', 0, 2)]);
  });
  it('changes a pad only from where it does something else', () => {
    expect(changedFrom([on('a', 0)], [on('a', 0, 4)], 'a')).toBe(4);
    expect(changedFrom([on('a', 0, 4)], [on('a', 0, 4), on('a', 4)], 'a')).toBe(4);
    expect(changedFrom([on('a', 4)], [], 'a')).toBe(4);
    expect(changedFrom([on('a', 0), on('b', 0)], [on('a', 0), on('b', 0, 2)], 'a')).toBe(Infinity);
  });
});

it('a pad waits, plays, stops and is silent', () => {
  const states = (all: Stretch[], at: number[]) => at.map((t) => stateOf(all, 'a', t));
  expect(states([on('a', 2)], [1, 2, 9])).toEqual(['waiting', 'playing', 'playing']);
  expect(states([on('a', 2, 6)], [1, 3, 6])).toEqual(['waiting', 'stopping', 'silent']);
  expect(states([on('a', 0, 4), on('a', 4)], [3, 5])).toEqual(['waiting', 'playing']);
});

it('the looper goes along with a jump by whole bars, and says when that is not enough', () => {
  const clock = { at: 10, time: 8 };
  expect(jump(clock, 11, 9, BAR)).toEqual({ by: 0, fits: true });
  expect(jump(clock, 11, 1, BAR)).toEqual({ by: -8, fits: true });
  expect(jump(clock, 11, 1.7, BAR)).toEqual({ by: -8, fits: false });
  expect(moved([on('a', 8), on('b', 6, 10)], -8)).toEqual([on('a', 0), on('b', -2, 2)]);
  expect(moved([on('a', 8)], 0, 0.5)).toEqual([on('a', 4)]);
});

it('what was heard is cut to the recording, and knows how far into its round it was', () => {
  const all = [on('a', 0), on('b', 6, 10), on('c', 0, 2), on('d', 12)];
  expect(heardBetween(all, 2, 12, () => 8)).toEqual([{ pad: 'a', start: 2, duration: 10, into: 2 }, { pad: 'b', start: 6, duration: 4, into: 0 }]);
  expect(intoRound(8 - 1e-9, 8)).toBe(0);
});
