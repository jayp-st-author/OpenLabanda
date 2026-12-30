import type { ReactNode } from 'react';
import { inApp } from '../android.ts';
import { SendToOpenLabanda } from '../bookmarklet.tsx';
import { Button } from '../controls.tsx';
import { DEADLINE, openBandlabDialog } from '../dialogs/ImportDialogs.tsx';
import { useView } from '../session.ts';

/** Fills the place of the rows while there are no songs. `start` is the button for a new song, where it isn't elsewhere on the page. */
export function Invitation({ start }: { start: ReactNode }) {
  const phone = useView((v) => v.size === 'phone');
  return (
    <section className="home-invite" aria-labelledby="home-invite">
      <h2 id="home-invite">Make music in your browser</h2>
      <p>Record, play instruments, arrange, mix and export. It is free, needs no account, and your songs stay on this {phone ? 'device' : 'computer'} until you share them.</p>
      {start}
      <h3>Your BandLab songs can move in</h3>
      <p>Tracks, clips, notes, effects and mixer settings come along. {DEADLINE}</p>
      <SendToOpenLabanda quiet />
      {!phone && !inApp() && <p>If your browser blocks the new tab, choose "Save as a file instead" on BandLab's page and drop the ZIP file here.</p>}
      <Button onClick={openBandlabDialog}>Use files instead</Button>
    </section>
  );
}
