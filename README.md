<p align="center">
  <img src="docs/brand/banner.svg" alt="OpenLabanda. Your songs. Your files. Your studio." width="100%">
</p>

<p align="center">
  <a href="https://openlabanda.studio/"><b>Open the studio</b></a> ·
  <a href="#bring-your-bandlab-songs">Import from BandLab</a> ·
  <a href="ROADMAP.md">Roadmap</a> ·
  <a href="https://openlabanda.studio/progress-wiki/">Progress</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="CONTRIBUTING.md">Contribute</a>
</p>

A music studio that runs in your browser and belongs to the people who use it. Record, arrange, play instruments, mix and export. It is free, without a paid plan and without ads.

> [!IMPORTANT]
> **This project is brand new.** Development started on December 23, 2026. The [roadmap](ROADMAP.md) shows exactly what works today and what doesn't yet. Everything ticked there is tested automatically on every change; where someone has also tried it by hand in the studio, it says so.

## Why this exists

In December 2026, BandLab [announced](https://help.bandlab.com/hc/en-us/articles/63415042774553-An-update-to-BandLab-s-Free-Plan) that from **January 22, 2027**, Studio "will no longer be included in the free plan."

For a lot of people, that free studio is where they made their first song. It is where their unfinished ones still are.

> [!WARNING]
> **Export your BandLab projects before January 22, 2027.** After that, free accounts can still download finished mixes and stems, but BandLab says opening a project will need a paid plan.

OpenLabanda.Studio is a place for those songs to go. It is also a promise that this can't happen again: the code is public under a licence that keeps it public, and every song can be saved as an ordinary file on your own computer, in a documented format. If this project ever loses its way, anyone can take the code and carry on.

## Bring your BandLab songs

An import is only good if the song still sounds like your song. So until you change something, OpenLabanda.Studio plays BandLab's own finished mix, sample for sample. Nothing is re-created, so nothing can sound different.

Change something, and everything your change doesn't touch still keeps BandLab's sound. OpenLabanda.Studio works out what BandLab's mix has that its own mixer can't make again, and plays that along with the tracks. Mute the guitar, and only the guitar goes. Undo, and BandLab's own mix is back.

Measured on three real songs with 7, 18 and 10 tracks, held against BandLab's finished mix:

| | Difference left | Similarity |
|---|---|---|
| Untouched | none, sample for sample | 100 % |
| What an edit leaves alone | -82.7, -89.6 and -86.9 dB | 100.0000 % |
| Our mixer without that help | -17.2, -19.8 and -13.4 dB | 99.05, 99.47 and 97.70 % |

Nobody hears a difference below -60 dB. The part you do change is OpenLabanda.Studio's own work, and it won't match BandLab's exactly. Every import comes with a report that shows these numbers for your song, with the second that differs most.

Every track arrives in two forms at once:

| | What it is | What it's for |
|---|---|---|
| **Exact** | BandLab's own render of the track, with its effects and instruments | The track sounds the way you left it while you change others |
| **Editable** | Your original clips, notes, effects, automation and mixer settings | Keep working on it, one track at a time |

Tracks with effects or instruments start in Exact. Plain recordings start in Editable, where they need nothing re-created.

You can edit clips in Exact too. A clip you move or copy takes BandLab's sound along. When you change a beat or a melody, each note is taken from another place in BandLab's recording where the same one plays. Only what isn't in there, such as a note the track never had, plays with OpenLabanda.Studio's effects and instruments, and the rest of the track stays BandLab's. New effects play on top of BandLab's sound. Change the tempo, and drums and notes keep BandLab's sound too. Change an effect that is already in it, and BandLab's sound takes on just the difference your change makes. Turn all of them off, and a track of recordings plays its own clips. Only another instrument, vocal tuning or an effect that changes the pitch makes that one track Editable, at the loudness and tone it had.

```mermaid
flowchart LR
  A[Your project on bandlab.com] -->|OpenLabanda.Studio exporter,<br>running in your own browser| C[OpenLabanda.Studio]
  C --> M[BandLab's finished mix,<br>until you change something]
  C --> D[Exact tracks]
  C --> E[Editable tracks]
  M -->|what our mixer<br>can't make again| F
  D & E --> F[Your changed song]
  M <-->|compared after every import| F
```

Choose **Bring my BandLab songs** in the Library and press the bookmark in BandLab's tab. All your songs then come over by themselves while you go on working. The [exporter](exporter/README.md) behind it works inside your own signed-in browser. OpenLabanda.Studio never asks for your BandLab password and never receives it, and your music goes from one tab to the other without being uploaded anywhere. BandLab's terms restrict automated tools, so read [what it does](exporter/README.md) and decide for yourself. Without it you can import the stems, MIDI and mixdown you download with BandLab's own buttons.

## Recording and editing

Record from several inputs at once, each on its own track. Record over a part as often as you like: every take is kept, and you choose the best bits of each by swiping over them. Sung notes can be moved, tuned, stretched and split one by one.

On a phone, tap a track name for its volume, input and recording controls. Mute and Solo are on the track's line. Pull the bar above a panel to make it half or full height. Tap a clip to select it before dragging it. There is an Android app too: [how to build it](docs/android.md). After recording, keep the take or record again. If a session ends unexpectedly, reopen the song to recover any recording the browser managed to save.

Select an audio track for the tuner. Select an audio clip and open **Clip** to find the tempo, find the key or turn a single melody into notes.

The studio is tried out by hand in Chromium, the base of Chrome and Edge. It is written for Firefox and Safari too, but nobody has gone through it there yet.

After the production app finishes caching, it can open offline. Songs live in the browser's storage on that device. **Export project file** gives you a backup that survives clearing that storage.

## What we're building

The goal is every feature of BandLab Studio, plus as many of the paid ones as can be done openly:

- **Record and arrange**: multitrack audio, takes, loops, fades, stretching, automation
- **Play**: synths, keys, drums and samplers, from a MIDI keyboard or your computer's
- **Shape**: a full effects rack, vocal tuning, amps, sends and mastering
- **Take it with you**: mixdown, stems, MIDI and complete project files
- **Make it together**: accounts, shared songs, and presets and plugins from the community

Working on a song together is switched on for people who were invited. It runs on Firebase, Backblaze B2 and a small Vercel function: sharing, live changes, who is where, chat, listen-only guests and versions. It is tested against local emulators, and starts with a small group of invited people. Everything else works without an account.

The [roadmap](ROADMAP.md) tracks all of it, feature by feature, and the [scope](docs/scope.md) says what we won't build.

## Principles

1. **Your files are yours.** Projects are a documented, open format. No lock-in, including to us.
2. **Private by default.** Audio is processed on your machine. Nobody hears a song you haven't shared. No analytics.
3. **Honest about sound.** Where an effect is our own version of something, we say so and show how close it is.
4. **Free means free.** No feature is held back for a paid plan.
5. **No ads, ever.** No banners, no promotions, no sponsored sounds.

## Run it yourself

You need [Node.js](https://nodejs.org) 22 or newer.

```sh
git clone https://github.com/jayp-st-author/OpenLabanda.git
cd OpenLabanda
npm install
npm run dev
```

## Contribute

You don't have to write code. Testing an import, designing a drum kit, recording a free sample, translating the interface or describing a bug clearly all move this forward. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

## Credits

What we know about BandLab's project format builds on work shared by [Bandlab2FL](https://github.com/AquaDanCookie/Bandlab2FL) and [bandlab-mcp](https://github.com/BerkantACUN/bandlab-mcp), both MIT-licensed. Thank you.

## Licence

[GNU AGPL v3.0 or later](LICENSE). You can use, change and share OpenLabanda.Studio freely. If you publish a changed version, including as a website, you share your changes too. Music you make with it is entirely yours.

For the site itself: [privacy](https://openlabanda.studio/privacy.html) and [terms](https://openlabanda.studio/terms.html).

The code by others that comes with it, such as the LAME MP3 encoder, is named with its licences in [licenses.txt](public/licenses.txt).

<sub>OpenLabanda.Studio is an independent project. It is not affiliated with, endorsed by or connected to BandLab Technologies. "BandLab" is a trademark of its owner and is used here only to describe compatibility. OpenLabanda.Studio contains no BandLab code, sounds or artwork.</sub>
