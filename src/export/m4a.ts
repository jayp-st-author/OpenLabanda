/** M4A files: the browser's own AAC encoder, in a small MP4 file of our own making. Videos (video.ts) are written here as well. */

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

/** Waits until an encoder has little left to do. By its own events, because browsers slow timers down in hidden windows. */
export async function caughtUp(encoder: AudioEncoder | VideoEncoder): Promise<void> {
  while (encoder.encodeQueueSize > 8) await new Promise((resolve) => { encoder.addEventListener('dequeue', resolve, { once: true }); });
}

/** What an encoder says a decoder must know, as bytes. */
export const bytesOf = (d: AllowSharedBufferSource): Uint8Array => (ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : new Uint8Array(d));

interface Aac { frames: Uint8Array<ArrayBuffer>[]; decoder: AudioDecoderConfig }

/** `lead` samples of silence, fewer than a frame, come first. */
async function encodeAac(channels: Float32Array[], lead: number, sampleRate: number, kbps: number, onProgress: (fraction: number) => void = () => {}, signal?: AbortSignal): Promise<Aac> {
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
    const length = lead + channels[0]!.length + FRAME * 4;
    const step = FRAME * 32;
    for (let at = 0; at < length; at += step) {
      signal?.throwIfAborted();
      const count = Math.min(step, length - at);
      const data = new Float32Array(count * channels.length);
      channels.forEach((c, i) => data.set(c.subarray(Math.max(0, at - lead), Math.max(0, at + count - lead)), i * count + Math.max(0, lead - at)));
      for (let i = 0; i < data.length; i++) data[i] = Math.max(-1, Math.min(1, data[i]!));
      const block = new AudioData({ format: 'f32-planar', sampleRate, numberOfFrames: count, numberOfChannels: channels.length, timestamp: Math.round(at / sampleRate * 1e6), data });
      encoder.encode(block);
      block.close();
      await Promise.race([failed, caughtUp(encoder)]);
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
async function encoderDelay(channels: number, sampleRate: number, kbps: number, signal?: AbortSignal): Promise<number> {
  let seed = 1;
  const noise = Float32Array.from({ length: FRAME * 12 }, () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; });
  const { frames, decoder: how } = await encodeAac(Array.from({ length: channels }, () => noise), 0, sampleRate, kbps, undefined, signal);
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

/** The sound of a file, encoded. */
export async function encodeSound(buffer: AudioBuffer, kbps: M4aBitrate, onProgress: (fraction: number) => void = () => {}, signal?: AbortSignal): Promise<M4aParts> {
  const { sampleRate, length } = buffer;
  const channels = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, c) => buffer.getChannelData(c));
  // Without an answer: the usual one. The file then starts a few hundredths of a second off at worst.
  const delay = await encoderDelay(channels.length, sampleRate, kbps, signal).catch(() => FRAME);
  // Players begin with the frame that has the first sample in it, and can't make that one whole without the frame before.
  // So the sound begins with the last sample of a frame. Otherwise a song that starts on a beat loses its first 10 ms.
  const lead = FRAME - 1 - delay % FRAME;
  const { frames, decoder } = await encodeAac(channels, lead, sampleRate, kbps, onProgress, signal);
  return { frames, setup: bytesOf(decoder.description!), sampleRate, channels: channels.length, kbps, delay: delay + lead, length };
}

export const encodeM4a = async (...of: Parameters<typeof encodeSound>): Promise<Blob> => writeM4a(await encodeSound(...of));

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

/** What one track of the file has to say about itself. */
interface Track {
  kind: 'soun' | 'vide';
  frames: Uint8Array<ArrayBuffer>[];
  /** How many of them lie together, stretch by stretch. */
  runs: number[];
  /** Ticks in a second, and in a frame. */
  scale: number; step: number;
  /** Ticks to skip at the start. */
  skip: number;
  /** How a decoder is set up for it. */
  entry: Uint8Array;
  width?: number; height?: number;
  /** The frames a player can begin at, counted from 1. Without them, all. */
  keys?: number[];
}

/** `length` counts the sound's samples, and `places` is where each stretch of frames begins in the file. */
function trak({ kind, frames, runs, scale, step, skip, entry, width = 0, height = 0, keys }: Track, id: number, length: number, places: number[]): Uint8Array {
  const sound = kind === 'soun';
  const sizes = new Uint8Array(frames.length * 4);
  frames.forEach((f, i) => sizes.set(u32(f.length), i * 4));
  // Only where a stretch has another number of frames than the one before it.
  const changes = runs.flatMap((n, i) => (n === runs[i - 1] ? [] : [[i + 1, n, 1]]));
  return box('trak',
    box('tkhd', u32(3, 0, 0, id, 0, length), zeros(8), u16(0, 0, sound ? 0x100 : 0, 0), MATRIX, u32(width * 65536, height * 65536)),
    box('edts', box('elst', u32(0, 1, length, skip, 0x10000))),
    box('mdia',
      box('mdhd', u32(0, 0, 0, scale, frames.length * step), u16(0x55c4, 0)),
      box('hdlr', u32(0, 0), text(kind), zeros(13)),
      box('minf',
        sound ? box('smhd', zeros(8)) : box('vmhd', u32(1), zeros(8)),
        box('dinf', box('dref', u32(0, 1), box('url ', u32(1)))),
        box('stbl',
          box('stsd', u32(0, 1), entry),
          box('stts', u32(0, 1, frames.length, step)),
          ...(keys ? [box('stss', u32(0, keys.length, ...keys))] : []),
          box('stsc', u32(0, changes.length, ...changes.flat())),
          box('stsz', u32(0, 0, frames.length), sizes),
          box('stco', u32(0, places.length, ...places))))));
}

/** The edit lists make players skip what the encoder put before the sound, and stop where it ends. `tracks` have equally many stretches, which take turns. */
function writeMp4(brand: string, brands: string, type: string, sampleRate: number, length: number, tracks: Track[]): Blob {
  const head = box('ftyp', text(brand), u32(0), text(brands));
  const body: Uint8Array<ArrayBuffer>[] = [];
  const places = tracks.map((): number[] => []);
  const next = tracks.map(() => 0);
  let size = 0;
  for (let run = 0; run < tracks[0]!.runs.length; run++) {
    tracks.forEach(({ frames, runs }, i) => {
      places[i]!.push(size);
      for (const f of frames.slice(next[i], next[i]! += runs[run]!)) { body.push(f); size += f.length; }
    });
  }
  const moov = (at: number) => box('moov',
    box('mvhd', u32(0, 0, 0, sampleRate, length, 0x10000), u16(0x100), zeros(10), MATRIX, zeros(24), u32(tracks.length + 1)),
    ...tracks.map((t, i) => trak(t, i + 1, length, places[i]!.map((p) => at + p))));
  // The places have a fixed size in the file, so a first try tells where they will be.
  const at = head.length + moov(0).length + 8;
  // Places are numbers of 32 bits, enough for more than two hours of video.
  if (at + size > 0xffffffff) throw new Error('The file would be larger than 4 GB.');
  return new Blob([head, moov(at), new Uint8Array([...u32(size + 8), ...text('mdat')]), ...body] as BlobPart[], { type });
}

/** Its times count samples. */
function soundTrack({ frames, setup, sampleRate, channels, kbps, delay }: M4aParts, runs: number[]): Track {
  const esds = piece(3, u16(1), [0], piece(4, [0x40, 0x15], [0, 0x18, 0], u32(kbps * 1000, kbps * 1000), piece(5, setup)), piece(6, [2]));
  const entry = box('mp4a', zeros(6), u16(1), zeros(8), u16(channels, 16, 0, 0), u32(sampleRate * 65536), box('esds', u32(0), esds));
  return { kind: 'soun', frames, runs, scale: sampleRate, step: FRAME, skip: delay, entry };
}

export const writeM4a = (sound: M4aParts): Blob => (
  writeMp4('M4A ', 'M4A mp42isom', 'audio/mp4', sound.sampleRate, sound.length, [soundTrack(sound, [sound.frames.length])])
);

export interface PictureParts {
  frames: { data: Uint8Array<ArrayBuffer>; key: boolean }[];
  /** What the encoder says a decoder must know (AVCDecoderConfigurationRecord). */
  setup: Uint8Array;
  width: number; height: number; fps: number;
}

/** Pictures in H.264, shown in the order they were encoded in, with their sound. A second of one lies beside the same second of the other, so it plays while it still loads. */
export function writeVideo(picture: PictureParts, sound: M4aParts): Blob {
  const { frames, setup, width, height, fps } = picture;
  const seconds = Math.ceil(frames.length / fps);
  const share = (all: number, each: number) => Array.from({ length: seconds }, (_, i) => {
    const upTo = (n: number) => (n === seconds ? all : Math.min(all, Math.ceil(n * each)));
    return upTo(i + 1) - upTo(i);
  });
  const entry = box('avc1', zeros(6), u16(1), zeros(16), u16(width, height), u32(0x480000, 0x480000, 0), u16(1), zeros(32), u16(24, 0xffff), box('avcC', setup));
  return writeMp4('isom', 'isomiso2avc1mp41', 'video/mp4', sound.sampleRate, sound.length, [
    { kind: 'vide', frames: frames.map((f) => f.data), runs: share(frames.length, fps), scale: fps, step: 1, skip: 0, entry, width, height, keys: frames.flatMap((f, i) => (f.key ? [i + 1] : [])) },
    soundTrack(sound, share(sound.frames.length, sound.sampleRate / FRAME)),
  ]);
}
