/** Live playing from MIDI keyboards and the letter keys, onto the armed or chosen track. */
import { create } from 'zustand';
import type { Id } from '../model/types.ts';
import { findTrack } from '../model/ops.ts';
import { letterStep, type MidiDevice, openComputerKeyboard, openMidiInput, type PlayHandlers, type Scale } from '../midi/input.ts';
import { currentTrack, song } from './actions.ts';
import { keyScale, noteName, scaleById } from './dock/music.ts';
import { playsKeys } from './dock/shared.tsx';
import { anyGiven, trackOf, useKeyboards } from './keyboards.ts';
import { holdTab, lift, press, setPedal, silence, usePlaying } from './play.ts';
import { player, toast, toastError, useView } from './session.ts';
import { armedTracks, isRecording, useInput } from './recording.ts';

function target(): Id | null {
  // Next to armed audio tracks, the notes go to the armed instrument: the chosen one when there are several.
  // What Record armed by itself counts only while it records.
  const armed = useInput.getState().byRecord && !isRecording() ? [] : armedTracks();
  const chosen = currentTrack();
  const track = armed.length ? armed.find((t) => t.kind !== 'audio' && t.id === chosen?.id) ?? armed.find((t) => t.kind !== 'audio') : chosen;
  return track && track.kind !== 'audio' ? track.id : null;
}

/** What a keyboard plays goes to the track it was given, or else to the armed or chosen one. Without a `device` it is the letter keys. */
function handlers(device?: MidiDevice): PlayHandlers {
  const hand = device?.id ?? 'letters';
  const given = () => (device ? trackOf(device) : null);
  const to = () => given() ?? target();
  // A pedal may be a device of its own, so it holds the notes of every keyboard that plays the same track.
  const pedal = () => (device ? `pedal ${given()}` : hand);
  /** The one that is down, by the name it had then. */
  let held = '';
  let wheel = 0;
  let bentId: Id | null = null;
  /** The wheel moves to the track now played; the one before goes back in tune. */
  const follow = (trackId: Id | null) => {
    if (trackId === bentId) return;
    if (bentId && wheel) player.bend(bentId, 0);
    bentId = trackId;
    if (bentId && wheel) player.bend(bentId, wheel * 2);
  };
  return {
    noteOn(pitch, velocity) {
      const trackId = to();
      follow(trackId);
      if (trackId) press(hand, trackId, pitch, velocity, pedal());
    },
    noteOff: (pitch) => lift(hand, pitch),
    sustain(on) {
      if (!device) { holdTab(on); return; }
      if (held) setPedal(held, false);
      held = on ? pedal() : '';
      if (held) setPedal(held, true);
    },
    stop() {
      if (!device) holdTab(false);
      silence((key) => key.hand === hand);
    },
    /** Two semitones each way. */
    bend(amount) {
      follow(to());
      wheel = amount;
      if (bentId) player.bend(bentId, amount * 2);
    },
  };
}

export const MAP_KEY = 'openlab:midi-map';
/** Filled in by midi-map.ts once it is loaded. `note` says whether the note was a button and not music. */
export const controller = {
  note: (_pitch: number, _channel: number, _device?: string): boolean => false,
  /** Filled in by the Looper, which takes the notes of its pads while it has the focus. */
  pad: (_pitch: number): boolean => false,
  control: (_number: number, _value: number, _channel: number, _device?: string): void => {},
};
/** While on, clicking a control maps it. */
export const useMapping = create(() => ({ on: false }));
const isMapped = (): boolean => (localStorage.getItem(MAP_KEY) ?? '{}') !== '{}';

/** Somebody who mapped a controller or gave a track a keyboard expects it to work as soon as the studio is open. Asks for nothing. */
export async function watchController(): Promise<void> {
  if (isMapped() || anyGiven()) await startIfAllowed();
}
/** For somebody who has allowed MIDI before. */
export async function startIfAllowed(): Promise<void> {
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
  const listen = (from: MidiDevice): PlayHandlers => {
    const play = handlers(from);
    return {
      ...play,
      noteOn: (pitch, velocity, channel = 1, device) => { if (!controller.note(pitch, channel, device) && !controller.pad(pitch)) play.noteOn(pitch, velocity); },
      control: (number, value, channel, device) => controller.control(number, value, channel, device),
    };
  };
  midi ??= openMidiInput(listen, (devices) => {
    useKeyboards.setState({ devices });
    const next = devices.map((d) => d.name).join(', ');
    if (next && next !== names) toast({ text: `Ready to play: ${next}.` });
    names = next;
  });
  try { await midi; } catch (e) { midi = null; throw e; }
}

/** What the letters are steps of, or null when they are a piano. The pads of a kit have no scale. */
export function letterScale(): Scale | null {
  if (usePlaying.getState().layout === 'piano') return null;
  const id = target();
  const track = id && findTrack(song(), id);
  return track && !playsKeys(track) ? null : keyScale(song().key) ?? { tonic: 0, steps: scaleById('major') };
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
    if (base && base !== state.base) toast({ text: `The A key now plays ${noteName(state.base + letterStep('KeyA', letterScale())!)}.` });
    base = state.base;
  }, window, letterScale);
  if (!target()) toast({ text: 'Choose an instrument or drum track to play it with the letter keys.' });
}
