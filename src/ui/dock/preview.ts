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
const chord = (pitches: number[], strum = 0): Phrase => pitches.map((p, i) => [p, i * strum, 1.6, 0.75]);
const phrases: Partial<Record<InstrumentCategory, Phrase>> = {
  keys: chord([48, 60, 64, 67, 71], 0.03),
  organ: chord([48, 60, 64, 67]),
  mallet: [[72, 0, 0.3, 0.7], [76, 0.2, 0.3, 0.7], [79, 0.4, 0.3, 0.8], [84, 0.6, 0.9, 0.85]],
  bass: [[36, 0, 0.3, 0.9], [36, 0.375, 0.2, 0.7], [43, 0.6, 0.3, 0.8], [41, 0.95, 0.7, 0.9]],
  pad: [[48, 0, 1.6, 0.7], [55, 0, 1.6, 0.7], [64, 0, 1.6, 0.7]],
  strings: [[55, 0, 0.8, 0.8], [62, 0, 0.8, 0.8], [60, 0.8, 0.9, 0.8], [64, 0.8, 0.9, 0.8]],
  brass: [[55, 0, 0.18, 0.9], [60, 0, 0.18, 0.9], [64, 0, 0.18, 0.9], [57, 0.4, 1.1, 0.8], [60, 0.4, 1.1, 0.8], [65, 0.4, 1.1, 0.8]],
  wind: [[67, 0, 0.45, 0.7], [69, 0.4, 0.25, 0.7], [72, 0.6, 0.45, 0.8], [71, 1, 0.9, 0.75]],
  voice: [[55, 0, 0.8, 0.8], [60, 0, 0.8, 0.8], [64, 0, 0.8, 0.8], [57, 0.8, 0.9, 0.8], [60, 0.8, 0.9, 0.8], [65, 0.8, 0.9, 0.8]],
  // Its notes touch, so a sound that glides is heard to glide.
  synth: [[60, 0, 0.4, 0.8], [67, 0.35, 0.3, 0.8], [65, 0.6, 0.3, 0.8], [72, 0.85, 0.8, 0.85]],
  guitar: [[52, 0, 1.6, 0.8], [59, 0.03, 1.6, 0.8], [64, 0.06, 1.6, 0.8], [68, 0.09, 1.6, 0.8]],
  arp: [[57, 0, 1, 0.8], [60, 1, 0.9, 0.8]],
  texture: chord([48, 55]),
  chip: [60, 64, 67, 72, 67, 64, 60].map((p, i) => [p, i * 0.15, i < 6 ? 0.14 : 0.6, 0.8]),
  effects: [[60, 0, 1.8, 0.8]],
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

/** How loud the loudest moment is, and the highest any sample may go: quieter than a mixed song. */
const LOUD = 0.12, TOP = 0.6;
/** Chords and single notes, and short and long sounds, come out about equally loud. */
function comfortable(sound: AudioBuffer): AudioBuffer {
  const sides = [0, 1].map((c) => sound.getChannelData(c));
  let top = 0, most = 0, sum = 0;
  const part = Math.round(sound.sampleRate / 5);
  sides[0]!.forEach((l, i) => {
    const r = sides[1]![i]!;
    top = Math.max(top, Math.abs(l), Math.abs(r));
    sum += (l * l + r * r) / 2;
    if ((i + 1) % part === 0) { most = Math.max(most, sum / part); sum = 0; }
  });
  if (!most) return sound;
  const gain = Math.min(LOUD / Math.sqrt(most), TOP / top);
  for (const side of sides) for (let i = 0; i < side.length; i++) side[i]! *= gain;
  return sound;
}

export async function renderPreview(def: InstrumentDef): Promise<AudioBuffer> {
  const has = (pitch: number) => def.pads?.some((p) => p.pitch === pitch) ?? false;
  const beat: Phrase = [36, 42, 38, 42, 36, 42, 38, 46].map((pitch, i) => [has(pitch) ? pitch : def.pads?.[i % def.pads.length]?.pitch ?? 36, i * 0.22, 0.2, 0.9]);
  return comfortable(await render(LENGTH, (ctx) => def.create(ctx, defaultInstrumentParams(def), { bpm: 120, pads: [], getAudio: () => undefined }), def.pads ? beat : phrases[def.category] ?? melody));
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
  const was = player.playing;
  let sound = ready.get(def.id);
  if (!sound) {
    sound = renderPreview(def);
    ready.set(def.id, sound);
    sound.catch(() => ready.delete(def.id));
    // Each is under a megabyte; the oldest go first.
    if (ready.size > 24) ready.delete(ready.keys().next().value!);
  }
  const buffer = await sound;
  if (wanted === def.id && (was || !player.playing)) player.preview(buffer);
}
/** Play notes on the track's own instrument, apart from the song. Resolves when they start, with how long they last, or 0 when something else was asked for. */
export async function hearNotes(track: Track, notes: readonly Note[], seconds: number, bpm: number): Promise<number> {
  const mine = wanted = crypto.randomUUID(), was = player.playing;
  const buffer = await renderNotes(track, notes, seconds, bpm);
  if (wanted !== mine || (!was && player.playing)) return 0;
  player.preview(buffer);
  return buffer.duration;
}
export const stopPreview = (): void => { wanted = ''; player.preview(null); };
