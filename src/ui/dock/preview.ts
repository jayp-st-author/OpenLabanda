/** A few notes that show what an instrument sounds like, rendered apart from the song. */
import type { Note, Track } from '../../model/types.ts';
import type { InstrumentCategory, InstrumentDef, InstrumentNode } from '../../instruments/types.ts';
import { defaultInstrumentParams } from '../../instruments/registry.ts';
import { takeOut } from '../../engine/memory.ts';
import { prepareWorklets } from '../../engine/worklet.ts';
import { audio, player } from '../session.ts';
import { instrumentOf } from './shared.tsx';

type Phrase = [pitch: number, start: number, duration: number, velocity: number][];
const melody: Phrase = [[60, 0, 0.3, 0.7], [64, 0.25, 0.3, 0.7], [67, 0.5, 0.3, 0.8], [72, 0.75, 0.9, 0.85]];
const phrases: Partial<Record<InstrumentCategory, Phrase>> = {
  bass: [[36, 0, 0.3, 0.9], [36, 0.375, 0.2, 0.7], [43, 0.6, 0.3, 0.8], [41, 0.95, 0.7, 0.9]],
  pad: [[48, 0, 1.6, 0.7], [55, 0, 1.6, 0.7], [64, 0, 1.6, 0.7]],
  strings: [[55, 0, 0.8, 0.8], [62, 0, 0.8, 0.8], [60, 0.8, 0.9, 0.8], [64, 0.8, 0.9, 0.8]],
  guitar: [[52, 0, 1.6, 0.8], [59, 0.03, 1.6, 0.8], [64, 0.06, 1.6, 0.8], [68, 0.09, 1.6, 0.8]],
};
const LENGTH = 2.4;

export async function render(seconds: number, create: (ctx: BaseAudioContext) => InstrumentNode, notes: Phrase): Promise<AudioBuffer> {
  const ctx = new OfflineAudioContext(2, Math.round(seconds * 44100), 44100);
  await prepareWorklets(ctx);
  const node = create(ctx);
  node.output.connect(ctx.destination);
  for (const [pitch, start, duration, velocity] of notes) node.play(pitch, velocity, start, duration);
  return takeOut(await ctx.startRendering());
}

export function renderPreview(def: InstrumentDef): Promise<AudioBuffer> {
  const has = (pitch: number) => def.pads?.some((p) => p.pitch === pitch) ?? false;
  const beat: Phrase = [36, 42, 38, 42, 36, 42, 38, 46].map((pitch, i) => [has(pitch) ? pitch : def.pads?.[i % def.pads.length]?.pitch ?? 36, i * 0.22, 0.2, 0.9]);
  return render(LENGTH, (ctx) => def.create(ctx, defaultInstrumentParams(def), { bpm: 120, pads: [], getAudio: () => undefined }), def.pads ? beat : phrases[def.category] ?? melody);
}

export function renderNotes(track: Track, notes: readonly Note[], seconds: number, bpm: number): Promise<AudioBuffer> {
  const { params = {}, pads = [] } = track.instrument ?? {};
  // The last hits ring out.
  return render(seconds + 0.6, (ctx) => instrumentOf(track).create(ctx, params, { bpm, pads, getAudio: (id) => audio.get(id) }),
    notes.map((n) => [n.pitch, n.start, n.duration, n.velocity]));
}

const ready = new Map<string, Promise<AudioBuffer>>();
let wanted = '';
/** Play it, unless another one was asked for in the meantime. */
export async function hearInstrument(def: InstrumentDef): Promise<void> {
  wanted = def.id;
  let sound = ready.get(def.id);
  if (!sound) {
    sound = renderPreview(def);
    ready.set(def.id, sound);
    sound.catch(() => ready.delete(def.id));
    // Each is under a megabyte; the oldest go first.
    if (ready.size > 24) ready.delete(ready.keys().next().value!);
  }
  const buffer = await sound;
  if (wanted === def.id) player.preview(buffer);
}
/** Play notes on the track's own instrument, apart from the song. Resolves when they start, with how long they last, or 0 when something else was asked for. */
export async function hearNotes(track: Track, notes: readonly Note[], seconds: number, bpm: number): Promise<number> {
  const mine = wanted = crypto.randomUUID();
  const buffer = await renderNotes(track, notes, seconds, bpm);
  if (wanted !== mine) return 0;
  player.preview(buffer);
  return buffer.duration;
}
export const stopPreview = (): void => { wanted = ''; player.preview(null); };
