<p align="center">
  <img src="docs/brand/banner.svg" alt="OpenLab Studio. Your songs. Your files. Your studio." width="100%">
</p>

<p align="center">
  <a href="https://jayp-st-author.github.io/openlab-studio/"><b>Open the studio</b></a> ·
  <a href="#bring-your-bandlab-songs">Import from BandLab</a> ·
  <a href="ROADMAP.md">Roadmap</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="CONTRIBUTING.md">Contribute</a>
</p>

A music studio that runs in your browser and belongs to the people who use it. Record, arrange, play instruments, mix and export. There is no account, no subscription and no server holding your songs.

> [!IMPORTANT]
> **This project is brand new.** Development started on December 23, 2026. The [roadmap](ROADMAP.md) shows exactly what works today and what doesn't yet, and nothing is ticked there until it has been tested.

## Why this exists

In December 2026, BandLab [announced](https://help.bandlab.com/hc/en-us/articles/63415042774553-An-update-to-BandLab-s-Free-Plan) that from **January 22, 2027**, Studio "will no longer be included in the free plan."

For a lot of people, that free studio is where they made their first song. It is where their unfinished ones still are.

> [!WARNING]
> **Export your BandLab projects before January 22, 2027.** After that, free accounts can still download finished mixes and stems, but BandLab says opening a project will need a paid plan.

OpenLab Studio is a place for those songs to go. It is also a promise that this can't happen again: the code is public under a licence that keeps it public, your projects are ordinary files on your own computer, and the app keeps working offline. If this project ever loses its way, anyone can take the code and carry on.

## Bring your BandLab songs

An import is only good if the song still sounds like your song. So every track arrives in two forms at once:

| | What it is | What it's for |
|---|---|---|
| **Exact** | BandLab's own lossless render of the track, with its effects and instruments | The song sounds the way you left it, from the first second |
| **Editable** | Your original clips, notes, effects, automation and mixer settings | Keep working on it, one track at a time |

Tracks start in Exact. Switch a track to Editable when you want to change what's inside it. The rest of the song stays untouched.

```mermaid
flowchart LR
  A[Your project on bandlab.com] -->|OpenLab exporter,<br>running in your own browser| B[One project file<br>on your computer]
  B --> C[OpenLab Studio]
  C --> D[Exact tracks]
  C --> E[Editable tracks]
  D & E --> F[Compared against<br>BandLab's own mixdown]
```

The exporter works inside your own logged-in browser session. OpenLab never asks for your BandLab password and never receives it, and your music isn't uploaded anywhere.

## What we're building

The goal is every feature of BandLab Studio, plus as many of the paid ones as can be done openly:

- **Record and arrange**: multitrack audio, takes, loops, fades, stretching, automation
- **Play**: synths, keys, drums and samplers, from a MIDI keyboard or your computer's
- **Shape**: a full effects rack, vocal tuning, amps, sends and mastering
- **Take it with you**: mixdown, stems, MIDI and complete project files

The [roadmap](ROADMAP.md) tracks all of it, feature by feature.

## Principles

1. **Your files are yours.** Projects are a documented, open format. No lock-in, including to us.
2. **Private by default.** Audio is processed on your machine. No analytics.
3. **Honest about sound.** Where an effect is our own version of something, we say so and show how close it is.
4. **Free means free.** No feature is held back for a paid plan.

## Run it yourself

You need [Node.js](https://nodejs.org) 22 or newer.

```sh
git clone https://github.com/jayp-st-author/openlab-studio.git
cd openlab-studio
npm install
npm run dev
```

## Contribute

You don't have to write code. Testing an import, designing a drum kit, recording a free sample, translating the interface or describing a bug clearly all move this forward. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

## Credits

What we know about BandLab's project format builds on work shared by [Bandlab2FL](https://github.com/AquaDanCookie/Bandlab2FL) and [bandlab-mcp](https://github.com/BerkantACUN/bandlab-mcp), both MIT-licensed. Thank you.

## Licence

[GNU AGPL v3.0 or later](LICENSE). You can use, change and share OpenLab Studio freely. If you publish a changed version, including as a website, you share your changes too. Music you make with it is entirely yours.

<sub>OpenLab Studio is an independent project. It is not affiliated with, endorsed by or connected to BandLab Technologies. "BandLab" is a trademark of its owner and is used here only to describe compatibility. OpenLab contains no BandLab code, sounds or artwork.</sub>
