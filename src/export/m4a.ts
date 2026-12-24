/** M4A files: the browser's own AAC encoder, in a small MP4 file of our own making. */

/** kbit/s */
export type M4aBitrate = 128 | 192 | 256;

const CODEC = 'mp4a.40.2';
/** Samples in an AAC frame. */
const FRAME = 1024;

/** The bitrates this browser can encode; none where it has no AAC encoder. */
export async function m4aBitrates(sampleRate = 44100): Promise<M4aBitrate[]> {
  if (typeof AudioEncoder === 'undefined') return [];
  const all: M4aBitrate[] = [256, 192, 128];
  const can = await Promise.all(all.map((kbps) => AudioEncoder.isConfigSupported(config(sampleRate, 2, kbps)).then((r) => !!r.supported, () => false)));
  return all.filter((_, i) => can[i]);
}

const config = (sampleRate: number, numberOfChannels: number, kbps: number): AudioEncoderConfig => ({ codec: CODEC, sampleRate, numberOfChannels, bitrate: kbps * 1000 });

interface Aac { frames: Uint8Array<ArrayBuffer>[]; decoder: AudioDecoderConfig }

async function encodeAac(channels: Float32Array[], sampleRate: number, kbps: number, onProgress: (fraction: number) => void = () => {}, signal?: AbortSignal): Promise<Aac> {
  signal?.throwIfAborted();
  const frames: Uint8Array<ArrayBuffer>[] = [];
  let decoder: AudioDecoderConfig | undefined;
  let fail = (_: unknown) => {};
  const failed = new Promise<never>((_, reject) => { fail = reject; });
  failed.catch(() => {});
  signal?.addEventListener('abort', () => fail(signal.reason), { once: true });
  const encoder = new AudioEncoder({
    output: (chunk, meta) => {
      decoder ??= meta?.decoderConfig;
      const bytes = new Uint8Array(chunk.byteLength);
      chunk.copyTo(bytes);
      frames.push(bytes);
    },
    error: fail,
  });
  try {
    encoder.configure(config(sampleRate, channels.length, kbps));
    // A little silence at the end pushes the last sound through the encoder.
    const length = channels[0]!.length + FRAME * 4;
    const step = FRAME * 32;
    for (let at = 0; at < length; at += step) {
      signal?.throwIfAborted();
      const count = Math.min(step, length - at);
      const data = new Float32Array(count * channels.length);
      channels.forEach((c, i) => data.set(c.subarray(at, at + count), i * count));
      for (let i = 0; i < data.length; i++) data[i] = Math.max(-1, Math.min(1, data[i]!));
      const block = new AudioData({ format: 'f32-planar', sampleRate, numberOfFrames: count, numberOfChannels: channels.length, timestamp: Math.round(at / sampleRate * 1e6), data });
      encoder.encode(block);
      block.close();
      while (encoder.encodeQueueSize > 8) await Promise.race([failed, new Promise((resolve) => setTimeout(resolve, 5))]);
      onProgress(Math.min(1, (at + count) / length));
    }
    await Promise.race([failed, encoder.flush()]);
  } catch (e) {
    signal?.throwIfAborted();
    throw new Error('Making the M4A failed. Export as MP3 or WAV instead.', { cause: e });
  } finally {
    if (encoder.state !== 'closed') encoder.close();
  }
  if (!decoder?.description) throw new Error('Making the M4A failed. Export as MP3 or WAV instead.');
  return { frames, decoder };
}

/**
 * How many samples late the encoder's sound comes out. Browsers don't say and every system's encoder differs, so a
 * short noise goes through it and back, and is looked for in the result.
 */
async function encoderDelay(channels: number, sampleRate: number, kbps: number): Promise<number> {
  let seed = 1;
  const noise = Float32Array.from({ length: FRAME * 12 }, () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; });
  const { frames, decoder: how } = await encodeAac(Array.from({ length: channels }, () => noise), sampleRate, kbps);
  const heard: Float32Array[] = [];
  let failure: unknown;
  const decoder = new AudioDecoder({
    output: (data) => {
      const part = new Float32Array(data.numberOfFrames);
      data.copyTo(part, { planeIndex: 0, format: 'f32-planar' });
      heard.push(part);
      data.close();
    },
    error: (e) => { failure = e; },
  });
  decoder.configure(how);
  frames.forEach((data, i) => decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round(i * FRAME / sampleRate * 1e6), data })));
  await decoder.flush();
  decoder.close();
  if (failure) throw failure;
  const out = new Float32Array(heard.reduce((n, p) => n + p.length, 0));
  heard.reduce((at, p) => { out.set(p, at); return at + p.length; }, 0);
  let best = 0;
  let delay = 0;
  for (let lag = 0; lag <= FRAME * 4; lag++) {
    let sum = 0;
    for (let i = FRAME * 2; i < FRAME * 6; i++) sum += noise[i]! * (out[i + lag] ?? 0);
    if (sum > best) { best = sum; delay = lag; }
  }
  return delay;
}

export async function encodeM4a(buffer: AudioBuffer, kbps: M4aBitrate, onProgress: (fraction: number) => void = () => {}, signal?: AbortSignal): Promise<Blob> {
  const { sampleRate, length } = buffer;
  const channels = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, c) => buffer.getChannelData(c));
  // Without an answer: the usual one. The file then starts a few hundredths of a second off at worst.
  const delay = await encoderDelay(channels.length, sampleRate, kbps).catch(() => FRAME);
  const { frames, decoder } = await encodeAac(channels, sampleRate, kbps, onProgress, signal);
  const d = decoder.description!;
  const setup = d instanceof ArrayBuffer ? new Uint8Array(d) : new Uint8Array((d as ArrayBufferView).buffer, (d as ArrayBufferView).byteOffset, d.byteLength);
  return writeM4a({ frames, setup, sampleRate, channels: channels.length, kbps, delay, length });
}

// --- The file -------------------------------------------------------------------------------

type Part = number[] | Uint8Array;
const u16 = (...v: number[]) => v.flatMap((n) => [n >> 8 & 255, n & 255]);
const u32 = (...v: number[]) => v.flatMap((n) => [n >>> 24, n >> 16 & 255, n >> 8 & 255, n & 255]);
const text = (s: string) => [...s].map((c) => c.charCodeAt(0));
const zeros = (n: number): number[] => Array<number>(n).fill(0);
function box(name: string, ...parts: Part[]): Uint8Array {
  const size = parts.reduce((n, p) => n + p.length, 8);
  const out = new Uint8Array(size);
  out.set([...u32(size), ...text(name)]);
  parts.reduce((at, p) => { out.set(p, at); return at + p.length; }, 8);
  return out;
}
/** A piece of MPEG-4 setup. All of ours are shorter than 128 bytes. */
const piece = (tag: number, ...parts: Part[]): number[] => { const all = parts.flatMap((p) => [...p]); return [tag, all.length, ...all]; };
const MATRIX = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);

export interface M4aParts {
  frames: Uint8Array<ArrayBuffer>[];
  /** What the encoder says a decoder must know (AudioSpecificConfig). */
  setup: Uint8Array;
  sampleRate: number; channels: number; kbps: number;
  /** Samples to skip at the start, and to play after that. */
  delay: number; length: number;
}

/** All times in the file count samples. The edit list makes players skip what the encoder put before the sound, and stop where it ends. */
export function writeM4a({ frames, setup, sampleRate, channels, kbps, delay, length }: M4aParts): Blob {
  const size = frames.reduce((n, f) => n + f.length, 0);
  const head = box('ftyp', text('M4A '), u32(0), text('M4A mp42isom'));
  const esds = piece(3, u16(1), [0], piece(4, [0x40, 0x15], [0, 0x18, 0], u32(kbps * 1000, kbps * 1000), piece(5, setup)), piece(6, [2]));
  const sizes = new Uint8Array(frames.length * 4);
  frames.forEach((f, i) => sizes.set(u32(f.length), i * 4));
  const moov = (at: number) => box('moov',
    box('mvhd', u32(0, 0, 0, sampleRate, length, 0x10000), u16(0x100), zeros(10), MATRIX, zeros(24), u32(2)),
    box('trak',
      box('tkhd', u32(3, 0, 0, 1, 0, length), zeros(8), u16(0, 0, 0x100, 0), MATRIX, u32(0, 0)),
      box('edts', box('elst', u32(0, 1, length, delay, 0x10000))),
      box('mdia',
        box('mdhd', u32(0, 0, 0, sampleRate, frames.length * FRAME), u16(0x55c4, 0)),
        box('hdlr', u32(0, 0), text('soun'), zeros(13)),
        box('minf',
          box('smhd', zeros(8)),
          box('dinf', box('dref', u32(0, 1), box('url ', u32(1)))),
          box('stbl',
            box('stsd', u32(0, 1), box('mp4a', zeros(6), u16(1), zeros(8), u16(channels, 16, 0, 0), u32(sampleRate * 65536), box('esds', u32(0), esds))),
            box('stts', u32(0, 1, frames.length, FRAME)),
            box('stsc', u32(0, 1, 1, frames.length, 1)),
            box('stsz', u32(0, 0, frames.length), sizes),
            box('stco', u32(0, 1, at)))))));
  // The place of the sound has a fixed size in the file, so a first try tells where it will be.
  const at = head.length + moov(0).length + 8;
  return new Blob([head, moov(at), new Uint8Array([...u32(size + 8), ...text('mdat')]), ...frames] as BlobPart[], { type: 'audio/mp4' });
}
