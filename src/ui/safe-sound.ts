/** Switching safe sound. What makes the sound can't change its buffer once it runs, so the page has to load again. */
import { chooseSafeSound, player, toast } from './session.ts';
import { isRecording } from './recording.ts';
import { settled } from './song.ts';
import { isWorking } from './updates.ts';

/** The song has its own address, so a reload comes back to it. */
export async function switchSafeSound(on: boolean, reload = () => location.reload()): Promise<void> {
  if (!chooseSafeSound(on)) { toast({ text: 'This browser doesn\'t let the studio keep settings, so safe sound can\'t be switched.', tone: 'error' }); return; }
  // Switched back before it took effect.
  if (on === player.safe) return;
  const isBusy = () => isRecording() || isWorking();
  // Saving takes a while, in which something may begin.
  if (!isBusy() && await settled() && !isBusy()) { reload(); return; }
  toast({ text: `Safe sound turns ${on ? 'on' : 'off'} the next time the studio opens.` });
}
