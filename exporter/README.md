# OpenLabanda.Studio exporter

Brings your own BandLab projects to OpenLabanda.Studio: one, straight into its tab or as a ZIP file, or as many as you choose from your Library. It runs in your browser, on BandLab's page, while you are signed in there.

## Before you use it

BandLab's terms restrict automated tools. This is one, even though you start it yourself and it works slowly. Whether to use it is your decision. Use it only for projects that are yours.

If you would rather not, download your stems, MIDI and mixdown with BandLab's own buttons and import those instead. You get the sound of every track, but not its clips, effects or mixer settings.

## Install it as an extension

With the extension, one click in OpenLabanda.Studio brings your whole Library over. The bookmark needs one more.

**Chrome, Edge, Brave** (121 or newer)

1. Download this repository and unpack it.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Choose **Load unpacked** and select the `exporter` folder.

**Firefox** (128 or newer)

1. Open `about:debugging#/runtime/this-firefox`.
2. Choose **Load Temporary Add-on** and select `exporter/manifest.json`. Firefox removes it when it closes.

## Or paste it once

1. Open your project or your Library on www.bandlab.com and press F12, then choose **Console**.
2. Paste all of [`openlabanda-exporter.js`](openlabanda-exporter.js) and press Enter. The browser may ask you to confirm that you want to paste.

Code pasted there can do anything you can do on that site. Only paste code from a source you trust, and never because a stranger asks you to.

## Use it

### One song

1. Open the project in BandLab's studio.
2. Click the extension's button, or paste the file. A panel says what will happen.
3. Choose **Export this song**. OpenLabanda.Studio opens in a new tab and receives the song. Keep both tabs open. A small song takes less than a minute, a large one several.

If the panel says that BandLab doesn't seem to be signed in, sign in on that page and press the button again.

**Save as a file instead** makes a ZIP file. Open it in OpenLabanda.Studio with **Import from BandLab**. Use this if your browser blocks the new tab, or to keep a copy.

You get the saved version that the page's address names when you press the button. If you have unsaved changes, save first. On a page that isn't a project, the panel asks for the project's address.

For a sampler or drum machine, use the latest exporter. It includes pad recordings and saved patterns that have no clips. If a previous ZIP lacks the pad sounds, export the original project again. Keep your edited copy separately.

### Your whole Library

1. In OpenLabanda.Studio choose **Bring my BandLab songs**, and the first time **Open BandLab**. BandLab opens in a new tab.
2. Press the bookmark there. With the extension there is nothing to press.

All your songs then come into the tab of OpenLabanda.Studio that you already have, and you can go on working in it. If BandLab isn't signed in, sign in there. If the songs don't begin to come after that, press the bookmark again. **Choose songs instead** stops and shows the list. Songs you deleted in OpenLabanda.Studio don't come back unless you choose them there. The next time only what is new comes over.

### Your Library, starting from BandLab

This always works, also when signing in has cut the two tabs apart.

1. Open your Library on BandLab and click the button there, or paste the file. The window lists your songs, the last changed first, with the date and the people on each. Other people's songs that you may not edit are left out.
2. Untick what you don't want, or choose **Mine** or **Collaborations**. Only the kind you chose comes over.
3. Choose the button that brings the songs over. OpenLabanda.Studio opens in a new tab. The songs come over one after the other, new ones first. The window looks up the newest version of each just before its turn, and skips those that are complete in OpenLabanda.Studio and haven't changed since. Many songs take hours. Keep both tabs open.

First every song comes over, then BandLab's WAV of every track. **Stop** keeps what is there, and the next time goes on from there. If the window doesn't know whose songs to list, open your Library, reload the page and press the button again.

## If something goes wrong

With one song, **Cancel** stops at once and saves nothing. If single files fail, you still get the song, with a list of what is missing.

## What it accesses

- **It reads** the project's data, its clips, its finished mix and BandLab's WAV download of each track. BandLab prepares those WAV files on request, as it does when you use its download menu. It asks for the finished mix as WAV too, and takes BandLab's compressed file if that is refused.
- **From your Library** it also reads the list of your songs as soon as the window opens there, and one more answer for each song that is new, has changed or isn't complete in OpenLabanda.Studio. The song's picture, its date and the names of the people on it come along. To know whose list to ask for, it looks for your user id in the addresses that BandLab's page has already asked for.
- **It changes nothing** in your project or account.
- **It sends the song** only to OpenLabanda.Studio's tab, inside your browser, or to a file on your disk. The exporter uploads nothing. If you are signed in to OpenLabanda.Studio's online part, the studio then keeps these songs in your own online account too, after telling you and giving you time to turn that off.
- **Your sign-in:** BandLab only answers requests that look like the page's own. The exporter copies four headers from one of those: your sign-in, the language, and the name and version of BandLab's app. It keeps them in memory while its window is open, and sends them only to BandLab's API. They are never saved, shown, or passed on with the song. It doesn't read cookies and never asks for a password.
- **A hidden frame:** BandLab's studio makes its requests while it loads, so by the time you press a button there is usually none left to copy from. The exporter then opens the same project's studio page once more, in a frame you can't see. That page loads as it does in a tab and makes its own requests. As soon as one of them, there or on the visible page, shows the four headers, the frame is removed. That took less than a second when we measured it, and after 20 seconds the exporter gives up. The frame is also removed when you cancel. For the list of your Library the frame shows the Library page instead, and opens together with the window. If OpenLabanda.Studio asked for your songs, it opens as soon as you are signed in. Otherwise it opens only after you press a button, and once more if BandLab stops accepting your sign-in during the export.
- **Its pace:** one request at a time, at least 1.2 seconds between API calls. When BandLab asks for fewer requests it waits, and stops if that keeps happening or if the pause would be longer than 5 minutes. After three failed tracks in a row it doesn't ask for the rest, and after three failed songs in a row it stops.

The extension has access to www.bandlab.com and to no other site. When a page loads there in a tab that another page opened, it asks that page, and only if that is OpenLabanda.Studio, whether it waits for your songs. Without a yes it does nothing until you click its button (`activeTab`, `scripting`).

## The code

[`core.js`](core.js) does the work and [`panel.js`](panel.js) is the window. `openlabanda-exporter.js` is the two joined together, made with `node exporter/bundle.mjs`; a test checks that it matches. The bookmark holds a minified copy of it, which `vite.config.ts` makes. [`quiet.js`](quiet.js) tells it that the extension started it and not you. `npm run exporter:zip` packs the extension for the stores into `exporter/dist`, and [`STORE.md`](STORE.md) has the texts for their forms. To send songs to your own copy of OpenLabanda.Studio, change `OPENLAB` at the top of `panel.js` and run that command.

Not affiliated with or endorsed by BandLab.
