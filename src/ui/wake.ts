/** Phones silence web pages in ways computers don't: until a tap, after a call, and with the ringer switch off. */
import { findTrack } from '../model/ops.ts';
import { song } from './actions.ts';
import { useInput } from './recording.ts';
import { player, useTransportState } from './session.ts';

/** Safari's, where the ringer switch mutes a page's sound unless it says what the sound is for. */
interface AudioSession { type: 'auto' | 'playback' | 'play-and-record' }

let asking = 0;
/** Hold the session open for a microphone that isn't on behalf of an armed track. Call it before asking for the input. */
export function holdMicrophone(on: boolean): void {
  asking += on ? 1 : -1;
  tellSession();
}

/** While this says 'playback', Safari refuses the microphone, so it says so only while the song plays. */
function tellSession(): void {
  const session = (globalThis.navigator as Navigator & { audioSession?: AudioSession } | undefined)?.audioSession;
  if (!session) return;
  const armed = findTrack(song(), useInput.getState().armedId ?? '')?.kind === 'audio';
  const type = asking || armed ? 'play-and-record' : useTransportState.getState().playing ? 'playback' : 'auto';
  if (session.type !== type) session.type = type;
}

export function watchSound(): () => void {
  // A call or the lock screen interrupts the sound for good; only a tap may bring it back.
  // It is refused while the call goes on, and the next tap tries again.
  const wake = () => void player.unlock().catch(() => {});
  const events = ['pointerup', 'keydown'] as const;
  for (const type of events) document.addEventListener(type, wake, true);
  // Both stores call at once, so the session is right before the input or the sound is asked for.
  const off = [useInput.subscribe(tellSession), useTransportState.subscribe(tellSession)];
  return () => {
    for (const type of events) document.removeEventListener(type, wake, true);
    for (const stop of off) stop();
  };
}
