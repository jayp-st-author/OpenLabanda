# Texts for the stores

For the Chrome Web Store and Firefox Add-ons. `npm run exporter:zip` makes the file to upload, `exporter/dist/openlabanda-exporter-<version>.zip`. The stores change their forms, so read each question again before you answer it. Both also want pictures: `exporter/pictures` has two of 1280 by 800, with made-up songs.

## Name

OpenLabanda.Studio exporter

## Short description

Brings your own BandLab projects to OpenLabanda.Studio. Not affiliated with BandLab.

## Long description

Move your own songs from BandLab to OpenLabanda.Studio, a free, open-source music studio in your browser.

Choose "Bring my BandLab songs" in OpenLabanda.Studio. BandLab opens in a new tab, and your songs come over one after the other: tracks, clips, notes, effects, mixer settings and BandLab's own sound of every track. You can also click the extension's button on BandLab to bring one song, choose songs from your Library, or save a song as a file.

- You need to be signed in to BandLab in the same browser. The extension never asks for your password.
- Your songs go from one tab to the other, inside your browser. The extension uploads nothing. If you are signed in to OpenLabanda.Studio's online part, the studio itself also keeps them in your own online account. It tells you first, and you can turn that off.
- It changes nothing in your BandLab account.
- It works slowly, one request at a time. Many songs take hours. You can stop at any time and go on later.

BandLab's terms restrict automated tools, and this is one. Using it is your decision. Use it only for songs that are yours.

Not affiliated with, endorsed by or connected to BandLab. The code is open: https://github.com/jayp-st-author/OpenLabanda

## Single purpose

It copies the user's own BandLab projects to OpenLabanda.Studio, or to a file, when the user asks for it.

## Why it needs each permission

| Permission | Reason |
|---|---|
| Access to `https://www.bandlab.com/*` (content script) | The songs are read there, with the user's own sign-in. When a page loads in a tab that OpenLabanda.Studio opened, the script asks that tab whether it waits for the songs. If not, it does nothing. It runs in the page's own world because BandLab's service only answers requests like the page's own, and the headers for those can be seen only there |
| `activeTab` | To see, after a click on the toolbar button, whether the tab shows BandLab, and to say so if it doesn't |
| `scripting` | To open the exporter's window on BandLab's page after that click |

**Remote code:** none. All code is in the package.

## Privacy

**Does it collect or send user data to the developer or anybody else?** No. The extension has no server, no analytics and no advertising. What the website does with songs it has received is in its privacy policy: https://openlabanda.studio/privacy.html

**What it handles, inside the browser only:**

- *Sign-in:* it copies four headers from a request of BandLab's own page, the sign-in among them. They stay in memory while the exporter's window is open, go only to BandLab, and are never saved or passed on.
- *Website content:* the user's songs, with their pictures, dates and the names of the people on them. They go to OpenLabanda.Studio's tab, which keeps them in this browser, or to a file the user saves. For people signed in to its online part, the website also keeps these songs in their own online account, after saying so and with a way to turn it off.
- *User id:* read from the page to ask BandLab for the right list. Not saved.

Chrome's form lists kinds of data. If it asks what the extension handles, and not only what it sends away, tick **Authentication information** and **Website content**, with the explanation above.

**Is data sold, used for anything but the single purpose, or used to judge creditworthiness?** No, to all three.

**Firefox, data collection:** `none`, as in `manifest.json`.

**Privacy policy:** https://github.com/jayp-st-author/OpenLabanda/tree/main/exporter#what-it-accesses

## Notes for the reviewers

`openlabanda-exporter.js` is `core.js` and `panel.js` joined by `bundle.mjs`, not minified. To try it, sign in to BandLab with an account that has a project, open https://openlabanda.studio and choose "Bring my BandLab songs".
