import { afterEach, expect, it, vi } from 'vitest';
import { encodeM4a, m4aBitrates } from '../src/export/m4a.ts';
import { split } from '../src/export/mp3.ts';
import { encode } from '../src/export/mp3-core.ts';
import { audio, noise, SR } from './engine-kit.ts';

afterEach(() => vi.unstubAllGlobals());

it('an mp3 made in parts is the mp3 made in one go, byte for byte', () => {
  const channels = [noise(12 * SR, 1), noise(12 * SR, 2)].map((d, c) => d.map((v, i) => 9000 * (v * ((i / SR) % 0.5 < 0.05 ? 1 : 0.05) + Math.sin(i / (20 + c)))));
  const make = (parts: number) => {
    const cuts = split(channels[0]!.length, parts);
    return { count: cuts.length, bytes: Buffer.concat(cuts.flatMap(({ start, end, drop, keep }) => (
      encode({ channels: channels.map((c) => c.slice(start, end)) as Float32Array<ArrayBuffer>[], sampleRate: SR, kbps: 192, drop, keep }, () => {})
    ))) };
  };
  const [one, parts] = [make(1), make(8)];
  expect([one.count, parts.count]).toEqual([1, 3]);
  expect(parts.bytes.equals(one.bytes)).toBe(true);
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
  expect([length, delay]).toEqual([30_001, 1600]);
  // Following the file's own directions gives the sound back.
  const start = view.getUint32(find('stco') + 16);
  expect(start).toBe(find('mdat') + 8);
  const played = new Float32Array(bytes.slice(start).buffer).slice(delay, delay + length);
  expect(played).toEqual(sound);
});
