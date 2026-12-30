/** "Send to OpenLabanda.Studio": the whole exporter as a bookmark, so there is nothing to install. */
import { useState } from 'react';
// Minified on the way in by vite.config.ts.
import exporter from '../../exporter/openlabanda-exporter.js?raw';
import { inApp } from './android.ts';
import { Button } from './controls.tsx';
import { openBandlab } from './library.tsx';
import { who } from './online/queue.ts';
import { useOnline } from './online/state.ts';
import { toast, toastError, useView } from './session.ts';

const EXPORTER = 'https://github.com/jayp-st-author/OpenLabanda/tree/main/exporter#readme';

/** The bookmark's address. `home` is where this copy of the studio runs; the song is sent there. */
export function bookmarklet(home: string): string {
  return `javascript:${encodeURIComponent(exporter.replaceAll('OPENLAB_HOME', () => JSON.stringify(home)))}`;
}

const ownLink = () => bookmarklet(location.origin + location.pathname);
// React refuses javascript: links, so the address is set on the element itself.
const setLink = (a: HTMLAnchorElement | null) => { if (a) a.href = ownLink(); };

/** `quiet`: something else on the page is what most people press. */
export function SendToOpenLabanda({ quiet = false }: { quiet?: boolean }) {
  useOnline((s) => s.me);
  const phone = useView((v) => v.size) === 'phone';
  if (inApp()) return (
    <div className="send">
      <Button primary large onClick={() => void openBandlab()}>Bring my BandLab songs</Button>
      <p className="dim">Sign in on BandLab to bring your songs here. BandLab’s terms restrict automated tools like this one. Use it only for songs that are yours.</p>
    </div>
  );
  // Phones have no bookmarks bar to drag it to.
  return phone ? (
    <p className="send">
      {who() ? 'This way needs a computer. Bring your songs over there, signed in to the same account. They then show up here by themselves.'
        : 'This way needs a computer. Bring your songs over there, choose Export project file in a song\'s menu, and open that file on this device.'} You can also bring your songs over in the OpenLabanda.Studio Android app.
    </p>
  ) : <Bookmark quiet={quiet} />;
}

function Bookmark({ quiet }: { quiet: boolean }) {
  const [clicked, setClicked] = useState(false);
  const copy = () => navigator.clipboard.writeText(ownLink()).then(
    () => toast({ text: 'Copied. Add a bookmark in your browser and paste this as its address.' }), toastError,
  );
  return (
    <div className="send">
      <ol className="steps">
        <li>
          Drag this button to your bookmarks bar:
          <a ref={setLink} className="ctl-button large send-link" onClick={(e) => { e.preventDefault(); setClicked(true); }}>Send to OpenLabanda.Studio</a>
          <span className="dim">No bookmarks bar? Press Ctrl+Shift+B, or Cmd+Shift+B on a Mac.</span>
          <div role="status">
            {clicked && (
              <div className="send-hint">
                <p>It works on BandLab's page, not here, so drag it instead of clicking it. If you can't drag, copy it and paste it as the address of a new bookmark.</p>
                <Button icon="copy" onClick={() => void copy()}>Copy</Button>
              </div>
            )}
          </div>
        </li>
        <li><Button primary={!quiet} large onClick={() => void openBandlab()}>Open BandLab</Button></li>
        <li>Click <b>Send to OpenLabanda.Studio</b> in the bookmarks bar there. All your songs then come into this tab by themselves, and you can go on working here.</li>
      </ol>
      <p className="dim send-terms">Just one song? Open it in BandLab's studio and click the bookmark there.</p>
      <p className="dim send-terms">
        BandLab's terms restrict automated tools, and this is one, even though you start it yourself. Using it is your decision. Use it only for songs that are yours. <a href={EXPORTER} target="_blank" rel="noreferrer">What it does</a>
      </p>
    </div>
  );
}
