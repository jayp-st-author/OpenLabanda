import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { canVideo, encodeVideo } from '../src/export/video.ts';
import { audio, noise, SR } from './engine-kit.ts';

const LATE = 1600;
const AVCC = [1, 0x42, 0xe0, 0x28, 0xff, 0xe1, 0, 0];
let made: { closed: boolean; timestamp: number }[];
let encoders: { state: string }[];
let texts: string[];
let most: number;
let supported: { h264: boolean; aac: boolean };

/** Stand in for the browser's encoders. A picture becomes a few bytes with its number, and sound its own samples. */
beforeEach(() => {
  [made, encoders, texts, most, supported] = [[], [], [], 0, { h264: true, aac: true }];
  class Video extends EventTarget {
    static isConfigSupported = async () => ({ supported: supported.h264 });
    encodeQueueSize = 0; state = 'configured'; count = 0;
    on: { output(...a: unknown[]): void };
    constructor(on: Video['on']) { super(); this.on = on; encoders.push(this); }
    configure() {}
    close() { this.state = 'closed'; }
    encode(frame: { closed: boolean }, { keyFrame }: { keyFrame: boolean }) {
      expect(frame.closed).toBe(false);
      most = Math.max(most, ++this.encodeQueueSize);
      const nr = this.count++;
      setImmediate(() => {
        if (this.state === 'closed') return;
        const bytes = new Uint8Array(5 + nr % 7).fill(nr % 251);
        this.on.output({ type: keyFrame ? 'key' : 'delta', byteLength: bytes.length, copyTo: (to: Uint8Array) => to.set(bytes) }, nr ? {} : { decoderConfig: { description: new Uint8Array(AVCC) } });
        this.encodeQueueSize--;
        this.dispatchEvent(new Event('dequeue'));
      });
    }
    async flush() { while (this.encodeQueueSize) await new Promise((done) => { setImmediate(done); }); }
  }
  class Sound extends EventTarget {
    static isConfigSupported = async () => ({ supported: supported.aac });
    encodeQueueSize = 0; state = 'configured'; sound: number[] = Array<number>(LATE).fill(0);
    on: { output(...a: unknown[]): void };
    constructor(on: Sound['on']) { super(); this.on = on; }
    configure() {}
    close() { this.state = 'closed'; }
    encode(d: { data: Float32Array; numberOfFrames: number }) { for (let i = 0; i < d.numberOfFrames; i++) this.sound.push(d.data[i]!); }
    decode(c: { data: Uint8Array }) { const s = new Float32Array(c.data.slice().buffer); this.on.output({ numberOfFrames: s.length, copyTo: (to: Float32Array) => to.set(s), close() {} }); }
    async flush() {
      if (this.sound.length === LATE) return;
      for (let at = 0; at < this.sound.length; at += 1024) {
        const bytes = new Uint8Array(Float32Array.from({ length: 1024 }, (_, i) => this.sound[at + i] ?? 0).buffer);
        this.on.output({ byteLength: bytes.length, copyTo: (to: Uint8Array) => to.set(bytes) }, { decoderConfig: { description: new Uint8Array([0x12, 0x10]) } });
      }
      this.sound = [];
    }
  }
  const Given = class { constructor(init: object) { Object.assign(this, init); } close() {} };
  vi.stubGlobal('VideoEncoder', Video);
  vi.stubGlobal('VideoFrame', class { closed = false; timestamp: number; constructor(_: unknown, init: { timestamp: number }) { this.timestamp = init.timestamp; made.push(this); } close() { this.closed = true; } });
  vi.stubGlobal('AudioEncoder', Sound);
  vi.stubGlobal('AudioDecoder', Sound);
  vi.stubGlobal('AudioData', Given);
  vi.stubGlobal('EncodedAudioChunk', Given);
  vi.stubGlobal('OffscreenCanvas', class {
    width: number; height: number;
    constructor(width: number, height: number) { this.width = width; this.height = height; }
    getContext() { return { canvas: this, fillRect() {}, drawImage() {}, fillText: (s: string) => texts.push(s), measureText: (s: string) => ({ width: s.length * 40 }) }; }
  });
  vi.stubGlobal('document', { fonts: { load: async () => [] } });
});
afterEach(() => vi.unstubAllGlobals());

/** The boxes of a file by their path, each with where its content begins and ends. */
function boxes(view: DataView, from = 0, to = view.byteLength, path = '', out = new Map<string, [number, number]>()) {
  for (let at = from; at < to;) {
    const size = view.getUint32(at);
    let name = path + String.fromCharCode(...new Uint8Array(view.buffer, at + 4, 4));
    if (name === 'moov/trak' && out.has(name)) name += '2';
    out.set(name, [at + 8, at + size]);
    if (/(moov|trak2?|edts|mdia|minf|stbl)$/.test(name)) boxes(view, at + 8, at + size, `${name}/`, out);
    expect(size).toBeGreaterThanOrEqual(8);
    at += size;
    expect(at).toBeLessThanOrEqual(to);
  }
  return out;
}

it('a video has its pictures and sound where the file says, starting and ending together', async () => {
  const sound = noise(Math.round(SR * 4.51), 5);
  const told: number[] = [];
  const blob = await encodeVideo(audio(sound, sound), { title: 'Night', shape: 'tall' }, (f) => told.push(f), new AbortController().signal);
  const view = new DataView(await blob.arrayBuffer());
  const all = boxes(view);
  expect([blob.type, [...all.keys()].filter((k) => !k.includes('/'))]).toEqual(['video/mp4', ['ftyp', 'moov', 'mdat']]);
  const numbers = (name: string) => { const [a, b] = all.get(name)!; return Array.from({ length: Math.floor((b - a) / 4) }, (_, i) => view.getUint32(a + i * 4)); };
  /** Reads every frame of a track by its tables. */
  const frames = (trak: string) => {
    const stbl = `${trak}/mdia/minf/stbl`;
    const [, , count, ...sizes] = numbers(`${stbl}/stsz`);
    const [, , ...places] = numbers(`${stbl}/stco`);
    const [, , ...runs] = numbers(`${stbl}/stsc`);
    expect([sizes.length, numbers(`${stbl}/stts`)[2]]).toEqual([count, count]);
    let nr = 0;
    return places.flatMap((place, chunk) => {
      let inRun = 0;
      for (let i = 0; i < runs.length; i += 3) if (runs[i]! <= chunk + 1) inRun = runs[i + 1]!;
      return Array.from({ length: inRun }, () => { const f = new Uint8Array(view.buffer, place, sizes[nr]!); place += sizes[nr++]!; return f; });
    });
  };
  const pictures = frames('moov/trak');
  const count = Math.ceil(4.51 * 30);
  expect(pictures).toHaveLength(count);
  pictures.forEach((f, i) => expect(f).toEqual(new Uint8Array(5 + i % 7).fill(i % 251)));
  expect(numbers('moov/trak/mdia/minf/stbl/stss')).toEqual([0, 3, 1, 61, 121]);
  expect(numbers('moov/trak/mdia/minf/stbl/stts')).toEqual([0, 1, count, 1]);
  expect(numbers('moov/trak/mdia/mdhd').slice(3, 5)).toEqual([30, count]);
  expect(numbers('moov/trak/tkhd').slice(-2)).toEqual([1080 * 65536, 1920 * 65536]);
  const [from, to] = all.get('moov/trak/mdia/minf/stbl/stsd')!;
  expect(Buffer.from(view.buffer, from, to - from).includes(Buffer.from([...Buffer.from('avcC'), ...AVCC]))).toBe(true);

  const heard = frames('moov/trak2');
  const [, , length, skip] = numbers('moov/trak2/edts/elst');
  // The sound begins with the last sample of a frame, because players can't make the frame they begin with whole.
  expect([length, skip, numbers('moov/trak/edts/elst').slice(2, 4), numbers('moov/mvhd').slice(3, 5)]).toEqual([sound.length, 2047, [sound.length, 0], [SR, sound.length]]);
  const played = new Float32Array(Uint8Array.from(heard.flatMap((f) => [...f])).buffer).slice(skip, skip! + length!);
  expect(played).toEqual(sound);
  // Every byte belongs to one of them.
  const [start, end] = all.get('mdat')!;
  expect([...pictures, ...heard].reduce((n, f) => n + f.length, 0)).toBe(end - start);

  expect([made.length, made.every((f) => f.closed), made[31]!.timestamp]).toEqual([count, true, 1_033_333]);
  expect(most).toBeLessThanOrEqual(9);
  expect([told.toSorted((a, b) => a - b), told.at(-1)]).toEqual([told, 1]);
  expect(texts).toEqual(['Night']);
});

it('cancelling a video stops the encoder and leaves no picture open', async () => {
  const cancel = new AbortController();
  const sound = noise(SR * 5, 5);
  const job = encodeVideo(audio(sound, sound), { title: 'Night', shape: 'square' }, (f) => { if (f > 0.5) cancel.abort(new Error('Cancelled.')); }, cancel.signal);
  await expect(job).rejects.toThrow('Cancelled.');
  expect(made.length).toBeGreaterThan(10);
  expect(made.length).toBeLessThan(100);
  expect([made.every((f) => f.closed), encoders.map((e) => e.state)]).toEqual([true, ['closed']]);
});

it('a long title is cut to fit, and a broken encoder is said in words', async () => {
  const sound = noise(SR, 5);
  const look = { title: 'A very long title that no picture has the room for', shape: 'square' } as const;
  await encodeVideo(audio(sound, sound), look, () => {}, new AbortController().signal);
  expect(texts).toEqual(['A very long title that…']);
  vi.spyOn(VideoEncoder.prototype, 'encode').mockImplementation(() => { throw new Error('Broken.'); });
  await expect(encodeVideo(audio(sound, sound), look, () => {}, new AbortController().signal)).rejects.toThrow('Making the video failed.');
  expect(made.every((f) => f.closed)).toBe(true);
});

it('is offered only where the browser can encode the pictures and the sound', async () => {
  expect(await canVideo()).toBe(true);
  supported = { h264: true, aac: false };
  expect(await canVideo()).toBe(false);
  supported = { h264: false, aac: true };
  expect(await canVideo()).toBe(false);
  vi.stubGlobal('VideoEncoder', undefined);
  expect(await canVideo()).toBe(false);
});
