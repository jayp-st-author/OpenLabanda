/** Hearing a sound before it is in the song: on its own instrument, in the song's key and tempo, and on its beat while it plays. */
import { create } from 'zustand';
import { prepareWorklets } from '../../engine/worklet.ts';
import { defaultInstrumentParams, instrumentById } from '../../instruments/registry.ts';
import type { InstrumentNode } from '../../instruments/types.ts';
import type { AudioRegion } from '../../model/types.ts';
import { isBare, loopLength, loopNotes, recordingClip, settingFor, singleNote, wholeBeats } from '../../sounds/fit.ts';
import type { Recording, Sound } from '../../sounds/types.ts';
import { useStudio } from '../../model/store.ts';
import { song } from '../actions.ts';
import { clipSamples } from '../clip-work.ts';
import { audio, player, useTransportState } from '../session.ts';
import { useSounds } from './state.ts';

/** Id of what is heard, or about to be. */
export const useListening = create<{ id: string | null }>(() => ({ id: null }));

/** Notes are handed over this far ahead, which bridges the pauses a page in the background gets. */
const AHEAD = 1.2;
const TICK_MS = 250;
const LEAD = 0.05 + player.buffer;
/** Seconds the last notes ring on. */
const RING = 2.5;
// ponytail: of a long recording only the beginning is heard. Stretch it piece by piece should somebody miss the rest.
const LONGEST = 30;

const mod = (a: number, b: number): number => ((a % b) + b) % b;

let out: GainNode | null = null;
/** Its own way to the speakers, so that nothing of it gets into an export. */
function output(): GainNode {
  if (!out) {
    const made = out = player.ctx.createGain();
    made.gain.value = useSounds.getState().volume;
    made.connect(player.ctx.destination);
    useSounds.subscribe((s) => made.gain.setTargetAtTime(s.volume, player.ctx.currentTime, 0.01));
  }
  return out;
}

let stop: (() => void) | null = null;
let request = 0;
/** Filled in by the beats, which have a player of their own and are only fetched when their tab opens. */
export const beatPreview = { pause(): void {} };
/** The same for what is heard from Splice before it is got. */
export const splicePreview = { pause(): void {} };
export function stopListening(): void {
  beatPreview.pause();
  splicePreview.pause();
  request++;
  stop?.();
  stop = null;
  if (useListening.getState().id) useListening.setState({ id: null });
}
/** Of the song or for a sampler pad: the microphone would hear what is played here. */
const isRecording = (): boolean => { const { recording, padTake } = useTransportState.getState(); return recording || !!padTake; };
useTransportState.subscribe(() => { if (isRecording()) stopListening(); });
useStudio.subscribe((s, old) => { if (s.project.id !== old.project.id) stopListening(); });

/**
 * When a loop begins and how far into it. While the song plays that is on the song's next beat, at the same beat of the bar,
 * so that it sounds as it will on the timeline.
 */
export function entry(now: number, songTime: number | null, beat: number, bar: number): { at: number; into: number } {
  if (songTime === null) return { at: now, into: 0 };
  const next = Math.ceil(songTime / beat - 1e-6) * beat;
  return { at: now + next - songTime, into: mod(next + 1e-6, bar) - 1e-6 };
}

/** What a running loop depends on. `phase` jumps when the song starts, is moved, or its own loop goes back. */
function surroundings(sound: Sound) {
  const { bpm, key } = settingFor(sound, song());
  const { playing: runs } = useTransportState.getState();
  // A song without clips has no beat to join yet: the loop will bring it.
  const playing = runs && !(sound.type === 'loop' && isBare(song().tracks));
  const now = player.ctx.currentTime;
  return { bpm, key, playing, phase: playing ? mod(player.timeAt(now) - now, 240 / bpm) : 0 };
}
type Surroundings = ReturnType<typeof surroundings>;
function same(a: Surroundings, b: Surroundings): boolean {
  const bar = 240 / a.bpm, off = Math.abs(a.phase - b.phase);
  return a.bpm === b.bpm && a.key === b.key && a.playing === b.playing && Math.min(off, bar - off) < 0.005;
}

/** The instrument of a loop or a single sound as it is before anybody turns a knob. */
export function instrumentOn(id: string, bpm: number, into: AudioNode): InstrumentNode {
  const def = instrumentById(id)!;
  const node = def.create(player.ctx, defaultInstrumentParams(def), { bpm, pads: [], getAudio: () => undefined });
  node.output.connect(into);
  return node;
}

/** What a clip of a recording plays, as `seconds` of sound, or as long as the clip. */
export async function recordingBuffer(sound: Recording, clip: AudioRegion, signal: AbortSignal, seconds?: number): Promise<AudioBuffer> {
  // One that is in the song is there already, and may be playing.
  if (!song().assets[sound.id]) audio.put(sound.id, await sound.file());
  const { channels, sampleRate } = await clipSamples(clip, signal);
  audio.tidy();
  const buffer = new AudioBuffer({ length: Math.max(1, seconds === undefined ? channels[0]!.length : Math.round(seconds * sampleRate)), numberOfChannels: channels.length, sampleRate });
  channels.forEach((c, i) => buffer.copyToChannel(c.subarray(0, buffer.length) as Float32Array<ArrayBuffer>, i));
  return buffer;
}

/** Notes on a live instrument: rounds of a loop, or a single one. */
function playNotes(sound: Exclude<Sound, Recording>, { bpm, key }: Surroundings, at: number, into: number) {
  const node = instrumentOn(sound.on, bpm, output());
  node.sync(at, into);
  const single = sound.type === 'single';
  const notes = single ? [singleNote(sound, key, bpm)] : loopNotes(sound, key, bpm);
  const length = single ? Infinity : loopLength(sound, bpm);
  let round = at - into;
  const more = () => {
    for (; round < player.ctx.currentTime + AHEAD; round += length) {
      for (const n of notes) if (round + n.start >= at - 1e-3) node.play(n.pitch, n.velocity, round + n.start, n.duration);
    }
  };
  more();
  return { more, ends: single ? at + notes[0]!.duration + RING : Infinity, stop: () => { node.stopAll(); node.dispose(); } };
}

async function playRecording(sound: Recording, { bpm, key }: Surroundings, signal: AbortSignal, enter: () => { at: number; into: number }) {
  const clip = recordingClip(sound, 0, bpm, key);
  const loops = !!sound.bpm && clip.duration <= LONGEST;
  const buffer = await recordingBuffer(sound, { ...clip, duration: Math.min(LONGEST, clip.duration) }, signal, loops ? wholeBeats(clip.duration, bpm) : undefined);
  const { at, into } = enter();
  const source = new AudioBufferSourceNode(player.ctx, { buffer, loop: loops });
  source.connect(output());
  source.start(at, loops ? into % buffer.duration : 0);
  return { more: () => {}, ends: loops ? Infinity : at + buffer.duration, stop: () => { source.stop(); source.disconnect(); } };
}

/** Play it from now on, instead of what was heard before. A loop goes on until it is stopped. */
export async function listen(sound: Sound): Promise<void> {
  stopListening();
  const mine = ++request;
  if (isRecording()) return;
  useListening.setState({ id: sound.id });
  const cancel = new AbortController();
  stop = () => cancel.abort(new Error('Cancelled.'));
  try {
    await Promise.all([player.unlock(), prepareWorklets(player.ctx), sound.type === 'audio' && sound.measure?.()]);
    if (mine !== request) return;
    const now = surroundings(sound);
    const enter = () => {
      const soon = player.ctx.currentTime + LEAD;
      return entry(soon, now.playing ? player.timeAt(soon) : null, 60 / now.bpm, 240 / now.bpm);
    };
    const first = enter();
    const sounding = sound.type === 'audio' ? await playRecording(sound, now, cancel.signal, enter) : playNotes(sound, now, first.at, first.into);
    if (mine !== request) return sounding.stop();
    const timer = setInterval(() => {
      const next = surroundings(sound);
      if (player.ctx.currentTime > sounding.ends) stopListening();
      else if (sounding.ends === Infinity && !same(now, next)) void listen(sound);
      else sounding.more();
    }, TICK_MS);
    stop = () => { clearInterval(timer); sounding.stop(); };
  } catch (e) {
    if (mine !== request) return;
    stopListening();
    throw e;
  }
}
/** What a click does. */
export const listenOrStop = (sound: Sound): Promise<void> => {
  if (useListening.getState().id !== sound.id) return listen(sound);
  stopListening();
  return Promise.resolve();
};
