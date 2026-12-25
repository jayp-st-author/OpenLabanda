/**
 * Random edits in made-up imported songs, the same ones each time. Whatever an edit doesn't touch has to keep the sound of
 * the finished mix; edits-kit.ts says what is measured, and against what. Songs and edits here once went wrong, or
 * have many kinds of tracks. To look for more, run other numbers.
 */
import { expect, test } from 'vitest';
import { usableMix } from '../src/model/ops.ts';
import { check, checkWays, dice, editSong, fast, makeSong } from './edits-kit.ts';

test.each([[45, [2], true], [43, [9, 11], false]] as const)('made-up song %i', (number, edits, ways) => fast(async () => {
  const s = await makeSong(number);
  expect(usableMix(s.p)).toBeTruthy();
  for (const edit of edits) {
    const seed = number * 1000 + edit;
    const edited = await editSong(s, seed, edit % 3 ? 1 : 2 + (edit % 4));
    const about = `song ${number}, edit ${edit}: ${edited.names.join(' + ')}`;
    expect((await check(s, edited)).findings, about).toEqual([]);
    if (!ways) continue;
    for (const [way, { db }] of Object.entries(await checkWays(s, edited, dice(seed), ['middle', 'groups', 'live']))) expect(db, `${about}, ${way}`).toBeLessThan(-60);
  }
}), 30_000);
