/** Hearing a finished beat in the panel, and putting it into a song. The arrangements are in src/sounds/beats.ts. */
import { create } from 'zustand';
import { AudioStore } from '../../engine/audio-store.ts';
import { Player } from '../../engine/player.ts';
import type { Project, Track } from '../../model/types.ts';
import { barLength, newProject, newTrack, setTempo, TRACK_COLORS } from '../../model/ops.ts';
import { useStudio } from '../../model/store.ts';
import { type Beat, beatSong } from '../../sounds/beats.ts';
import { hasPitch } from '../../sounds/fit.ts';
import { edit, song } from '../actions.ts';
import { isRecording, releaseInput, useInput } from '../inputs.ts';
import { player, toast, transport, useTransportState, useView } from '../session.ts';
import { openProject } from '../song.ts';
import { beatPreview, stopListening } from './listen.ts';
import { closeSounds, useSounds } from './state.ts';

// --- Hearing --------------------------------------------------------------------------------

/** Id of the beat in the panel's player, and whether it plays or waits. */
export const useBeat = create<{ id: string | null; playing: boolean }>(() => ({ id: null, playing: false }));

/** A second player beside the song's, so a beat plays at once, can be moved in, and never touches the open song. */
const own = new Player(new AudioStore(async () => undefined), { context: player.ctx, safe: player.safe });
let shown: Project | null = null;
let request = 0;
own.onEnded = () => { own.seek(0); useBeat.setState({ playing: false }); };

const hand = (project: Project): Promise<void> => own.setProject({ ...project, masterVolume: useSounds.getState().volume });
useSounds.subscribe((s, old) => { if (shown && s.volume !== old.volume) void hand(shown); });

export const beatPosition = (): number => own.position;
export const seekBeat = (time: number): void => own.seek(time);

function pause(): void {
  request++;
  own.stop();
  useBeat.setState({ playing: false });
}
export function stopBeat(): void {
  if (!shown) return;
  pause();
  shown = null;
  own.seek(0);
  // Lets go of its instruments.
  void own.setProject(newProject());
  useBeat.setState({ id: null });
}
/** Play it, or pause it and go on when it is the one in the player. */
export async function playBeat(beat: Beat): Promise<void> {
  const { id, playing } = useBeat.getState();
  if (id === beat.id && playing) { pause(); return; }
  // The microphone would hear it.
  if (isRecording()) return;
  stopListening();
  if (useTransportState.getState().playing) transport.stop();
  if (id !== beat.id) stopBeat();
  const mine = ++request;
  shown ??= beatSong(beat);
  useBeat.setState({ id: beat.id, playing: true });
  try {
    await Promise.all([own.unlock(), hand(shown)]);
    if (mine === request) await own.play();
  } catch (e) {
    if (mine === request) stopBeat();
    throw e;
  }
}
// One thing at a time.
beatPreview.pause = () => { if (useBeat.getState().playing) pause(); };
useTransportState.subscribe((s) => { if (useBeat.getState().playing && (s.playing || s.recording || s.padTake)) pause(); });
useStudio.subscribe((s, old) => { if (s.project.id !== old.project.id) stopBeat(); });

// --- Using ----------------------------------------------------------------------------------

/** Tracks and buses of a name that is taken get a number, as everywhere. */
function named<T extends { name: string }>(made: readonly T[], others: readonly T[]): T[] {
  const taken = new Set(others.map((t) => t.name));
  return made.map((t) => {
    let name = t.name;
    for (let n = 2; taken.has(name); n++) name = `${t.name} ${n}`;
    taken.add(name);
    return { ...t, name };
  });
}
const voiceTrack = (): Track => newTrack('audio', 'Voice', TRACK_COLORS[0]);

/** False, after a message, while something is being recorded: its song can't change under it. */
export function mayUse(): boolean {
  if (isRecording()) toast({ text: 'Stop recording first, then use the beat.' });
  return !isRecording();
}
function done(text: string): void {
  // On a phone the panel covers the song.
  if (useView.getState().size === 'phone') closeSounds();
  toast({ text });
}
const RECORD = 'The track for your voice is chosen: press Record to begin.';

/** Into a song with nothing in it but empty tracks: its tempo, key, tracks and markers, and an empty track for the voice on top. */
export function fillSong(beat: Beat): void {
  stopBeat();
  const made = beatSong(beat);
  const [voice, ...tracks] = named([voiceTrack(), ...made.tracks], song().tracks);
  edit(`Use beat ${beat.name}`, (p) => ({
    ...setTempo(p, made.bpm), key: made.key, timeSignature: made.timeSignature, tracks: [voice!, ...p.tracks, ...tracks], buses: [...p.buses, ...made.buses], markers: [...p.markers, ...made.markers],
  }));
  // Record takes the chosen track only while no other is armed.
  if (useInput.getState().armed.length) releaseInput();
  useStudio.getState().selectTrack(voice!.id);
  transport.seek(0);
  done(`“${beat.name}” is in your song. ${RECORD}`);
}

export async function openBeat(beat: Beat): Promise<void> {
  stopBeat();
  const made = beatSong(beat);
  await openProject({ ...made, tracks: [voiceTrack(), ...made.tracks] }, new Map());
  done(`“${beat.name}” is a new song. ${RECORD}`);
}

/** Its tracks and markers from the bar of the playhead on, in the tempo and key of the song. */
export function addBeat(beat: Beat): void {
  stopBeat();
  const now = song(), bar = barLength(now), at = Math.floor(transport.position() / bar + 1e-6);
  const made = beatSong(beat, { bpm: now.bpm, key: now.key, start: at * bar });
  const tracks = named(made.tracks, now.tracks);
  edit(`Add beat ${beat.name}`, (p) => ({
    ...p, key: p.key ?? (hasPitch(p.tracks) ? null : made.key), tracks: [...p.tracks, ...tracks], buses: [...p.buses, ...named(made.buses, p.buses)], markers: [...p.markers, ...made.markers],
  }));
  useStudio.getState().selectTrack(tracks[0]!.id);
  done(`“${beat.name}” added at bar ${at + 1}.`);
}
