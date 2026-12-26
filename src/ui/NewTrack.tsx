/** What a track can begin as, in one dialog: after New song, from Add track, and with Shift+T. */
import { Dialog } from './controls.tsx';
import { closeDialog, showDialog } from './dialogs/ask.tsx';
import { Icon } from './icons.tsx';
import { arm, useInput } from './recording.ts';
import { addTrackMenu } from './TrackHeads.tsx';
import './new-track.css';

export const openNewTrack = (): void => showDialog(<NewTrackDialog />);

/** What Record armed by itself was for the track before, whose input would stay open. */
const letGo = (): void => { if (useInput.getState().byRecord) void arm(null); };

export function NewTrackDialog() {
  return (
    <Dialog title="New track" wide onClose={closeDialog}>
      <div className="new-track">
        {addTrackMenu().map(({ label, about, icon, run }) => (
          <button key={label} type="button" onClick={() => { closeDialog(); letGo(); run(); }}>
            <Icon name={icon} size={24} /><strong>{label}</strong> <span className="dim">{about}</span>
          </button>
        ))}
      </div>
    </Dialog>
  );
}
