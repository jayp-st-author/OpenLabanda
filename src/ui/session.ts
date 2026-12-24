/** The running studio: one player and one audio store, kept in step with the open song. */
import { create } from 'zustand';
import type { Id, Project } from '../model/types.ts';
import { useStudio } from '../model/store.ts';
import { AudioStore } from '../engine/audio-store.ts';
import { Player } from '../engine/player.ts';
import { ProjectDb } from '../storage/db.ts';
import { toast } from './toast.ts';

export { onFrame } from './frame.ts';
export { toast, toastError } from './toast.ts';
export { gridSeconds, showDock, useView, view } from './view.ts';

/** Songs and their sounds, kept in this browser. */
export const db = new ProjectDb();
export const audio = new AudioStore((id) => db.asset(id));
export const player = new Player(audio);

interface Transport {
  playing: boolean;
  /** From Record until the clips are on their tracks. */
  recording: boolean;
  /** Recording has been stopped, and its clips are being made. */
  finishing: boolean;
  /** Stop or retry the pad take, even after its panel has closed. */
  padTake: (() => Promise<void>) | null;
  /** On or off. How it sounds is in metronome.ts. */
  metronome: boolean;
  /** Sounds of the song are still being read. */
  loading: boolean;
  /** The player plays an imported song's finished mix right now, and not the tracks. */
  heardMix: boolean;
  /** The import report holds the tracks ready to compare them with the finished mix. */
  holding: boolean;
}
export const useTransportState = create<Transport>(() => ({ playing: false, recording: false, finishing: false, padTake: null, metronome: false, loading: false, heardMix: false, holding: false }));

let timer = 0;
let request = 0;
let holds = 0;
/** An imported song plays the original app's finished mix until it is changed. To compare the two, hear the tracks themselves. */
export const tracksOnly = (p: Project): Project => ({ ...p, exactMix: null });
/** Play the tracks and not the finished mix until the returned function is called. */
export function holdTracks(): () => void {
  let held = true;
  const changed = () => { useTransportState.setState({ holding: holds > 0 }); void syncPlayer(); };
  if (++holds === 1) changed();
  return () => {
    if (held && --holds === 0) changed();
    held = false;
  };
}
/** What is played instead of the song as it is: one take by itself, for example. */
export const instead = { play: (p: Project): Project => p };
/** The song the player had last. */
let given: Project | null = null;
/**
 * The engine passes on the instrument settings a track has, not that one is gone, as when Undo takes back a drum's new sound.
 * So it first gets the song with those left empty, which means the usual value.
 */
function withEmptied(p: Project, old: Project | null): Project | null {
  let found = false;
  const tracks = p.tracks.map((t) => {
    const was = old?.tracks.find((x) => x.id === t.id)?.instrument;
    const { instrument } = t;
    if (!was || !instrument || was.id !== instrument.id || was.params === instrument.params) return t;
    const gone = Object.keys(was.params).filter((key) => !(key in instrument.params));
    if (!gone.length) return t;
    found = true;
    return { ...t, instrument: { ...instrument, params: { ...instrument.params, ...Object.fromEntries(gone.map((key) => [key, ''])) } } };
  });
  return found ? { ...p, tracks } : null;
}
/** Hand the player the newest song now. Resolves when its sounds are ready. */
export async function syncPlayer(): Promise<void> {
  clearTimeout(timer);
  timer = 0;
  const mine = ++request;
  useTransportState.setState({ loading: true });
  const played = instead.play(useStudio.getState().project);
  const project = holds ? tracksOnly(played) : played;
  const emptied = withEmptied(project, given);
  if (emptied) void player.setProject(emptied);
  given = project;
  await player.setProject(project);
  if (mine === request) useTransportState.setState({ loading: false });
}
player.onHeardMix = (heardMix) => useTransportState.setState({ heardMix });
player.onError = (error) => { toast({ text: error.message, tone: 'error' }); };
// A drag can edit the song hundreds of times a second; the player needs only the latest.
useStudio.subscribe((s, old) => {
  if (s.project !== old.project && !timer) timer = window.setTimeout(() => void syncPlayer(), 30);
});

export const transport = {
  /** Song position in seconds. Read it from `onFrame`, not from React state. */
  position: (): number => player.position,
  async play(from?: number, countInBars = 0): Promise<void> {
    if (useTransportState.getState().recording && player.playing) return;
    if (timer) void syncPlayer();
    useTransportState.setState({ playing: true });
    try {
      await player.play(from, { countIn: countInBars });
    } catch (e) {
      useTransportState.setState({ playing: false });
      throw e;
    }
  },
  stop(): void {
    player.stop();
    useTransportState.setState({ playing: false });
  },
  /** Does nothing while recording: a recording goes on in one line. */
  seek(time: number): void { if (!useTransportState.getState().recording) player.seek(Math.max(0, time)); },
  setMetronome(on: boolean): void { useTransportState.setState({ metronome: on }); },
};
player.onEnded = () => useTransportState.setState({ playing: false });

/** `playing` and `recording` re-render; the position is read on demand through `position()`. */
export function useTransport(): Transport & typeof transport {
  return { ...useTransportState(), ...transport };
}

type NoteListener = (event: { on: boolean; trackId: Id; pitch: number; velocity: number }) => void;
const listeners = new Set<NoteListener>();
/** Hear every note played live, from any source. The recorder uses this. */
export function onLiveNote(listener: NoteListener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Play a note by hand: on-screen keys, pads, computer keys or MIDI. While recording, it is written down too. */
export function noteOn(trackId: Id, pitch: number, velocity = 0.8): void {
  player.noteOn(trackId, pitch, velocity);
  for (const listener of listeners) listener({ on: true, trackId, pitch, velocity });
}
export function noteOff(trackId: Id, pitch: number): void {
  player.noteOff(trackId, pitch);
  for (const listener of listeners) listener({ on: false, trackId, pitch, velocity: 0 });
}
