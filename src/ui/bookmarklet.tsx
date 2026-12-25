/** "Send to OpenLabanda.Studio": the whole exporter as a bookmark, so there is nothing to install. */
import { useState } from 'react';
import exporter from '../../exporter/openlabanda-exporter.js?raw';
import { Button } from './controls.tsx';
import { toast, toastError, useView } from './session.ts';

const EXPORTER = 'https://github.com/jayp-st-author/OpenLabanda/tree/main/exporter#readme';
const OPENLAB = /^const OPENLAB = .*;$/m;

/** The bookmark's address. `home` is where this copy of the studio runs; the song is sent there. */
export function bookmarklet(home: string): string {
  if (!OPENLAB.test(exporter)) throw new Error('The exporter no longer has an OPENLAB line to put the address in.');
  // Without its indentation and its notes on types: Firefox takes at most 65,536 characters.
  const code = exporter.replace(/\/\*\*[^]*?\*\/ ?/g, '').replace(OPENLAB, () => `const OPENLAB = ${JSON.stringify(home)};`).replace(/^\s+/gm, '');
  return `javascript:${encodeURIComponent(code)}`;
}

const ownLink = () => bookmarklet(location.origin + location.pathname);
// React refuses javascript: links, so the address is set on the element itself.
const setLink = (a: HTMLAnchorElement | null) => { if (a) a.href = ownLink(); };

export function SendToOpenLabanda() {
  // Phones have no bookmarks bar to drag it to.
  return useView((v) => v.size) === 'phone' ? (
    <p className="send">This way needs a computer. Bring the song over there, choose Export project file in its song menu, and open that file on this device.</p>
  ) : <Bookmark />;
}

function Bookmark() {
  const [clicked, setClicked] = useState(false);
  const copy = () => navigator.clipboard.writeText(ownLink()).then(
    () => toast({ text: 'Copied. Add a bookmark in your browser and paste this as its address.' }), toastError,
  );
  return (
    <div className="send">
      <ol className="steps">
        <li>
          Drag this button to your bookmarks bar:
          <a ref={setLink} className="ctl-button primary large send-link" onClick={(e) => { e.preventDefault(); setClicked(true); }}>Send to OpenLabanda.Studio</a>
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
        <li>Open your song on bandlab.com.</li>
        <li>Click <b>Send to OpenLabanda.Studio</b> in the bookmarks bar there.</li>
      </ol>
      <p className="dim send-terms">
        BandLab's terms restrict automated tools, and this is one, even though you start it yourself. Using it is your decision. Use it only for songs that are yours. <a href={EXPORTER} target="_blank" rel="noreferrer">What it does</a>
      </p>
    </div>
  );
}
