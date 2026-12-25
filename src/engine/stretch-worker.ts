import { stretchFrames, type Frames } from './stretch-frames.ts';
import { moveNote, stretch, type NoteJob } from './stretch-core.ts';

export interface StretchJob { input: Float32Array<ArrayBuffer>[]; sampleRate: number; rate: number; semitones: number }
export interface MoveJob { input: Float32Array<ArrayBuffer>[]; sampleRate: number; note: NoteJob }
/** `period` only comes with a moved note. */
export type StretchReply = { output: Float32Array<ArrayBuffer>[]; period?: number } | { error: string };

self.onmessage = async ({ data }: MessageEvent<StretchJob | MoveJob | Frames>) => {
  const reply = (r: StretchReply, transfer: Transferable[] = []) => self.postMessage(r, { transfer });
  try {
    const made: Exclude<StretchReply, { error: string }> = 'note' in data
      ? await moveNote(data.input, data.sampleRate, data.note)
      : 'grid' in data ? { output: stretchFrames(data) } : { output: await stretch(data.input, data.sampleRate, data.rate, data.semitones) };
    reply(made, made.output.map((c) => c.buffer));
  } catch (e) {
    // What fails after an await never reaches the page's `onerror` by itself.
    reply({ error: String(e) });
  }
};
