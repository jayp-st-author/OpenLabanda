/** What a track can begin as, in one dialog: after New song, from Add track, and with Shift+T. */
import { Dialog } from './controls.tsx';
import { closeDialog, showDialog } from './dialogs/ask.tsx';
import { Icon } from './icons.tsx';
import { addTrackMenu } from './TrackHeads.tsx';
import './new-track.css';

export const openNewTrack = (): void => showDialog(<NewTrackDialog />);

export function NewTrackDialog() {
  return (
    <Dialog title="New track" wide onClose={closeDialog}>
      <div className="new-track">
        {addTrackMenu().map(({ label, about, icon, run }) => (
          <button key={label} type="button" onClick={() => { closeDialog(); run(); }}>
            <Icon name={icon} size={24} /><strong>{label}</strong> <span className="dim">{about}</span>
          </button>
        ))}
      </div>
    </Dialog>
  );
}
