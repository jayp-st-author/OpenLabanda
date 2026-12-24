import { createMp3Encoder } from 'wasm-media-encoders';

export interface Mp3Job {
  channels: Float32Array<ArrayBuffer>[];
  sampleRate: number;
  kbps: number;
  /** Applied after cutting off what is over full level. */
  gain: number;
}

/** Samples in a frame. */
const FRAME = 1152;

/** Encodes in small steps and reports 0..1. Changes the samples it is given. */
export async function encode({ channels, sampleRate, kbps, gain }: Mp3Job, onProgress: (fraction: number) => void): Promise<Uint8Array<ArrayBuffer>> {
  const encoder = await createMp3Encoder();
  encoder.configure({ sampleRate, channels: channels.length as 1 | 2, bitrate: kbps as 320 });
  const { length } = channels[0]!;
  const out: Uint8Array<ArrayBuffer>[] = [];
  const step = FRAME * 100;
  for (let at = 0; at < length; at += step) {
    const piece = channels.map((c) => c.subarray(at, at + step));
    for (const data of piece) for (let i = 0; i < data.length; i++) data[i] = Math.max(-1, Math.min(1, data[i]!)) * gain;
    // It answers from its own memory, which the next step writes over.
    out.push(encoder.encode(piece).slice());
    onProgress(Math.min(1, (at + step) / length));
  }
  out.push(encoder.finalize().slice());
  return new Uint8Array(await new Blob(out).arrayBuffer());
}
