# OpenLab exporter

Brings one of your own BandLab projects to OpenLab Studio, straight into its tab or as a ZIP file. It runs in your browser, on BandLab's page, while you are signed in there.

## Before you use it

BandLab's terms restrict automated tools. This is one, even though you start it yourself and it works slowly. Whether to use it is your decision. Use it only for projects that are yours.

If you would rather not, download your stems, MIDI and mixdown with BandLab's own buttons and import those instead. You get the sound of every track, but not its clips, effects or mixer settings.

## Install it as an extension

**Chrome, Edge, Brave** (121 or newer)

1. Download this repository and unpack it.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Choose **Load unpacked** and select the `exporter` folder.

**Firefox** (128 or newer)

1. Open `about:debugging#/runtime/this-firefox`.
2. Choose **Load Temporary Add-on** and select `exporter/manifest.json`. Firefox removes it when it closes.

## Or paste it once

1. Open your project on www.bandlab.com and press F12, then choose **Console**.
2. Paste all of [`openlab-exporter.js`](openlab-exporter.js) and press Enter. The browser may ask you to confirm that you want to paste.

Code pasted there can do anything you can do on that site. Only paste code from a source you trust, and never because a stranger asks you to.

## Use it

1. Open the project in BandLab's studio.
2. Click the extension's button, or paste the file. A panel explains what will happen.
3. If the panel asks for it, click something on BandLab's page that loads or saves, so it can see that you are signed in. Don't reload the page: that closes the panel.
4. Choose **Export this song**. OpenLab Studio opens in a new tab and receives the song. Keep both tabs open. Several minutes is normal.

**Save as a file instead** makes a ZIP file. Open it in OpenLab Studio with **Import from BandLab**. Use this if your browser blocks the new tab, or to keep a copy.

You get the saved version named in the address. If you have unsaved changes, save first and check that the panel shows the project's current address.

**Cancel** stops at once and saves nothing. If single files fail, you still get the song, with a list of what is missing.

## What it accesses

- **It reads** the project's data, its clips, its finished mix and BandLab's WAV download of each track. BandLab prepares those WAV files on request, as it does when you use its download menu. It asks for the finished mix as WAV too, and takes BandLab's compressed file if that is refused.
- **It changes nothing** in your project or account.
- **It sends the song** only to OpenLab's tab, inside your browser, or to a file on your disk. It is not uploaded.
- **Your sign-in:** BandLab only answers requests that look like the page's own. While the panel is open, it copies four headers from the page's next request to BandLab: your sign-in, the language, and the name and version of BandLab's app. It keeps them in memory until the export is done or the panel closes, and sends them only to BandLab's API. They are never saved, shown, or passed on with the song. It doesn't read cookies and never asks for a password.
- **Its pace:** one request at a time, at least 1.2 seconds between API calls. When BandLab asks for fewer requests it waits, and stops if that keeps happening or if the pause would be longer than 5 minutes. After three failed tracks in a row it doesn't ask for the rest.

The extension may act only on the tab where you click its button, from that click on (`activeTab`, `scripting`). It has no standing access to any site, and does nothing until you click.

## The code

[`core.js`](core.js) does the work and [`panel.js`](panel.js) is the window. `openlab-exporter.js` is the two joined together, made with `node exporter/bundle.mjs`; a test checks that it matches. To send songs to your own copy of OpenLab Studio, change `OPENLAB` at the top of `panel.js` and run that command.

Not affiliated with or endorsed by BandLab.
