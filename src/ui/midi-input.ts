/** Live playing from MIDI keyboards and the letter keys, onto the armed or chosen track. */
import type { Id } from '../model/types.ts';
import { openComputerKeyboard, openMidiInput, type PlayHandlers } from '../midi/input.ts';
import { currentTrack, song } from './actions.ts';
import { noteOff, noteOn, player, toast, useView } from './session.ts';
import { useInput } from './recording.ts';

function target(): Id | null {
  const armed = song().tracks.find((t) => t.id === useInput.getState().armedId);
  const track = armed ?? currentTrack();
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

let midi: Promise<unknown> | null = null;
/** Listen to every connected MIDI keyboard. The browser asks for permission the first time. */
export async function startMidi(): Promise<void> {
  // Computers without MIDI still have letter keys, so arming a track there is no error.
  if (!('requestMIDIAccess' in navigator)) return;
  let names = '';
  midi ??= openMidiInput(handlers(), (devices) => {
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
