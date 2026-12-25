# Scope

What OpenLabanda.Studio is, and what it will not become. If a feature isn't covered here, the goal is the default: **do what BandLab Studio does, at least as completely, and faster.** Where BandLab already has a feature we want, its behaviour is the spec. Behaviour only: the clean-room rule in [architecture.md](architecture.md) still holds.

This file wins over older statements elsewhere. In particular, "no account" and "no server" in the README and in architecture.md described the first version. Accounts and online songs are now part of the plan, and those lines change when they ship.

## The line

- **People:** we build what helps people *make* music together. We don't build what helps them collect an audience.
- **AI:** we build tools that work on something you made. We don't build tools that make the music for you.

## We want

| | What that means |
|---|---|
| **Sharing and working together** | A core feature, not an extra. Collaborators, live co-working, versions and remixing work the way they do in BandLab |
| **Bands and chat** | A fixed group that shares songs, and a chat inside each shared song |
| **Profiles** | People can publish songs to their own profile. Every song is private until its owner publishes it. Others can listen, and open their own copy only if the owner allows it |
| **A community for presets and plugins** | Publish, find, try and save them inside the studio, with likes, comments, creator pages and following |
| **Community plugins** | Our own effects combined into a new one, with its own name, knobs and look. They never contain code |
| **The Library** | The one part of BandLab's home page we want: your own projects, easy to find and open |
| **Tools that need AI or machine learning** | Noise removal, vocal tuning, vocoder, harmonizer, vocal effect chains, splitting a song into stems, AutoMix, audio to MIDI |
| **Free sounds** | Royalty-free loops and samples from public sources with clear licences. BandLab's own library is left out |
| **Phones** | Android and iPhone. First: listen, record and make small edits. The full editor stays on the computer for now |

## We don't want

| | Such as |
|---|---|
| **A social network** | Discovery feed, discovery tab, trending, and the rest of BandLab's home page |
| **AI that generates music** | Beat, melody, song or idea generators, and typed lyrics sung by a computer |
| **Release services** | Distribution to streaming platforms, or anything else to do with releasing a track |
| **Paywalls** | Features or limits that only paying removes |
| **Ads** | Of any kind |

Not now, and probably never: an AI voice changer.

## Accounts and storage

- Anyone can use the studio, with songs kept on their own computer.
- Online songs, co-working and publishing are for invited people while the group is small.
- Sign in with Google, an email link, or email and password.
- Running it must cost nothing for now. Storage is the limit to design around.

## Order

By January 22, 2027:

1. Bringing BandLab songs over
2. Making a full song: record, edit, mix, export
3. Sharing and co-working
4. On phones: listen, record, small edits

After that: community presets and plugins, then the rest.

Speed comes before extras throughout. BandLab being slow, and its paywalls and limits, are the two things we most need to beat.
