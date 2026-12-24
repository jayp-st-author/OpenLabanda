# Architecture

OpenLab Studio is a static web app: audio is processed, stored and exported on the user's machine. Accounts and shared songs will add a server for those who sign in; see [scope.md](scope.md).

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
| `src/export` | WAV, MP3, stems, MIDI | `model`, `midi`, `engine` |
| `src/ui` | Everything on screen | everything |
| `exporter` | Runs on bandlab.com in the user's session | nothing |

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
exact:     the original app's render of the track ------------------------+-> mute/solo -> volume -> pan -> mastering -> master -+-> out
                                                                           \-> send level -> bus effects -> return ^         |
finished:  the original app's mix of the whole song ---------------------------------------------------------------------------+
```

Sends are taken before the fader, as BandLab does. Pan is a balance: each side keeps its own sound and only changes level, along an equal-power curve that is 1 in the middle.

An imported song plays the original app's finished mix (`exactMix`) until something audible changes, and again when that is undone. The tracks run along silently, so changing over takes 10 ms. A key played by hand also changes over to the tracks, until playback stops or starts anew. Exports follow the same rule; stems always come from the tracks and leave out mastering.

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

After import, the song is rendered and compared with BandLab's mixdown. The result is shown in the import report.
