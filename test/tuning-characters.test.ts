import { expect, test } from 'vitest';
import { createAutoPitch } from '../src/effects/autopitch.ts';
import { CHARACTER_GROUPS, characters, withCharacter, withoutCharacter } from '../src/effects/characters.ts';
import { effectById, resolveParams } from '../src/effects/registry.ts';
import { fft, twiddles } from '../src/engine/fft.ts';
import { newProject, newTrack } from '../src/model/ops.ts';
import { validateProject } from '../src/storage/validate.ts';
import { SR, db, render, samples } from './effects-helpers.ts';
import { line, peak, plain, rms } from './tuning-kit.ts';

test('there are 24, six in each group, made of real effects, and a song keeps them', () => {
  expect(new Set(characters.map((c) => c.id)).size).toBe(24);
  expect(new Set(characters.map((c) => c.name)).size).toBe(24);
  for (const g of CHARACTER_GROUPS) expect(characters.filter((c) => c.group === g)).toHaveLength(6);
  for (const c of characters) for (const { type, params } of c.settings.colour ?? []) expect(resolveParams(effectById(type)!, params), c.name).toMatchObject(params);
  const song = { ...newProject(), tracks: characters.map((c) => ({ ...newTrack('audio', c.name), autoPitch: withCharacter(plain, c) })) };
  expect(() => validateProject(JSON.parse(JSON.stringify(song)))).not.toThrow();
  for (const bad of [{ way: 'odd' }, { formant: 40 }, { voices: [1, 2, 3] }, { octave: { up: 1, level: 0 } }, { before: {} }, { before: { ...plain, formant: 40 } }, { before: withCharacter(plain, characters[0]!) }]) {
    expect(() => validateProject({ ...song, tracks: [{ ...song.tracks[0]!, autoPitch: { ...plain, ...bad } }] } as never)).toThrow();
  }
});

test('a character keeps key, scale, strength and mix, and none gives back exactly what was there', () => {
  const mine = { ...plain, tonic: 5, strength: 0.33, mix: 0.7, importedName: 'x' };
  for (const c of characters) {
    const dressed = withCharacter(mine, c);
    expect(dressed).toMatchObject(mine);
    expect(withoutCharacter(dressed)).toEqual(mine);
    expect(withCharacter(withCharacter(mine, characters[8]!), c)).toEqual(dressed);
  }
});

/** How much two sounds differ in what is heard when, in dB of the first. Phases and the level on the whole don't count. */
function spectra(a: Float32Array, b: Float32Array): number {
  const size = 2048, t = twiddles(size);
  const at = (x: Float32Array, from: number) => {
    const re = Float64Array.from({ length: size }, (_, i) => (x[from + i] ?? 0) * Math.sin(Math.PI * i / size) ** 2), im = new Float64Array(size);
    fft(re, im, t.cos, t.sin);
    return re.map((v, i) => Math.hypot(v, im[i]!)).slice(0, size / 2);
  };
  let ab = 0, aa = 0, bb = 0;
  for (let from = 0; from + size < b.length; from += size / 2) {
    const [x, y] = [at(a, from), at(b, from)];
    x.forEach((v, i) => { ab += v * y[i]!; aa += v * v; bb += y[i]! ** 2; });
  }
  return 10 * Math.log10(1 - ab * ab / (aa * bb) + 1e-9);
}

// A few share a context, because starting one takes longer than rendering.
test.each([0, 6, 12, 18])('characters from %i on can be told from plain tuning, are about as loud, and keep silence', async (from) => {
  const x = line(), some = characters.slice(from, from + 6), late: number[] = [];
  const graphs = [null, ...some].map((c, i) => (ctx: BaseAudioContext) => { const n = createAutoPitch(ctx, c ? withCharacter(plain, c) : plain); late[i] = Math.round(n.latency * SR); return n; });
  const [[none], ...outs] = (await render([x], ...graphs)) as [Float32Array[], ...Float32Array[][]];
  const quiet = await render([samples(0.3, () => 0)], ...graphs.slice(1));
  outs.forEach((out, i) => {
    const { name } = some[i]!, y = out[0]!.slice(late[i + 1]! - late[0]!);
    const unlike = spectra(none!, y), louder = db(Math.hypot(rms(out[0]!), rms(out[1]!)) / Math.SQRT2 / rms(none!));
    console.log(`${name.padEnd(16)} unlike ${unlike.toFixed(1)} dB, louder ${louder.toFixed(1)} dB, peak ${Math.max(...out.map(peak)).toFixed(2)}, late ${(late[i + 1]! / SR * 1000).toFixed(0)} ms`);
    expect.soft(unlike, name).toBeGreaterThan(-20);
    expect.soft(Math.abs(louder), name).toBeLessThan(4);
    expect.soft(Math.max(...out.map(peak)), name).toBeLessThan(1);
    for (const c of quiet[i]!) expect.soft(peak(c), name).toBe(0);
  });
});
