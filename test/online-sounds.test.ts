/** How sounds are packed for their way to the others. */
import { afterEach, expect, test, vi } from 'vitest';
import { createEncoder, flacHead, readFlac } from '../src/engine/flac.ts';
import { packWav, unpackWav } from '../src/engine/packed.ts';
import { addShares } from '../src/engine/rest.ts';
import { encodeWav, type WavBits } from '../src/export/wav.ts';
import { fetchParts, fingerprint, pack, unpack } from '../src/online/sounds.ts';
import { audio, noise, SR } from './engine-kit.ts';
import { NodeWorker, started } from './workers.ts';

afterEach(() => { for (const w of started.splice(0)) w.terminate(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const read = async (x: Blob) => Buffer.from(await x.arrayBuffer());
const same = async (a: Blob, b: Blob) => (await read(a)).equals(await read(b));
const LIMIT = 1_000_000_000;
const wave = (frames: number, f: (i: number) => number) => Float32Array.from({ length: frames }, (_, i) => f(i));
const [hiss, other] = [noise(100_003, 1), noise(100_003, 2)];
/** Two notes and a drum over a little noise. */
const music = (seed: Float32Array) => wave(100_003, (i) => 0.3 * Math.sin(i / 17) + 0.2 * Math.sin(i / 5.3) + 0.4 * Math.exp(-(i % 22050) / 2000) * Math.sin((i % 22050) / 30) + 0.002 * seed[i]!);
const [left, right] = [music(hiss), music(other)];
const sounds: Record<string, Float32Array<ArrayBuffer>[]> = {
  music: [left, right], mono: [left], 'mono as stereo': [left, left], noise: [hiss, other], silence: [new Float32Array(100_003), new Float32Array(100_003)],
  gaps: [left.map((v, i) => (i % 40_000 < 25_000 ? 0 : v)), right], clipping: [left.map((v) => Math.max(-1, Math.min(1, 3 * v))), right.map((v) => Math.max(-1, Math.min(1, 3 * v)))],
  // The furthest a difference of two sides can be.
  square: [wave(9001, (i) => (i % 100 < 50 ? -1 : 1)), wave(9001, (i) => (i % 100 < 50 ? 1 : -1))], opposite: [left, left.map((v) => -v)],
  'full-scale noise': [hiss.map(Math.sign) as Float32Array<ArrayBuffer>], 'one sample': [wave(1, () => 0.5)], 'five samples': [wave(5, (i) => i / 9), wave(5, (i) => -i / 7)],
  'whole blocks': [left.slice(0, 8192)], 'a block and one': [left.slice(0, 4097), right.slice(0, 4097)], 'twenty bits': [left.map((v) => Math.round(v * 2 ** 19) / 2 ** 19), right.map((v) => Math.round(v * 2 ** 19) / 2 ** 19)],
};
/** Adding 0 turns -0 into 0, which whole numbers don't have. */
const whole = (x: Float32Array<ArrayBuffer>[], bits: number) => x.map((d) => d.map((v) => Math.max(-(2 ** (bits - 1)), Math.min(2 ** (bits - 1) - 1, Math.round(v * 2 ** (bits - 1)))) / 2 ** (bits - 1) + 0));

test.each(Object.entries(sounds))('%s comes back byte for byte from 16 and 24 bits and from floats that are whole numbers', async (_, sound) => {
  for (const file of [encodeWav(audio(...sound), 16), encodeWav(audio(...sound), 24), encodeWav(audio(...whole(sound, 16)), 32), encodeWav(audio(...whole(sound, 24)), 32), encodeWav(audio(...whole(sound, 16)), 24)]) {
    const packed = await packWav(file);
    expect(packed).not.toBeNull();
    expect(await same(await unpackWav(packed!, LIMIT), file)).toBe(true);
    expect(await same((await packWav(file))!, packed!)).toBe(true);
  }
});

test('an odd number of bytes is filled up, and read and packed all the same', async () => {
  const sound = whole([left.slice(0, 9001)], 24)[0]!;
  const file = encodeWav(audio(sound), 24);
  const head = new DataView(await file.arrayBuffer());
  expect([file.size, head.getUint32(4, true), head.getUint32(40, true), head.getUint8(file.size - 1)]).toEqual([44 + 27_003 + 1, file.size - 8, 27_003, 0]);
  const decoded = await new OfflineAudioContext(1, 1, SR).decodeAudioData(await file.arrayBuffer());
  expect(decoded.getChannelData(0)).toEqual(sound);
  // Files from before have no such byte.
  for (const x of [file, file.slice(0, -1), new Blob([file, 'LIST\x02\0\0\0ab'])]) {
    const { data, packed } = await pack(x);
    expect(packed).toBe('flac');
    expect(await same(await unpack(data, 'audio/wav'), x)).toBe(true);
  }
});

test('the more there is to save, the smaller it gets', async () => {
  const size = async (name: string, bits: WavBits = 16) => { const file = encodeWav(audio(...sounds[name]!), bits); return (await packWav(file))!.size / file.size; };
  expect(await size('silence')).toBeLessThan(0.002);
  expect(await size('music')).toBeLessThan(0.6);
  expect(await size('mono as stereo')).toBeLessThan(await size('mono') / 2 + 0.002);
  expect(await size('opposite')).toBeLessThan(await size('mono') / 2 + 0.05);
  // Even what can't be made smaller hardly grows.
  expect(await size('noise')).toBeLessThan(1.002);
  const [in24, in16] = await Promise.all([24, 16].map((bits) => packWav(encodeWav(audio(...whole(sounds.music!, 16)), bits as WavBits))));
  expect(in24!.size).toBe(in16!.size);
});

test('another program reads the stream inside', async () => {
  for (const bits of [16, 24] as const) for (const name of ['music', 'mono', 'gaps', 'opposite', 'square', 'twenty bits', 'noise']) {
    const sound = whole(sounds[name]!, bits);
    const packed = (await packWav(encodeWav(audio(...sound), bits)))!;
    // Behind the envelope's head, the WAV's and the byte that fills up an odd size.
    const at = 28 + 44 + (sound.length * sound[0]!.length * bits / 8) % 2;
    const decoded = await new OfflineAudioContext(1, 1, SR).decodeAudioData(await packed.slice(at).arrayBuffer());
    expect(decoded.length).toBe(sound[0]!.length);
    sound.forEach((d, c) => expect(Buffer.from(decoded.getChannelData(c).buffer).equals(Buffer.from(d.buffer)), `${name} ${bits}`).toBe(true));
  }
});

test('a stream without any sound is one too', async () => {
  const { frames, blocks } = await readFlac(new Blob([flacHead({ sides: 1, bits: 16, sampleRate: SR }, 0)]));
  expect([frames, (await blocks.next()).done]).toEqual([0, true]);
  const block = createEncoder({ sides: 1, bits: 16, sampleRate: 1 })([new Int32Array(4096)], 1);
  expect(block.length).toBeLessThan(20);
});

test('whatever stands around the sound comes back too', async () => {
  const file = encodeWav(audio(left, right), 16);
  const chunk = (name: string, size: number) => { const b = new Uint8Array(8 + size + (size % 2)).fill(7); b.set(new TextEncoder().encode(name)); new DataView(b.buffer).setUint32(4, size, true); return b; };
  const shares = { tracks: 3, block: 2048, data: new Uint8Array(3 * 32 * 5).map((_, i) => i) };
  const long = new Uint8Array(await encodeWav(audio(left), 24).arrayBuffer());
  const extensible = new Uint8Array(24);
  new DataView(extensible.buffer).setUint16(0, 22, true);
  new DataView(extensible.buffer).setUint16(8, 1, true);
  const inside = long.slice(12, 36);
  new DataView(inside.buffer).setUint32(4, 40, true);
  new DataView(inside.buffer).setUint16(8, 0xfffe, true);
  for (const x of [
    addShares(file, shares),
    new Blob([file.slice(0, 36), chunk('LIST', 5), file.slice(36), chunk('id3 ', 33)]),
    // Cut off in the middle of a frame, with a byte too many, and with a size nobody filled in.
    file.slice(0, 200_001), new Blob([file, 'x']), new Blob([file.slice(0, 40), new Uint8Array(4).fill(255), file.slice(44)]),
    new Blob([long.slice(0, 12), inside, extensible, long.slice(36)]),
  ]) {
    const { data, packed } = await pack(x);
    expect(packed).toBe('flac');
    expect(data.size).toBeLessThan(x.size * 0.7);
    expect(await same(await unpack(data, 'audio/wav'), x)).toBe(true);
  }
});

test('floats that aren\'t whole numbers, other kinds of WAV and files without sound go the old way', async () => {
  const quiet = whole([left], 16)[0]!;
  const but = (v: number) => encodeWav(audio(quiet.map((x, i) => (i === 90_000 ? v : x))), 32);
  for (const file of [encodeWav(audio(left), 32), but(-0), but(1), but(-1.5), but(NaN), but(2 ** -30), encodeWav(audio(left, left, left), 16)]) {
    expect(await packWav(file)).toBeNull();
    const { data, packed } = await pack(file);
    expect(packed).toBe(data !== file);
    if (packed) expect(await same(await unpack(data, 'audio/wav'), file)).toBe(true);
  }
  expect(await packWav(but(-1))).not.toBeNull();
  const empty = encodeWav({ length: 0, numberOfChannels: 1, sampleRate: SR, getChannelData: () => new Float32Array(0) } as unknown as AudioBuffer, 16);
  expect(await packWav(empty)).toBeNull();
  const text = new Blob(['another format']);
  expect(await pack(text)).toEqual({ data: text, packed: false });
  // Too short, no fmt, or nothing behind it.
  for (const bad of ['RIFF', 'RIFF....WAVE', 'RIFF....WAVEdata....1234', 'RIFF....WAVEfmt \x10\0\0\0']) expect(await packWav(new Blob([bad]))).toBeNull();
});

test('a damaged envelope is refused, wherever the damage is', async () => {
  const file = new Blob([encodeWav(audio(left.slice(0, 9000), right.slice(0, 9000)), 16), 'behind']);
  const good = new Uint8Array(await (await packWav(file))!.arrayBuffer());
  const opened = (bytes: Uint8Array<ArrayBuffer>) => unpack(new Blob([bytes]), '');
  for (let i = 8; i < good.length; i += i < 130 ? 1 : 97) {
    const bad = good.slice();
    bad[i]! ^= 0x24;
    // Two bytes mean nothing, and neither do some in FLAC's own head. Never may anything else come out.
    const got = await opened(bad).catch(() => null);
    if (got) expect(await same(got, file), `byte ${i}`).toBe(true);
  }
  for (const size of [8, 27, 40, 100, 5000, good.length - 1]) await expect(opened(good.slice(0, size))).rejects.toThrow('damaged');
  const newer = good.slice();
  newer[8] = 2;
  await expect(opened(newer)).rejects.toThrow('Reload');
  await expect(unpackWav(new Blob([good]), file.size - 1)).rejects.toThrow('too large');
});

/** What a doorman says, and the network gives. */
async function fetched(data: Blob, packed: unknown) {
  vi.stubGlobal('fetch', async () => new Response(data));
  return fetchParts({ bytes: data.size, type: 'audio/wav', packed: packed as boolean, sha: await fingerprint(data), links: ['a'] });
}
test('files that are online already still open, and FLAC does even if an older doorman says that it isn\'t packed', async () => {
  const file = encodeWav(audio(left, right), 16);
  const gzip = await new Response(file.stream().pipeThrough(new CompressionStream('gzip'))).blob();
  const { data } = await pack(file);
  for (const [x, packed] of [[gzip, true], [file, false], [data, 'flac'], [data, false]] as const) {
    const got = await fetched(x, packed);
    expect(got.type).toBe('audio/wav');
    expect(await same(got, file)).toBe(true);
  }
});

test('a worker packs to the same bytes; one that fails leaves it to gzip, and never to the page', async () => {
  const file = encodeWav(audio(left.slice(0, 20_000)), 16);
  const { data } = await pack(file);
  vi.stubGlobal('Worker', NodeWorker);
  const away = await pack(file);
  expect(started.length).toBeGreaterThan(0);
  expect(await same(away.data, data)).toBe(true);
  expect(await same(await unpack(away.data, ''), file)).toBe(true);
  await expect(unpack(data.slice(0, 5000), '')).rejects.toThrow(/^This sound is damaged\.$/);
  vi.stubGlobal('Worker', class extends NodeWorker { constructor() { super(new URL('./nothing-here.ts', import.meta.url)); } });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  // The one that works is still resting.
  await new Promise((done) => { setTimeout(done, 400); });
  const old = await pack(file);
  expect(old.packed).toBe(true);
  expect(await same(await unpack(old.data, ''), file)).toBe(true);
});
