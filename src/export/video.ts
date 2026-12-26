/** A video of a song to post: its picture, title and waveform, with the mix as sound. Made by the browser's own encoders, as fast as they go. */
import { pacer } from '../engine/pacer.ts';
import { isNoMemory } from '../engine/memory.ts';
import { bytesOf, caughtUp, encodeSound, m4aBitrates, type PictureParts, writeVideo } from './m4a.ts';

const SHAPES = { square: [1080, 1080], tall: [1080, 1920], wide: [1920, 1080] } as const;
export interface Look { title: string; /** As a data URL. */ cover?: string; shape: keyof typeof SHAPES }

const FPS = 30;
/** Frames from one that stands by itself to the next, so players can jump there. */
const KEY = FPS * 2;
/** How much of the progress is the sound's. */
const SOUND = 0.1;
/** The app's colours; see docs/design.md. */
const INK = { bg: '#171412', text: '#f3eadb', dim: '#b0a493', lamp: '#b9a5f0' };

/** H.264 Baseline, level 4. Every player knows it, and its frames always come in the order they are shown in. */
const config = (width: number, height: number): VideoEncoderConfig => ({ codec: 'avc1.42E028', width, height, framerate: FPS, bitrate: 4_000_000, avc: { format: 'avc' } });

/** Whether this browser can encode both the pictures and the sound. */
export async function canVideo(): Promise<boolean> {
  if (typeof VideoEncoder === 'undefined' || typeof OffscreenCanvas === 'undefined') return false;
  const can = await Promise.all(Object.values(SHAPES).map(([w, h]) => VideoEncoder.isConfigSupported(config(w, h)).then((r) => !!r.supported, () => false)));
  return can.every(Boolean) && (await m4aBitrates()).length > 0;
}

/** How loud each of `count` equal parts is, against the loudest one. */
function loudness(buffer: AudioBuffer, count: number): number[] {
  const all = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
  const size = buffer.length / count;
  const parts = Array.from({ length: count }, (_, i) => {
    let sum = 0;
    for (const data of all) for (let s = Math.floor(i * size); s < Math.floor((i + 1) * size); s++) sum += data[s]! ** 2;
    return Math.sqrt(sum);
  });
  const most = Math.max(...parts) || 1;
  return parts.map((v) => v / most);
}

const canvas = (width: number, height: number) => {
  const ctx = new OffscreenCanvas(width, height).getContext('2d', { alpha: false })!;
  ctx.imageSmoothingQuality = 'high';
  return ctx;
};

/** Everything that stands still is drawn once. Returns what draws the video at a moment, 0..1. */
async function painter(buffer: AudioBuffer, { title, cover, shape }: Look): Promise<{ picture: OffscreenCanvas; draw(done: number): void }> {
  const [width, height] = SHAPES[shape];
  const image = cover ? await fetch(cover).then((r) => r.blob()).then(createImageBitmap).catch((e) => { console.error(e); return null; }) : null;
  const before = canvas(width, height);
  before.fillStyle = INK.bg;
  before.fillRect(0, 0, width, height);
  const [side, line, wave, gap] = [image ? Math.round(height * (shape === 'tall' ? 0.42 : 0.52)) : 0, 72, 150, 56];
  let top = Math.round((height - (side && side + gap) - line - gap - wave) / 2);
  if (image) {
    // Made tiny and large again in steps, which blurs it in every browser. Safari's canvas has no filter for it.
    let from: CanvasImageSource = image;
    for (const size of [16, 64, 256]) {
      const small = canvas(size, size);
      small.drawImage(from, 0, 0, size, size);
      from = small.canvas;
    }
    const large = Math.max(width, height) * 1.1;
    before.drawImage(from, (width - large) / 2, (height - large) / 2, large, large);
    // Dark enough for the title and the waveform on any picture.
    before.globalAlpha = 0.65;
    before.fillRect(0, 0, width, height);
    before.globalAlpha = 1;
    before.drawImage(image, (width - side) / 2, top, side, side);
    image.close();
    top += side + gap;
  }

  const font = (size: number) => `500 ${size}px 'Jost Variable', system-ui, sans-serif`;
  // Without it another font does.
  await document.fonts.load(font(line), title).catch(console.error);
  const room = width - 160;
  before.font = font(line);
  before.font = font(Math.max(40, Math.min(line, Math.floor(line * room / before.measureText(title).width) || line)));
  // As the title reads by itself, whatever the language of the app: by its first letter.
  if (/^\P{L}*[\p{Script=Hebrew}\p{Script=Arabic}]/u.test(title)) before.direction = 'rtl';
  let words = title;
  while (before.measureText(words).width > room) words = `${[...words].slice(0, -2).join('').trimEnd()}…`;
  before.fillStyle = INK.text;
  before.textAlign = 'center';
  before.textBaseline = 'middle';
  before.fillText(words, width / 2, top + line / 2);
  top += line + gap;

  const after = canvas(width, height);
  after.drawImage(before.canvas, 0, 0);
  before.fillStyle = INK.dim;
  after.fillStyle = INK.lamp;
  loudness(buffer, room / 10).forEach((v, i) => {
    const tall = Math.max(6, v * wave);
    for (const ctx of [before, after]) ctx.fillRect(80 + i * 10, top + (wave - tall) / 2, 6, tall);
  });

  const now = canvas(width, height);
  return {
    picture: now.canvas,
    draw(done) {
      now.drawImage(before.canvas, 0, 0);
      const x = 80 + done * room;
      now.drawImage(after.canvas, 0, top, x, wave, 0, top, x, wave);
    },
  };
}

async function encodePicture(buffer: AudioBuffer, look: Look, onProgress: (fraction: number) => void, signal: AbortSignal): Promise<PictureParts> {
  const { picture, draw } = await painter(buffer, look);
  const { width, height } = picture;
  signal.throwIfAborted();
  const frames: PictureParts['frames'] = [];
  let setup: Uint8Array | undefined;
  let fail = (_: unknown) => {};
  const failed = new Promise<never>((_, reject) => { fail = reject; });
  failed.catch(() => {});
  signal.addEventListener('abort', () => fail(signal.reason), { once: true });
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      if (meta?.decoderConfig?.description) setup ??= bytesOf(meta.decoderConfig.description).slice();
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      frames.push({ data, key: chunk.type === 'key' });
    },
    error: fail,
  });
  try {
    encoder.configure(config(width, height));
    const count = Math.ceil(buffer.duration * FPS);
    const rest = pacer();
    for (let i = 0; i < count; i++) {
      draw(i / FPS / buffer.duration);
      const frame = new VideoFrame(picture, { timestamp: Math.round(i / FPS * 1e6), duration: Math.round(1e6 / FPS) });
      try { encoder.encode(frame, { keyFrame: i % KEY === 0 }); } finally { frame.close(); }
      await Promise.race([failed, caughtUp(encoder)]);
      // So that Cancel can be pressed.
      await rest();
      signal.throwIfAborted();
      onProgress((i + 1) / count);
    }
    await Promise.race([failed, encoder.flush()]);
    if (!setup || frames.length !== count) throw new Error(`The encoder gave ${frames.length} of ${count} frames.`);
  } finally {
    if (encoder.state !== 'closed') encoder.close();
  }
  return { frames, setup, width, height, fps: FPS };
}

export async function encodeVideo(buffer: AudioBuffer, look: Look, onProgress: (fraction: number) => void, signal: AbortSignal): Promise<Blob> {
  try {
    const sound = await encodeSound(buffer, (await m4aBitrates(buffer.sampleRate))[0]!, (f) => onProgress(f * SOUND), signal);
    return writeVideo(await encodePicture(buffer, look, (f) => onProgress(SOUND + f * (1 - SOUND)), signal), sound);
  } catch (e) {
    signal.throwIfAborted();
    if (isNoMemory(e)) throw e;
    throw new Error('Making the video failed. Export the song as MP3 or WAV instead.', { cause: e });
  }
}
