# Architecture

OpenLabanda is a static web app: audio is processed, stored and exported on the user's machine. Accounts and shared songs need Firebase, a small Vercel function and Backblaze B2, for those who sign in; see [online.md](online.md).

## Parts

| Folder | Job | May import from |
|---|---|---|
| `src/model` | Project format, edits, undo | nothing |
| `src/effects` | Effect registry and DSP | `model` |
| `src/instruments` | Instruments and drum kits | `model`, `effects/types` |
| `src/midi` | Standard MIDI file reading and writing | `model` |
| `src/engine` | Playback, recording and offline rendering | `model`, `effects`, `instruments` |
| `src/analysis` | Pitch, key, tempo and notes from sound | `engine/fft` |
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
- **The project is immutable data.** Edits return a new project and share what didn't change, so undo is a list of references.
- **One audio graph for listening and exporting.** The same builder runs on a live `AudioContext` and an `OfflineAudioContext`, so an export is what you heard.
- **The context runs at 44.1 kHz.** BandLab's renders are 44.1 kHz; matching it means imported audio is never resampled.
- **AudioWorklets are self-contained source strings** loaded through a Blob URL (`src/engine/worklet.ts`), so they work in the browser, offline and in tests under Node.
- **Errors** are thrown as `Error` with a sentence a musician can act on.
- **Tests** run in Node with `node-web-audio-api` and measure sound: levels, frequencies, timing. The whole suite should stay under a minute.
- **Clean room.** No BandLab code, sounds, presets or artwork. Effects have neutral names; BandLab's identifiers appear only in the import mapping.

## Signal path of a track

```
editable:  regions / instrument -> auto pitch -> effects (fxMix wet/dry) --+
exact:     the original app's render of the track -> effects added since --+-> mute/solo -> volume -> pan -> mastering -> master -+-> out
                                                                           \-> send level -> bus effects -> return ^         |
finished:  the original app's mix of the whole song ---------------------------------------------------------------------------+
```

Sends are taken after the fader and before the balance, so a track that is turned down takes its echo along. Pan is a balance: each side keeps its own sound and only changes level, along an equal-power curve that is 1 in the middle.

An imported song plays the original app's finished mix (`exactMix`) until something audible changes, and again when that is undone. The tracks run along silently, so changing over takes 10 ms. A key played by hand also changes over to the tracks, until playback stops or starts anew. Exports follow the same rule; stems always come from the tracks and leave out mastering.

### What an edit leaves alone keeps the original sound

No mixer repeats another one exactly, so changing over to the tracks would change the whole song a little. That is what the rest is for (`exactMix.rest`, `src/engine/rest.ts`):

```
rest       =  finished mix  -  our own mix of the untouched tracks, mastered, before the limiter
after an edit:  tracks -> mastering --(+)-> limiter -> master
                                       ^
                                      rest, without the parts of the tracks that changed
```

- With nothing changed, tracks and rest add up to the finished mix again, below -80 dB.
- Whose part is whose can't be known, but estimated. For every block of 2,048 frames, 16 bands and both sides, a track owns as much of the rest as its loudness and its unlikeness to the finished mix suggest. `src/import/rest.ts` measures this in the background after an import, in workers (`src/import/lanes.ts`): about 5 seconds for a song of four minutes on a computer with eight cores to spare, and longer with fewer or after a reload. The shares travel inside the WAV file of the rest, as a chunk other programs skip.
- `keptParts` compares every track with how it was: clips, effects, sends, buses, fader and pan. A quieter track takes its part along; a changed clip loses its part only for as long as it sounds.
- The mastering step joins tracks and rest, because both have to meet before the limiter. Its spectra are taken at fixed places in the song, so it sounds the same wherever playback starts.
- Another mastering, or none, doesn't fit the rest any more. Then our mixer plays alone, and the app says so.
- `exactMix.untouched` holds the song as it was imported, so the rest can also be measured after an edit.
- A rest only completes the mixer it was measured with. So it carries a version, `MIXER`. Whoever makes anything sound different raises that number, and songs imported before measure their rest again when they are opened.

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
- A change to the effects that are in the render, to tuning, instrument or their automation concerns everything, so it switches the whole track to `editable`, and so does a change of tempo.
- At most `MOST_MADE` clips and notes are remembered in `made`, because it travels to others in one message and is compared at every step of a drag.
- `made` is there from the moment a song is opened (`withOriginals`), not from the first edit. Otherwise undoing that edit could remove it while someone else's edits stay.

### Effects added to an Exact track

`exact.fx` holds the effects that are in the render. What is turned on after the last of them plays on top of the render, and the track stays Exact (`layers` and `fits` in `src/model/ops.ts`). One wet/dry mix can't reach into the render, so with the mix anywhere but at 100 % that only works if the render has no effects of its own.

- A `Strip` then has two chains: one for our own sound, up to where the render comes in, and one that both go through. Each delays the sound by its own latency, so automation in them is timed separately (`chains[].after`, `Lane.late`).
- The track's part of the rest is added behind mastering and can't go through the new effects. It becomes louder or softer with how much of the render they leave: `src/engine/added.ts` plays the loudest 4 seconds of the render through them and projects the result onto the original. An effect that does nothing leaves the finished mix as it was, below -60 dB.

The mastering itself is learned from the finished mix: gains and delays for 16 bands, by level (`learnMastering`). Its sums, and those that line the two mixes up, are done in the same workers, one part of the song each. They are always added up in the same order, so the result doesn't depend on how many workers there are.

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

The exporter is started by the user, reads one project at a time at an unhurried pace, writes nothing to the account and sends nothing anywhere except to the user's own computer.

It saves a ZIP (stored, not compressed):

```
manifest.json        { format: "openlab-bandlab-export", version: 1, exportedAt, revisionId, title,
                       files: { samples: {sampleId: path}, renders: {trackId: path}, mixdown: path|null },
                       problems: string[] }
revision.json        the project data exactly as BandLab returned it
samples/<id>.<ext>   clip audio and .mid files
renders/<id>.wav     BandLab's render of each track
mixdown.<ext>        BandLab's finished mix
```

After import, the song is rendered and compared with BandLab's mixdown, once with our mixer alone and once with the rest. The import report always shows similarity, difference left and the worst second of both.
