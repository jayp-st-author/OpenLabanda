/** Live playing from MIDI keyboards and the letter keys, onto the armed or chosen track. */
import { create } from 'zustand';
import type { Id } from '../model/types.ts';
import { openComputerKeyboard, openMidiInput, type PlayHandlers } from '../midi/input.ts';
import { currentTrack } from './actions.ts';
import { noteOff, noteOn, player, toast, toastError, useView } from './session.ts';
import { armedTracks } from './recording.ts';

function target(): Id | null {
  // Next to armed audio tracks, the notes go to the armed instrument: the chosen one when there are several.
  const armed = armedTracks();
  const chosen = currentTrack();
  const track = armed.length ? armed.find((t) => t.kind !== 'audio' && t.id === chosen?.id) ?? armed.find((t) => t.kind !== 'audio') : chosen;
  return track && track.kind !== 'audio' ? track.id : null;
}

/** Remembers which track each note went to, so letting go finds it after another track is chosen. */
function handlers(): PlayHandlers {
  const down = new Map<number, Id>();
  const held = new Set<number>();
  let pedal = false;
  let wheel = 0;
  let bentId: Id | null = null;
  /** The wheel moves to the track now played; the one before goes back in tune. */
  const follow = (trackId: Id | null) => {
    if (trackId === bentId) return;
    if (bentId && wheel) player.bend(bentId, 0);
    bentId = trackId;
    if (bentId && wheel) player.bend(bentId, wheel * 2);
  };
  const release = (pitch: number) => {
    const trackId = down.get(pitch);
    if (trackId) noteOff(trackId, pitch);
    down.delete(pitch);
  };
  return {
    noteOn(pitch, velocity) {
      const trackId = target();
      follow(trackId);
      if (!trackId) return;
      held.delete(pitch);
      release(pitch);
      down.set(pitch, trackId);
      noteOn(trackId, pitch, velocity);
    },
    noteOff(pitch) { if (pedal) held.add(pitch); else release(pitch); },
    sustain(on) {
      pedal = on;
      if (!on) { for (const pitch of held) release(pitch); held.clear(); }
    },
    /** Two semitones each way. */
    bend(amount) {
      follow(target());
      wheel = amount;
      if (bentId) player.bend(bentId, amount * 2);
    },
  };
}

export const MAP_KEY = 'openlab:midi-map';
/** Filled in by midi-map.ts once it is loaded. `note` says whether the note was a button and not music. */
export const controller = {
  note: (_pitch: number, _channel: number, _device?: string): boolean => false,
  control: (_number: number, _value: number, _channel: number, _device?: string): void => {},
};
/** While on, clicking a control maps it. */
export const useMapping = create(() => ({ on: false }));
const isMapped = (): boolean => (localStorage.getItem(MAP_KEY) ?? '{}') !== '{}';

/** Somebody who mapped a controller expects it to work as soon as the studio is open. Asks for nothing. */
export async function watchController(): Promise<void> {
  if (!isMapped()) return;
  const allowed = await navigator.permissions?.query({ name: 'midi' as PermissionName }).catch(() => null);
  if (allowed?.state === 'granted') await startMidi();
}

export function toggleMapping(): void {
  const on = !useMapping.getState().on;
  if (on && !('requestMIDIAccess' in navigator)) { toast({ text: 'This browser can\'t use MIDI controllers. Chrome, Edge and Firefox can.' }); return; }
  useMapping.setState({ on });
  if (on) startMidi().catch((e) => { useMapping.setState({ on: false }); toastError(e); });
}

let midi: Promise<unknown> | null = null;
/** Listen to every connected MIDI keyboard. The browser asks for permission the first time. */
export async function startMidi(): Promise<void> {
  // Computers without MIDI still have letter keys, so arming a track there is no error.
  if (!('requestMIDIAccess' in navigator)) return;
  let names = '';
  if (isMapped()) await import('./midi-map.ts');
  const play = handlers();
  const on: PlayHandlers = {
    ...play,
    noteOn: (pitch, velocity, channel = 1, device) => { if (!controller.note(pitch, channel, device)) play.noteOn(pitch, velocity); },
    control: (number, value, channel, device) => controller.control(number, value, channel, device),
  };
  midi ??= openMidiInput(on, (devices) => {
    const next = devices.map((d) => d.name).join(', ');
    if (next && next !== names) toast({ text: `Ready to play: ${next}.` });
    names = next;
  });
  try { await midi; } catch (e) { midi = null; throw e; }
}

let stopTyping: (() => void) | null = null;
export function toggleTyping(): void {
  const on = !useView.getState().typingNotes;
  useView.setState({ typingNotes: on });
  stopTyping?.();
  stopTyping = null;
  if (!on) return;
  let base = 0;
  stopTyping = openComputerKeyboard(handlers(), (state) => {
    if (base && base !== state.base) toast({ text: `The A key now plays C${state.base / 12 - 1}.` });
    base = state.base;
  });
  if (!target()) toast({ text: 'Choose an instrument or drum track to play it with the letter keys.' });
}
