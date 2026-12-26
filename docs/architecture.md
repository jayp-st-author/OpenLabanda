# Architecture

OpenLabanda.Studio is a static web app: audio is processed, stored and exported on the user's machine. Accounts and shared songs need Firebase, a small Vercel function and Backblaze B2, for those who sign in; see [online.md](online.md).

## Parts

| Folder | Job | May import from |
|---|---|---|
| `src/model` | Project format, edits, undo | nothing |
| `src/effects` | Effect registry and DSP | `model` |
| `src/instruments` | Instruments and drum kits | `model`, `effects/types` |
| `src/midi` | Standard MIDI file reading and writing | `model` |
| `src/engine` | Playback, recording and offline rendering | `model`, `effects`, `instruments` |
| `src/analysis` | Pitch, key, tempo, notes and chords from sound | `engine/fft`, types of `model` |
| `src/storage` | Autosave and `.olab` project files | `model` |
| `src/share` | Ordered changes, undo and live presence | `model`, `storage` |
| `src/online` | Optional sign-in, shared songs, file transfer and chat | `model`, `storage`, `share` |
| `src/import` | Turning other formats into projects | `model`, `midi`, `storage`, `effects`, `engine` |
| `src/export` | WAV, MP3, M4A, stems, MIDI | `model`, `midi`, `engine` |
| `src/ui` | Everything on screen | everything |
| `exporter` | Runs on bandlab.com in the user's session | nothing |
| `doorman` | The function that decides who may do what online | nothing, and it has no dependencies |
| `firebase` | Rules of the online database | nothing |

## Decisions

- **TypeScript, React 19, Vite, zustand.** New dependencies need a reason a few lines of code can't answer.
- **Imports carry the `.ts`/`.tsx` extension.** Named exports only. Two spaces, single quotes, semicolons.
- **Units** are defined once, at the top of `src/model/types.ts`: seconds, linear gain, pan -1..1.
- **A loop can begin inside a repeat.** `loopLength` is one repeat in timeline seconds, and the optional `loopPhase` is how much of the first one lies before the clip. It is only written where it isn't 0; `phaseOf`, `loopStart` and `withLoop` in `src/model/ops.ts` read and write it.
- **The project is immutable data.** Edits return a new project and share what didn't change, so undo is a list of references.
- **One audio graph for listening and exporting.** The same builder runs on a live `AudioContext` and an `OfflineAudioContext`, so an export is what you heard.
- **The context runs at 44.1 kHz.** BandLab's renders are 44.1 kHz; matching it means imported audio is never resampled.
- **AudioWorklets are self-contained source strings** loaded through a Blob URL (`src/engine/worklet.ts`), so they work in the browser, offline and in tests under Node.
- **Sounds keep every sample.** A recording or render is stored as a WAV of 16 or 24 bits if this browser reads exactly the same samples back from it, otherwise as 32-bit float. In `.olab` files, which are ZIPs, WAVs are deflated when that saves more than a tenth. For their way online they become FLAC (see [online.md](online.md)).
- **Errors** are thrown as `Error` with a sentence a musician can act on.
- **Tests** run in Node with `node-web-audio-api` and measure sound: levels, frequencies, timing. The whole suite should stay under a minute.
- **Clean room.** No BandLab code, sounds, presets or artwork. Effects have neutral names; BandLab's identifiers appear only in the import mapping.

## Signal path of a track

```
editable:  regions / instrument -> auto pitch -> effects (fxMix wet/dry) --+
exact:     the original app's render (-> guide) -> effects added since ----+-> mute/solo -> volume -> pan -> mastering -> master -+-> out
                                                                           \-> send level -> bus effects -> return ^         |
finished:  the original app's mix of the whole song ---------------------------------------------------------------------------+
```

Sends are taken after the fader and before the balance, so a track that is turned down takes its echo along. Pan is a balance: each side keeps its own sound and only changes level, along an equal-power curve that is 1 in the middle.

An imported song plays the original app's finished mix (`exactMix`) until something audible changes, and again when that is undone. The tracks run along silently, so changing over takes 10 ms. A key played by hand also changes over to the tracks, until playback stops or starts anew. Exports follow the same rule; stems always come from the tracks and leave out mastering.

The song's own fade-out (`fadeOut`) comes after all of that, also after the finished mix, over the last seconds before `songEnd`. A render gets it once it is done (`fadeSong` in `offline.ts`); while playing, `Graph.fadeSong` moves the last gain in the mixer along the same line. The playback loop and recordings go without it.

### What an edit leaves alone keeps the original sound

No mixer repeats another one exactly, so changing over to the tracks would change the whole song a little. That is what the rest is for (`exactMix.rest`, `src/engine/rest.ts`):

```
rest       =  finished mix  -  our own mix of the untouched tracks, mastered, before the limiter
after an edit:  tracks -> mastering --(+)-> limiter -> master
                                       ^
                                      rest, without the parts of the tracks that changed
```

- With nothing changed, tracks and rest add up to the finished mix again, below -80 dB.
- Whose part is whose can't be known, but estimated. For every block of 2,048 frames, 16 bands and both sides, a track owns as much of the rest as its loudness and its unlikeness to the finished mix suggest. `src/import/rest.ts` measures this in the background after an import, in workers (`src/import/lanes.ts`), which the import leaves warm for it: about 2 seconds for a song of four minutes on a computer with eight cores to spare, and longer with fewer or after a reload. The import report compares the mixes only after that, so an edit never waits for its numbers. The import itself has workers read the files (`src/engine/files.ts`), and add up the tracks where they are nothing but recorded sound (`src/import/dry.ts`). The shares travel inside the WAV file of the rest, as a chunk other programs skip.
- `keptParts` compares every track with how it was: clips, effects, sends, buses, fader and pan. A quieter track takes its part along; a changed clip loses its part only for as long as it sounds.
- The mastering step joins tracks and rest, because both have to meet before the limiter. Its spectra are taken at fixed places in the song, so it sounds the same wherever playback starts.
- Another mastering, or none, doesn't fit the rest any more. Then our mixer plays alone, and the app says so.
- `exactMix.untouched` holds the song as it was imported, so the rest can also be measured after an edit.
- A rest only completes the mixer it was measured with. So it carries a version, `MIXER`. Whoever makes anything sound different raises that number, and songs imported before measure their rest again when they are opened.

The mastering itself is learned from the finished mix: gains and delays for 16 bands, by level (`learnMastering`). Its sums, and those that line the two mixes up, are done in the same workers, one part of the song each. They are always added up in the same order, so the result doesn't depend on how many workers there are.

### An Exact track with edited clips

`exact.made` holds the clips a render was made from. `src/engine/kept.ts` compares them with the clips there are now and cuts the timeline into pieces (`piecesOf`). Each piece plays the render in its place, the render moved by some seconds, our own sound, or nothing:

- A change is ours from where it begins until our effects have rung out: 3 seconds, or 0.1 without effects or an instrument. If the track is silent then, it stays ours up to the next clip or note.
- Cutting a clip changes nothing. Neither does moving it back.
- A clip that was moved or copied takes its part of the render along, if that part has nothing else in it: no other clip, and a second of silence before it or the same neighbour as now. Automation of effects stays in its place in the song, so with that a moved clip is ours.
- Pieces fade into each other over 10 ms, and the new one is complete where it begins. If the render has another sound right before that moment, the fade comes just after it. What still rings at the end of a piece goes on ringing (`tail`), until the render has something else there.
- On tracks with notes, `src/engine/borrow.ts` looks up what is new in the rest of the render. Notes that begin together make a moment, and a moment fits where the same notes begin together, over the same held ones, and last long enough. Among the places that fit, it takes the row with the fewest jumps, the closest levels and the most similar sound before. Notes that only occur one by one in the render, but now begin together, play from two places at once. Only a moment that fits nowhere is ours.
- Our instrument plays exactly the notes that are ours (`oursOfNote`), and what they leave ringing goes on for 3 seconds beside the render. It is never let in for the end of a note that BandLab's began: the render fades out there, and then there is silence.
- How good that is was measured by hiding six stretches of 6 seconds in each of 18 real drum and instrument tracks and putting them together from the rest. 98 % of the time was found. It is off by 0.4 dB in loudness and 0.6 dB in tone on average, where our own instruments are off by 10 and 14 dB.
- Our own chain runs all along and is only closed (`Strip.own`) while the render plays. So its effects are in full swing when a piece of ours begins.
- A clip moved by less than 20 ms leaves no room to fade in and out, so the old sound just stops there. It would begin twice otherwise.
- A change to tuning, instrument or an effect that changes the pitch concerns everything, so it switches the whole track to `editable`. Other effects can be changed; see below.
- A change of tempo moves all clips and notes, and each takes its part of the render along like any other that was moved (`exact.tempo`). Drums find 97 to 100 % of their hits that way, and faster melodies as much of their notes. At a slower tempo a note may end up to 0.15 seconds early (`EARLY`), because it can't last longer than it did. If more than a quarter of the notes aren't found, our instrument plays the whole track, or two instruments would take turns. Effects in time with the song, such as an echo in quarter notes, and automated ones only fit the tempo they were rendered at (`fitsTempo`), so those tracks become `editable` until the tempo fits again (`exact.left`). Back at the tempo of the import, every time in the song is what it was to the last digit (`settled`), so the finished mix fits again.
- At most `MOST_MADE` clips and notes are remembered in `made`, because it travels to others in one message and is compared at every step of a drag.
- `made` is there from the moment a song is opened (`withOriginals`), not from the first edit. Otherwise undoing that edit could remove it while someone else's edits stay.

### Effects added to an Exact track

`exact.fx` holds the effects that are in the render. What is turned on after the last of them plays on top of the render, and the track stays Exact (`layers` and `fits` in `src/model/ops.ts`). One wet/dry mix can't reach into the render, so with the mix anywhere but at 100 % that only works if the render has no effects of its own.

- A `Strip` then has two chains: one for our own sound, up to where the render comes in, and one that both go through. Each delays the sound by its own latency, so automation in them is timed separately (`chains[].after`, `Lane.late`).
- The track's part of the rest is added behind mastering and can't go through the new effects. It becomes louder or softer with how much of the render they leave: `src/engine/added.ts` plays the track by itself where 4 seconds of the render are loudest and projects the result onto the original. An effect that does nothing leaves the finished mix as it was, below -60 dB.

### Changed effects of an Exact track

`exact.was` holds how the effects were set when the render was made: all of them, with their wet/dry mix and automation. When the ones there are now differ from that in anything that can be heard, the track is guided (`isGuided`):

```
              +-> effects as they were -> match --then--+
own dry sound +                                         +-> guide -> effects added since
              +-> effects as they are --> match --now---+     ^
                                                              render
```

- `src/engine/guide.ts` compares *then* and *now* in windows of 2,048 frames, 512 apart, for each side. The render is filtered by the difference in loudness at every frequency. Where nothing differs the gain is 1, and the render comes out as it went in.
- An equaliser also shifts the phase, and a drive can turn the sound upside down. So the render is turned by the angle between *then* and *now* too, as far as they match: fully where they are the same sound, not at all where they have nothing in common, as with a chorus or most of a reverb.
- A gain goes up to 4. What is still missing, such as the longer tail of a reverb, comes from *now* itself, as much as makes both together as loud as they should be.
- A chorus or a phaser cuts wandering notches into *then*, and the render has its own at other places. Made louder where only ours has one, the render got 3.5 to 5.2 dB too loud. So over 60 windows (0.7 s), an octave up and down and both sides together, what comes out may only be as much louder than the render as *now* is than *then* (`weigh`, `balance`). What is too much is taken from the frequencies that were made louder; the others stay as they are. Measured with a chorus and an overdrive on four instruments, that leaves 0.6 dB on average. A tremolo turned off comes out up to 0.8 dB softer than before.
- Both chains, the guide and the render have different delays. The strip starts the render later, and the guide holds back whatever is early by whole samples (`waits`).
- A render plays the effects before the first changed one only once, for both chains. While listening that isn't done, because the next knob may be one of those.
- Turning a knob only moves the effect in the *now* chain. The strip is built anew when a track begins or ends being guided, and when effects come, go, move or are turned on or off.
- Both chains need the clips and the instrument, so a guided track counts as edited (`isPieced`), and its recordings are loaded. Until they are there, it plays the render without the change. Where one of its clips plays our own sound, that is *now*.
- Effects that change the pitch (`TUNING`) are left out, because no filter turns one note into another. If they are set as before, the others can be changed.
- `was` counts towards `MOST_MADE`. Songs that knew their effects before there was `was` only get it from the untouched song. If a track in one had been changed and set back to Exact, it doesn't get any: its changes weren't heard, and still aren't.
- No filter takes a reverb out of a sound. A change that takes away most of one makes the render softer where it rings, but doesn't make it dry.
- Measured against a known truth, on 23 tracks of three real songs: 43 changed knobs are off by 0.8 dB in loudness on average and 98.8 % similar, where our own effects are off by 4.4 dB and 84 % similar. Of 23 effects turned off, the loudness is off by 1.8 dB instead of 3.8, and the similarity is 97.5 % instead of 84. Below 90 % are a reverb turned off (81 %) and the release of a gate in front of a chorus (86 %).

With no effect of the render left on, an audio track without vocal tuning plays its own clips instead (`playsClips`), without a guide or an equaliser. They are BandLab's recordings, and 25 clips in five songs are 100.0 % similar to BandLab's render of a track without effects. Clips at another speed or pitch count too when they stretch as BandLab does (`isRecorded`): 11 of them in three songs are 94 to 100 % similar. Those imported before that was possible, and those with edited notes, don't. Such a track stays guided. The rest treats both kinds of track the same.

### Our own sound of an imported track

Where a track of an imported song plays our effects and instruments, an equaliser after them (`src/engine/match.ts`) brings it to the loudness and tone of BandLab's render of that track. `src/import/match.ts` measures what that takes in the background, once the rest is known: it renders both versions of the track as it was imported, and compares how loud 28 bands are in every third of a second. The result is ten numbers for each render, in `matches`. They follow from the song, so they aren't part of it: each computer measures them for itself and remembers those of the last 500 tracks. That way they can't get in the way of anyone's edits, and the song stays the same song.

- The same two sounds also say what the equaliser leaves of the difference (`leftBetween`): how far the loudness and the 28 bands are off on average, in dB, wherever BandLab's track is within 40 dB of its loudest moment. The import report lists it by track. Recordings that are only tuned or stretched are measured for that too, but get no equaliser. A track whose render is cut off is compared within the mix, so there its numbers don't count what the file cut off.
- It takes the middle of all moments, not their mean, because one of the two ringing longer says nothing about loudness.
- Two sounds can be too different for an equaliser. So it uses all, half or nothing of what was measured for the bands, whichever comes closest, and sets the loudness last.
- On audio tracks it holds as long as the effects that are in the render come first, and for guided ones. On others, it holds until another instrument is chosen (`matchOf`).
- Files can't hold anything above full scale, so BandLab's render of a very loud track has its peaks cut off (`isCut`), while its mix has them whole. Such a track is compared with the render plus the track's part of the rest instead. That was the case for three of seven drum tracks, and made one of them 7 dB louder.
- Over 47 tracks of five real songs, instruments are off by 2.1 dB in loudness on average instead of 7.5, drums by 4.0 instead of 8.8, and recordings with effects by 1.0 instead of 1.3. A song of 19 tracks with all its instruments and drums switched to ours is off by 0.7 dB on average, and by 4.1 instead of 8.1 dB in its worst second.

### Renders in workers

Browsers run all audio processors of a page on one thread, so `renderProject` gives heavy tracks to Web Workers. Workers have no Web Audio. `src/engine/soft` is as much of it as our mixer uses, put on `globalThis` under the usual names, so the graph, effects and instruments run unchanged.

- Each heavy track is a job. Its sound comes back in pieces of five seconds, which are added to the plain tracks and passed on to one more worker for buses and mastering. If a worker fails or none says anything for a minute, or if there isn't enough memory for one, the browser renders alone.
- Renders in workers take turns, because each may use all the room and processors there are. An error thrown by `onProgress` stops a render like its signal does, and is never a reason to start over.
- Renders leave out buses that are turned all the way down. The project handed to a worker keeps them, because the rest is matched against every track's sends.
- Feedback loops run in Chromium's order, not the specification's: what a loop reads from the node it is heard at is one block old.
- Filters round every sample to 32 bits before they feed it back, as in Chromium. At 5 Hz that changes the level by 6 %. The library of the tests feeds back in 64 bits, so only comparisons with it turn the rounding off (`BiquadFilterNode.rounds`).
- A node or option that `soft` lacks has to be added there first. `test/soft.test.ts` compares every effect with the library, except the compressor: the library has another one, so ours is compared with samples from Chromium.

## BandLab import

Two ways in, one result:

1. **Official downloads.** The user downloads stems, MIDI and the mixdown from BandLab and drops them in. Every track arrives in Exact.
2. **Project export.** The user runs the exporter on one of their own projects. It adds the clips, notes, effects, automation and mixer settings, so tracks are editable too.

The exporter can also bring a whole library, one song after the other (`src/import/library.ts`). BandLab's own version of each such song stays in the store `originals`, and its sounds are assets like any other:

- The song made from it uses the very same assets, so nothing is stored twice. Closing a song sweeps away only what neither a song nor an original uses.
- A song is made as soon as everything but the renders is here, and made anew when those have come. If somebody has edited it by then, it stays as it is, and the renders are only kept with the original. Opening a song saves it too, because the rest is measured then, but that is no edit: `isAsImported` in `src/model/ops.ts` compares the song with `exactMix.untouched`, which has no copy of the picture. A name or picture somebody gave it stays. One that is open waits.
- An original that is `due` has more in it than its song, for example because the page was closed before the song was made. The Library then makes those songs, one at a time.
- An original goes when the song made from it is deleted for good. BandLab's ids of it are remembered, so that it doesn't come back by itself. One that has no song yet is listed in the Library, where what came of it can be deleted.

The exporter is started by the user, reads one project at a time at an unhurried pace, writes nothing to the account and sends nothing anywhere except to the user's own computer.

It saves a ZIP (stored, not compressed):

```
manifest.json        { format: "openlab-bandlab-export", version: 2, exportedAt, revisionId, title,
                       song?: { modifiedOn, author: { name }, collaborators: { name }[] },
                       files: { samples: {sampleId: path}, renders: {trackId: path}, mixdown: path|null, cover?: path },
                       problems: string[] }
revision.json        the project data exactly as BandLab returned it
samples/<id>.<ext>   clip audio and .mid files
renders/<id>.wav     BandLab's render of each track
mixdown.<ext>        BandLab's finished mix
```

After import, the song is rendered and compared with BandLab's mixdown, once with our mixer alone and once with the rest. The import report always shows similarity, difference left and the worst second of both.
