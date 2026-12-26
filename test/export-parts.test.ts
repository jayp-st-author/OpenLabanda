import { afterEach, expect, it, vi } from 'vitest';
import { encodeM4a, m4aBitrates } from '../src/export/m4a.ts';
import { encodeMp3, join, mp3Trim, split } from '../src/export/mp3.ts';
import { encode, type Mp3Job } from '../src/export/mp3-core.ts';
import { audio, noise, SR } from './engine-kit.ts';

afterEach(() => vi.unstubAllGlobals());

/** Drums over a chord, with a pause now and then. */
const music = (seconds: number, rate: number, seed: number) => {
  const hiss = noise(seconds * rate, seed);
  return new Float32Array(seconds * rate).map((_, i) => {
    const t = i / rate;
    return t % 3 > 2.6 ? 0 : 0.4 * Math.exp(-(t % 0.5) * 40) * hiss[i]! + 0.15 * (Math.sin(880 * t) + Math.sin(2217 * t) + Math.sin((6000 + seed * 10) * t));
  });
};

/** Every frame then has its sound to itself, or needs room in the frame before it. */
function borrow(bytes: Uint8Array, room: 0 | 1, kbps: number, rate: number) {
  const size = Math.floor(144000 * kbps / rate);
  for (let at = 0; at < bytes.length; at += size + (bytes[at + 2]! >> 1 & 1)) { bytes[at + 4] = room; bytes[at + 5]! &= 127; }
}

it.each([[192, SR, 2], [320, SR, 2], [128, 48000, 2], [192, SR, 1]])('an mp3 made in parts at %i kbps, %i Hz and %i channels has no gaps', async (kbps, rate, count) => {
  const channels = Array.from({ length: count }, (_, c) => music(16, rate, c + 1));
  const make = async (workers: number) => {
    const cuts = split(channels[0]!.length, workers);
    const parts = await Promise.all(cuts.map(({ start, end }) => encode({ channels: channels.map((c) => c.slice(start, end)), sampleRate: rate, kbps, gain: 1 }, () => {})));
    const bytes = new Uint8Array(await new Blob(join(parts, cuts, rate, kbps)!).arrayBuffer());
    const played = await new OfflineAudioContext(count, 1, rate).decodeAudioData(bytes.slice().buffer);
    const sound = channels.map((_, c) => { const d = new Float32Array(played.length); played.copyFromChannel(d, c); return d; });
    return { cuts, parts, size: bytes.length, sound };
  };
  const [one, many] = [await make(1), await make(8)];
  expect([one.cuts.length, many.cuts.length]).toEqual([1, 3]);
  expect([many.size, many.sound[0]!.length]).toEqual([one.size, one.sound[0]!.length]);
  // Anywhere, and so also where parts meet, it is as close to the original as the one made in one go.
  const LATE = 1105;
  const BLOCK = 1152;
  for (const [c, data] of channels.entries()) {
    const off = (sound: Float32Array, at: number) => Math.sqrt(data.subarray(at, at + BLOCK).reduce((sum, v, i) => sum + (sound[at + i + LATE]! - v) ** 2, 0) / BLOCK);
    for (let at = 0; at + BLOCK + LATE < data.length; at += BLOCK) expect(off(many.sound[c]!, at)).toBeLessThan(1.3 * off(one.sound[c]!, at) + 0.003);
  }
  // Where nothing fits, it says so instead of making a broken file.
  const [a, b] = many.parts as [Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>];
  borrow(a, 0, kbps, rate);
  borrow(b, 1, kbps, rate);
  expect(join([a, b], many.cuts, rate, kbps)).toBeNull();
});

it('an mp3 whose parts don\'t fit together is made in one piece, and its progress never runs backwards', async () => {
  const kbps = 320;
  let made = 0;
  vi.stubGlobal('navigator', { hardwareConcurrency: 8 });
  vi.stubGlobal('Worker', class {
    onmessage?: (e: { data: number | Uint8Array }) => void;
    nr = made++;
    async postMessage(job: Mp3Job) {
      const bytes = await encode(job, (data) => this.onmessage!({ data }));
      if (this.nr < 2) borrow(bytes, this.nr as 0 | 1, kbps, SR);
      this.onmessage!({ data: bytes });
    }
    terminate() {}
  });
  const sound = music(12, SR, 1);
  const told: number[] = [];
  const file = await encodeMp3(audio(sound, sound), kbps, (f) => told.push(f));
  const parts = split(sound.length, 8).length;
  expect([parts > 1, made]).toEqual([true, parts + 1]);
  const whole = await encode({ channels: [sound.slice(), sound.slice()], sampleRate: SR, kbps, gain: 1 }, () => {});
  expect(Buffer.from(await file.arrayBuffer()).subarray(-whole.length).equals(whole)).toBe(true);
  expect(told).toEqual([...told].sort((a, b) => a - b));
  expect(told.at(-1)).toBe(1);
});

it('cancelling an mp3, or one part failing, ends every worker', async () => {
  let running = 0;
  const made: { onerror?(): void }[] = [];
  vi.stubGlobal('Worker', class { onerror?: () => void; constructor() { running++; made.push(this); } postMessage() {} terminate() { running--; } });
  const sound = noise(12 * SR, 1);
  const cancel = new AbortController();
  const job = encodeMp3(audio(sound, sound), 192, () => {}, cancel.signal);
  await expect.poll(() => running).toBeGreaterThan(1);
  cancel.abort();
  await expect(job).rejects.toThrow('abort');
  expect(running).toBe(0);
  const other = encodeMp3(audio(sound, sound), 192);
  await expect.poll(() => running).toBeGreaterThan(1);
  made.at(-1)!.onerror!();
  await expect(other).rejects.toThrow('Making the MP3 failed');
  expect(running).toBe(0);
});

it.each([[320, SR, 2, 88_200], [128, SR, 1, 100_000], [192, 48000, 2, 96_001], [256, SR, 2, 1], [128, 32000, 2, 1152 * 9 + 623]])('an mp3 at %i kbps, %i Hz and %i channels is as long as its %i samples, and starts where they do', async (kbps, rate, count, length) => {
  const hiss = noise(length, 4);
  // Low enough for every bitrate.
  let last = 0;
  const sound = hiss.map((v) => (last = last * 0.9 + v * 0.1));
  const buffer = { length, numberOfChannels: count, sampleRate: rate, getChannelData: () => sound } as unknown as AudioBuffer;
  const file = await (await encodeMp3(buffer, kbps as 128)).arrayBuffer();
  const frames = new DataView(file).getUint32(count === 1 ? 29 : 44);
  const played = await new OfflineAudioContext(1, 1, rate).decodeAudioData(file.slice(0));
  expect(played.length).toBe(length);
  if (length > 5000) {
    const heard = played.getChannelData(0);
    const off = (by: number) => { let sum = 0; for (let i = 3000; i < 5000; i++) sum += (heard[i + by]! - sound[i]!) ** 2; return sum; };
    const shifts = Array.from({ length: 4001 }, (_, i) => i - 2000);
    expect(shifts.reduce((best, by) => (off(by) < off(best) ? by : best))).toBe(0);
  }
  // A browser may also play all of it, without the silent frame or with it, or leave out only the start.
  const trim = mp3Trim(file)!;
  const all = frames * 1152;
  expect(trim(length, rate)).toEqual({ from: 0, length });
  if (length > 5000) {
    expect(trim(all, rate)).toEqual({ from: 1105, length });
    expect(trim(all + 1152, rate)).toEqual({ from: 2257, length });
    expect(trim(all - 1105, rate)).toEqual({ from: 0, length });
    expect(trim(Math.round(all * 2), rate * 2)).toEqual({ from: 2210, length: length * 2 });
  }
  expect(mp3Trim(file.slice(300))).toBeNull();
});

/** Stands in for the browser's encoder: packs samples as they are, 1600 samples late like a real one, 1024 at a time. */
function fakeCodec(bitrates: number[]) {
  const LATE = 1600;
  class Coder {
    encodeQueueSize = 0; state = 'configured'; sound: number[] = Array<number>(LATE).fill(0);
    on: { output(...a: unknown[]): void };
    constructor(on: Coder['on']) { this.on = on; }
    static isConfigSupported = async (c: { bitrate: number }) => ({ supported: bitrates.includes(c.bitrate / 1000) });
    configure() {}
    close() { this.state = 'closed'; }
    encode(d: { data: Float32Array; numberOfFrames: number }) { for (let i = 0; i < d.numberOfFrames; i++) this.sound.push(d.data[i]!); }
    decode(c: { data: Uint8Array }) { const s = new Float32Array(c.data.slice().buffer); this.on.output({ numberOfFrames: s.length, copyTo: (to: Float32Array) => to.set(s), close() {} }); }
    async flush() {
      if (this.sound.length === LATE) return;
      for (let at = 0; at < this.sound.length; at += 1024) {
        const bytes = new Uint8Array(Float32Array.from({ length: 1024 }, (_, i) => this.sound[at + i] ?? 0).buffer);
        this.on.output({ byteLength: bytes.length, copyTo: (to: Uint8Array) => to.set(bytes) }, { decoderConfig: { codec: 'x', description: new Uint8Array([0x12, 0x10]) } });
      }
      this.sound = [];
    }
  }
  const Given = class { constructor(init: object) { Object.assign(this, init); } close() {} };
  vi.stubGlobal('AudioEncoder', Coder); vi.stubGlobal('AudioDecoder', Coder);
  vi.stubGlobal('AudioData', Given); vi.stubGlobal('EncodedAudioChunk', Given);
}

it('an m4a skips the encoder\'s delay and ends where the song ends, to the sample', async () => {
  expect(await m4aBitrates()).toEqual([]);
  fakeCodec([128, 192]);
  expect(await m4aBitrates()).toEqual([192, 128]);
  const sound = noise(30_001, 5);
  const bytes = new Uint8Array(await (await encodeM4a(audio(sound, sound), 128)).arrayBuffer());
  const view = new DataView(bytes.buffer);
  const find = (name: string) => Buffer.from(bytes).indexOf(name) - 4;
  const [length, delay] = [view.getUint32(find('elst') + 16), view.getUint32(find('elst') + 20)];
  // The last sample of a frame: players can't make the frame they begin with whole.
  expect([length, delay]).toEqual([30_001, 2047]);
  // Following the file's own directions gives the sound back.
  const start = view.getUint32(find('stco') + 16);
  expect(start).toBe(find('mdat') + 8);
  const played = new Float32Array(bytes.slice(start).buffer).slice(delay, delay + length);
  expect(played).toEqual(sound);
});

it('cancelling an m4a closes the encoder while it still works', async () => {
  fakeCodec([128]);
  const Coder = AudioEncoder as unknown as { prototype: { flush(): Promise<void>; close(): void } };
  let closed = 0;
  const { flush } = Coder.prototype;
  let calls = 0;
  // The first two belong to the short test of the delay.
  Coder.prototype.flush = function () { return ++calls < 3 ? flush.call(this) : new Promise<void>(() => {}); };
  Coder.prototype.close = () => { closed++; };
  const cancel = new AbortController();
  const sound = noise(30_001, 5);
  const job = encodeM4a(audio(sound, sound), 128, () => {}, cancel.signal);
  await expect.poll(() => calls).toBe(3);
  const before = closed;
  cancel.abort();
  await expect(job).rejects.toThrow('abort');
  expect(closed).toBe(before + 1);
});
