/** Choose which MIDI keyboard plays a track with notes. */
import { useEffect, useState } from 'react';
import { findTrack } from '../../model/ops.ts';
import type { Track } from '../../model/types.ts';
import { song } from '../actions.ts';
import { Button, Dialog, openMenu, Select } from '../controls.tsx';
import { giveKeyboard, keyboardChoices, useKeyboards } from '../keyboards.ts';
import { startMidi } from '../midi-input.ts';
import { messageOf, toastError } from '../toast.ts';
import { closeDialog } from './ask.tsx';

/** The menu of the arm button. */
export async function openKeyboardMenu(at: { x: number; y: number }, track: Track): Promise<void> {
  await startMidi().catch(toastError);
  openMenu(at, [
    { heading: 'Keyboard' },
    ...keyboardChoices(track.id).map(({ device, label, chosen }) => ({ label, checked: chosen, run: () => giveKeyboard(track.id, device) })),
  ], `Keyboard of ${track.name}`);
}

export function KeyboardDialog({ trackId }: { trackId: string }) {
  const { devices } = useKeyboards();
  const [error, setError] = useState('');
  useEffect(() => { startMidi().catch((e) => setError(messageOf(e))); }, []);
  const choices = keyboardChoices(trackId);
  return (
    <Dialog title={`Keyboard of ${findTrack(song(), trackId)?.name ?? 'the track'}`} onClose={closeDialog}>
      <div className="form">
        <Select
          label="Keyboard" value={choices.find((c) => c.chosen)!.device?.id ?? ''} onChange={(id) => giveKeyboard(trackId, choices.find((c) => (c.device?.id ?? '') === id)!.device)}
          options={choices.map((c) => ({ value: c.device?.id ?? '', label: c.label }))}
        />
        <p className="dim">Any keyboard plays the track you have chosen. One that belongs to a track always plays that track, so two people can play two tracks.</p>
        {!('requestMIDIAccess' in navigator) ? <p>This browser can&apos;t use MIDI keyboards. Chrome, Edge and Firefox can. You can still play with your computer&apos;s keys or the keys on the screen.</p>
          : !devices.length && !error && <p role="status">No MIDI keyboard is connected.</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
      </div>
      <div className="ctl-dialog-actions"><Button primary onClick={closeDialog}>Done</Button></div>
    </Dialog>
  );
}
