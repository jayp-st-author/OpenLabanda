import { stretch } from './stretch-core.ts';

export interface StretchJob { input: Float32Array<ArrayBuffer>[]; sampleRate: number; rate: number; semitones: number }
export type StretchReply = { output: Float32Array<ArrayBuffer>[] } | { error: string };

self.onmessage = async ({ data }: MessageEvent<StretchJob>) => {
  const reply = (r: StretchReply, transfer: Transferable[] = []) => self.postMessage(r, { transfer });
  try {
    const output = await stretch(data.input, data.sampleRate, data.rate, data.semitones);
    reply({ output }, output.map((c) => c.buffer));
  } catch (e) {
    // What fails after an await never reaches the page's `onerror` by itself.
    reply({ error: String(e) });
  }
};
