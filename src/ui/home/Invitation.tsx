import { SendToOpenLabanda } from '../bookmarklet.tsx';
import { Button } from '../controls.tsx';
import { DEADLINE, openBandlabDialog } from '../dialogs/ImportDialogs.tsx';
import { useView } from '../session.ts';

/** Fills the place of the rows while there are no songs. */
export function Invitation() {
  const phone = useView((v) => v.size === 'phone');
  return (
    <section className="home-invite" aria-labelledby="home-invite">
      <h2 id="home-invite">Your BandLab songs can move in</h2>
      <p>Tracks, clips, notes, effects and mixer settings come along. {DEADLINE}</p>
      <SendToOpenLabanda />
      {!phone && <p>If your browser blocks the new tab, choose "Save as a file instead" on BandLab's page and drop the ZIP file here.</p>}
      <Button onClick={openBandlabDialog}>Use files instead</Button>
    </section>
  );
}
