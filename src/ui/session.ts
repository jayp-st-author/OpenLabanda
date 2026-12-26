/** The running studio: one player and one audio store, kept in step with the open song. */
import { create } from 'zustand';
import type { Id, Project } from '../model/types.ts';
import { useStudio } from '../model/store.ts';
import { AudioStore, neededAssets } from '../engine/audio-store.ts';
import { Player } from '../engine/player.ts';
import { ProjectDb } from '../storage/db.ts';
import { toast } from './toast.ts';
import { keepBars } from './view.ts';

export { onFrame } from './frame.ts';
export { toast, toastError } from './toast.ts';
export { gridSeconds, setNudge, showDock, useView, view } from './view.ts';

/** Songs and their sounds, kept in this browser. */
export const db = new ProjectDb();
export const audio = new AudioStore((id) => db.asset(id));
const SAFE = 'openlab:safe-sound';
/** Whether safe sound is chosen on this device. What runs is `player.safe`, which only a reload can change. */
export const wantsSafeSound = (): boolean => { try { return localStorage.getItem(SAFE) === '1'; } catch { return false; } };
/** False when the browser doesn't let the studio keep it. */
export function chooseSafeSound(on: boolean): boolean {
  try { if (on) localStorage.setItem(SAFE, '1'); else localStorage.removeItem(SAFE); } catch { /* Then it reads as before. */ }
  return wantsSafeSound() === on;
}
export const player = new Player(audio, { safe: wantsSafeSound() });

interface Transport {
  playing: boolean;
  /** From Record until the clips are on their tracks. */
  recording: boolean;
  /** The count-in of a recording. How far it is, says `beatsLeft` in recording.ts. */
  counting: boolean;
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
export const useTransportState = create<Transport>(() => ({ playing: false, recording: false, counting: false, finishing: false, padTake: null, metronome: false, loading: false, heardMix: false, holding: false }));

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
/** What is played instead of the song as it is: one take by itself, for example. Without `loops` the song's own loop rests. */
export const instead = { play: (p: Project): Project => p, loops: true };
/** Filled in by the Looper: what is being recorded there goes into the song before the song is left or recorded itself. */
export const leaving = { finish: (): void => {} };
/** Hand the player the newest song now. Resolves when its sounds are ready. With `anew`, it looks at a song it already has again. */
export async function syncPlayer(anew = false): Promise<void> {
  clearTimeout(timer);
  timer = 0;
  const mine = ++request;
  useTransportState.setState({ loading: true });
  const played = instead.play(useStudio.getState().project);
  const now = instead.loops || !played.loop.enabled ? played : { ...played, loop: { ...played.loop, enabled: false } };
  const project = anew ? { ...now } : now;
  await player.setProject(holds ? tracksOnly(project) : project);
  if (mine === request) useTransportState.setState({ loading: false });
}
/** For a render of the song: the player lets go of the sounds it doesn't play while something else is heard `instead`. */
export async function syncWhole(): Promise<void> {
  await syncPlayer();
  // One that can't be read is named by the render.
  for (const id of neededAssets(useStudio.getState().project)) if (!audio.clip(id)) await audio.load(id).catch(console.error);
}
player.onHeardMix = (heardMix) => useTransportState.setState({ heardMix });
player.onError = (error) => { toast({ text: error.message, tone: 'error' }); };
// A drag can edit the song hundreds of times a second; the player needs only the latest.
useStudio.subscribe((s, old) => {
  const k = old.project.bpm / s.project.bpm;
  // Whoever changed the tempo, and by undo too. A recording goes on in one line.
  if (k !== 1 && s.project.id === old.project.id && !useTransportState.getState().recording) {
    void syncPlayer();
    player.retime(k);
    keepBars(k);
  } else if (s.project !== old.project && !timer) timer = window.setTimeout(() => void syncPlayer(), 30);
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

interface LiveNote {
  on: boolean;
  trackId: Id;
  pitch: number;
  velocity: number;
  /** For the steps of an arpeggio: the exact song position, or null while the song stands still. */
  at?: number | null;
}
type NoteListener = (event: LiveNote) => void;
const listeners = new Set<NoteListener>();
/** Hear every note played live, from any source. The recorder uses this. */
export function onLiveNote(listener: NoteListener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Say that a note began or ended which the player has scheduled already. */
export const tellNote = (event: LiveNote): void => { for (const listener of listeners) listener(event); };

/** What becomes of how hard a note is played. Filled in by play.ts. */
export const touch = { velocity: (played: number): number => played };

/** Play a note by hand: on-screen keys, pads, computer keys or MIDI. While recording, it is written down too. */
export function noteOn(trackId: Id, pitch: number, played = 0.8): void {
  const velocity = touch.velocity(played);
  player.noteOn(trackId, pitch, velocity);
  tellNote({ on: true, trackId, pitch, velocity });
}
export function noteOff(trackId: Id, pitch: number): void {
  player.noteOff(trackId, pitch);
  tellNote({ on: false, trackId, pitch, velocity: 0 });
}
