# What we know about BandLab's project format

BandLab doesn't document its format. This page lists what the importer relies on and how sure we are.

Most of it was worked out by [Bandlab2FL](https://github.com/AquaDanCookie/Bandlab2FL) and [bandlab-mcp](https://github.com/BerkantACUN/bandlab-mcp), both MIT-licensed. Thank you. No BandLab code is used here.

- **Seen**: reported from real projects by those tools.
- **Measured**: checked by us on the sound or the answers of a real project, so far one.
- **Assumed**: our reading. It fits what was seen, but nobody has measured it.

The importer treats every field as optional and ignores what it doesn't know. If a song of yours proves something here wrong, please [open an issue](https://github.com/jayp-st-author/OpenLabanda/issues).

## The song (a "revision")

| Field | Meaning | |
|---|---|---|
| `id`, `parentId`, `songId`, `song.name` | This version, the one before, the song | Seen |
| `metronome.bpm`, `.signature {notesCount, noteValue}` | Tempo and time signature | Seen |
| | The tempo counts quarter notes, also in 6/8 | Assumed |
| `volume` | Master fader, linear | Seen |
| `key` | Song key, such as `A major` or `C# minor` | Measured |
| `mastering {preset, intensity, bypass}` | Mastering, `intensity` 0..100. Heard only in the mixdown. BandLab shows the preset `cdMaster` as "Universal" | Measured |
| `mastering {inputGain, lowFreqGain, midFreqGain, highFreqGain, eqBypass}` | Level going in, in dB, and tone | Measured; tone in dB assumed |
| `description`, `lyrics {content}` | Text and lyrics of the song | Measured |
| `mixdown {id, status, file}` | The finished mix | Seen |
| `samples[]`, `tracks[]`, `trackGroups[]`, `auxChannels[]`, `samplerKits.samples[]` | See below | Seen |

## Samples

`id`, `name`, `isMidi` and `status` (`Empty`, `NotReady`, `Processing`, `Ready`, `Corrupted`). Some carry an address in `audioUrlWav`, `audioUrlOriginal`, `file`, `fileUrl`, `audioUrl`, `url` or `midiUrl`. Otherwise the file is at `static.bandlab.com/samples-formatted/{id}/{id}.m4a`, or `.mid` for notes. *Seen.*

## Tracks

| Field | Meaning | |
|---|---|---|
| `type` | `voice`, `guitar`, `piano`, `synth-pads`, `drum-machine`, `creators-kit`, ... | Seen |
| `order` | Position from the top | Seen |
| `volume` 0..2, `pan` -1..1, `fxMix` 0..1 | Linear | Seen |
| `isMuted`, `isSolo`, `isFrozen` | | Seen |
| `soundbank` | Instrument, as text or `{name}` | Seen |
| `colorName` or `color` | A name such as `Red`, or a hex colour | Seen |
| `sampleId` | One sound for the whole track, when it has no regions. Ignored if the sample is `Empty` or called `regions-mix` | Seen |
| `auxSends[] {id, sendLevel, automation}` | Send to a shared effect | Seen; where it is taken is unknown |
| `patterns[] {notes, sampleId}` | Drum rows and a MIDI file. Regions place the patterns on the timeline. A hit can be one tick at 15,360 ticks per beat | Seen |
| `samplerKit.kit.layers[]` | Each pad has a pitch and a sample ID from `samplerKits.samples[]`, plus start and end times, volume, pan and pitch shift | Seen |
| `layers[].launchMode` | 1 stops with the key, 0 plays to the end | Assumed |
| `layers[].attackTime`, `releaseTime` | Seconds, up to 0.0004 and 0.01 so far | Seen; the unit is assumed |
| `layers[].isLoop` | Repeats the part while the key is held. So far always `false` | Assumed |
| `layers[].tone`, `isToneEnabled` | Not a low-pass: a pad with `tone` 720 is as bright in BandLab's own recording as its sound is without a filter, and has 25 to 40 dB less below 240 Hz. Not imported | Measured, on one pad; what it does is unknown |
| `layers[].color`, `crossfadeDur`, `loopStartTime`, `loopEndTime`, `attackCurve`, `releaseCurve` | So far always 0, or the start and end of the part. Not imported | Seen; meaning unknown |

The exporter includes referenced pad sounds and patterns even when no clip uses them. OpenLabanda.Studio keeps unused patterns off the timeline until you place them in the drum editor. For a pattern without a region, it estimates the length by rounding the last note up to a whole bar. An older export may lack the sounds behind a sampler. Export the original project again to recover them. A track recording alone cannot supply the individual pads.

Every track also has a sample called `regions-mix`, status `Empty`, without a file. *Measured.*

## Renders and the finished mix

BandLab's own WAV of a track includes its instrument, tuning and effects, and is taken before the fader and pan. *Seen.* The rest is *measured*:

- All renders start at 0 and line up to the sample. Each ends with its last clip plus the tail of its effects, so their lengths differ.
- On three mastered songs the finished mix ran 44 samples (1 ms) behind the tracks. `src/import/finish.ts` measures this delay for each song. Whole-song export includes the leading samples. Playback from zero uses the time available before the first beat to play them. Seeks and loops follow the aligned timeline.
- Renders are 16-bit and clip where clips are boosted. If a track has only audio clips at normal speed and pitch, no active effects and no active tuning, playing its clips matches the render to -68 dB without the clipping. Such tracks arrive as Editable, all others with a render as Exact.
- A track's file isn't always what the finished mix has of that track. In four of six songs our mixer alone leaves -13 to -22 dB, and in the other two only -2 and -4 dB, with every fader, pan and automation point where the mix has them. Two things account for nearly all of that:
  - Files of loud tracks are cut off at full scale. In two of three such drum tracks the mix has them whole: 2 to 3.4 on average where the file reads 1. The third isn't louder there, because that mix is cut off at full scale itself, but it has another waveform, and a kick that rings 0.6 s longer than in its file.
  - Tracks with vocal tuning on can have the same loudness in both, within 0.4 dB in each band of a track without effects, but another waveform: shifted against each other by an amount that jumps. That goes for all nine such tracks in the three songs of 2023 to August 2025, and for none of the six in the two songs of August and October 2026. A newer tuning on BandLab's side would explain it. *Assumed.*
- `measureRest` looks for both kinds (`unlike`; a file that is cut off only counts when the mix has something else at those moments), and the import report names those tracks.
- M4A files begin with 2048 samples of silence that only their `iTunSMPB` tag reveals. We leave it out.

## Regions

| Field | Meaning | |
|---|---|---|
| `startPosition`, `endPosition`, `fadeIn`, `fadeOut` | Seconds on the timeline | Seen |
| `sampleOffset` | Seconds into the sample. Negative means silence first | Seen |
| | Counted on the timeline: at speed 1.5, an offset of 2 begins 3 seconds into the sample | Measured |
| `loopLength` | Seconds on the timeline; 0 means no loop | Seen |
| `playbackRate`, `pitchShift` | Speed, semitones. The pitch stays when the speed changes. A negative speed plays the clip backwards, and `sampleOffset` then counts from the end of the file, with the silence that fills its last packet of 1,024 samples; browsers cut that off. Checked against BandLab's track renders | Seen |
| | BandLab's time stretching puts the sound (46.4 ms × (1 − speed) + 55 ms × (pitch ratio − 1)) ÷ speed early: 20 ms early at speed 0.7, 15 ms late at 1.5, 7 ms early two semitones up. It is a phase vocoder: windows of 4096 samples, 1024 apart, that lie on the song's timeline and not on the clip's, so the same clip sounds a little different elsewhere. A clip begins as the plain recording and repeats are one sound. `src/engine/stretch-frames.ts` does the same | Measured on 11 clips without effects in three songs: 94 to 100 % similar, wave by wave |
| `gain` | Linear, and can be well above 1 | Measured |
| `pitchTimeCorrection` | `true` or `null` keeps the pitch when the speed changes; only `false` lets it follow | Measured |

A region on an instrument track points at a `.mid` file. Notes sit on beats, so a file written at another tempo, or with none, is fitted to the song's tempo. If `playbackRate` expresses the same change, it is applied once. *Assumed.*

## Automation

`automation {volume, pan, fxMix}` on a track, `automation {parameter}` on an effect and `automation` on a send hold points `{position, value}`. `position` counts **seconds** on the timeline. *Measured for track volume against the mix and individual tracks at 84 and 120 BPM. Assumed for the other lanes.* Automation replaces the fixed value. Between two points of a volume lane it is the place of the fader that moves evenly, and its gain is that place squared: `(√a + (√b − √a)·u)²`. *Measured on seven fades between 1 and 15 seconds long, in two songs.* Sends are taken to do the same, and the other lanes to be straight. *Assumed.*

## Unusual projects

What the import does with values that are rare, odd or missing. Everything that can't stay as it was is named in the import report. `test/odd-songs.ts` makes up projects that mix all of this, and `test/import-odd.test.ts` checks that each clip, note, effect and automation point is in the song or in the report. How BandLab itself treats these values is *assumed*.

| In the project | Here |
|---|---|
| Tempo outside 20 to 400, or none | The nearest, or 120. Clips and notes keep their seconds |
| Time signature we don't have, such as 5/3 | The nearest. Only the bar lines differ |
| Key we can't read, such as `A dorian` | Left open |
| `startPosition` below 0 | The part before 0 is cut off; the rest stays in place |
| No `endPosition` | The clip lasts as long as its sample's `duration` |
| Clip without a length, or over before 0 | Left out and counted |
| Clip whose file is missing or damaged | Left out and counted. If the track has a render, that plays |
| `loopLength` under 10 ms, or more than 100,000 repeats | No repeats |
| Volume, pan, gain, send, speed or pitch out of our range | The nearest value |
| Fades longer than the clip | As long as the clip |
| Automation out of order, at one time, or after the end | Sorted. Two points at one time are a jump. All are kept |
| Automation lane, or field, nobody knows | Named in the report. The track plays its render |
| Effect we don't know | Kept as `bandlab:<slug>`, passes sound through |
| Another version of an effect we know, such as `gater` for `gater2` | The one we have |
| `preset` with a name but no `effects` | Named in the report. The track plays its render |
| `tonic` of the vocal tuning can't be read | Tunes to `targetNotes`, or to the nearest note of any kind |
| Sampler layer with `minKeyRange` and `maxKeyRange` around its `pitch` | Also plays on those keys, higher and lower unless the kit has `transposable: false` |
| `mutexGroups` of a layer | The first one becomes the pad's choke group |
| Several layers on one key | Only the first |
| Send to a channel that isn't listed | Gets a shared effect of its own. Without an `id`, left out |
| Two tracks with one `id` | The first gets the render, the other plays its clips |

## Effects

When a control has different units or choices here, the import keeps the original value in `importedParams` alongside the working controls. A dotted sixteenth, for example, lasts 3/8 of a beat in both studios. The octaver knobs are read on a 0–10 scale, and the leveler uses the magnitude of the threshold. These conversions also apply to automation. The preset name for vocal tuning is kept in `autoPitch.importedName`. Switching to Editable uses OpenLabanda.Studio's processors, so the sound may change even with matching controls.

What some settings turned out to do, from comparing BandLab's own track files with the recordings they were made from. *Measured*, on two or more tracks unless it says one.

| Setting | What it does |
| --- | --- |
| `bossGE7.level` | 9 makes it 15 dB louder |
| `ddelay.dry`, `.wet`, `.level`, `.time` | Dry is at full level from 50 up, echoes follow the square of `wet`, `level` counts 0.4 dB per step (one track), and 0.018 s sounds after 0.106 s |
| `tapeSimulator.level`, `.drive`, `.speed` | Twice the number in dB. More drive isn't louder. Highs stay up to 12 kHz even at speed 4.5 (one track) |
| `overdrive` | Its ceiling is about 14 dB below `outputGain`; `amount` only pushes harder against it, 1.7 dB a step |
| `cleanLimiter.threshold` | What it takes away comes back as gain (one track) |
| `reverbHybrid.roomSize` | Tails last 0.5 s at 2, 0.92 s at 6.2 and 2 s at 8.8. `roomShort` returns 7 dB less than other spaces and `largeHallShort` 11 dB less (one track each) |
| `simpleStudioReverb` | `color` mainly moves a low cut, from 260 Hz to 1.1 kHz. All sizes start equally loud |
| `expGate` | Shuts to about -36 dB, not to silence |
| `dimensionD` | Leaves the middle alone and only adds sides |
| `springReverb2` | The same on both sides |

A track file is clipped at full scale after its effects. In one drum track a quarter of all samples are. Ours is not clipped there.

`effects` is a list, or `{effects: []}`. Each has `slug`, `bypass`, `params` and `automation`. *Seen.* `src/effects` lists which slugs have a counterpart; others are kept as `bandlab:<slug>` and pass sound through.

`auxChannels[]` holds one shared effect, preset `sharedReverb`, with a `returnLevel`. *Seen.* Its sound is not described, and BandLab's own mix of two songs that use it has no trace of it: in their quiet places the tracks alone are as loud as the mix, to 0.1 dB. *Measured.* So ours stands in, turned all the way down. Our shared effects can't move, so automation on one, or on its level, becomes a note.

`autoPitch` has `tonic` (`tonic_CSharp`), `scale` (`scale_major`), `mix`, `responseTime`, `bypass` and more. `slug` is the kind: `classic` only tunes. `natural` also evens out by about 2:1 from -17 dB, 3 dB up (*measured* on one track). `modernRap` adds the voice one octave lower with its vowels kept, and lifts quiet notes by up to 15 dB (*measured* on four tracks). The import adds effects for these two. Others, such as `bigHarmony`, add voices we don't. `targetNotes` (0 is C) can be left over from an earlier key, so it only counts when the scale has no name we know. *Seen.* The unit of `responseTime` is unknown: 0 to 1 is read as slowness, larger numbers as milliseconds. *Assumed.*

How the tuning itself works, *measured* by comparing renders of three tracks that have no effects with the clips they are made of:

- It plays the voice faster or slower, so vowels move along with the pitch. The reading point stays between 0 and about 1.1 periods behind and jumps a whole period when it leaves that range, with a crossfade of 32 samples. Rebuilt from the measured reading points, two of the renders are 99.7 % similar.
- The speed changes once a period, at multiples of 5 samples from the first sound on. The period fits a comparison of the last two periods, to 0.09 samples in the middle case. At `responseTime` 0 there is no glide.
- Without a pitch it looks again every 670 samples, in the last 1340. Until the first note the sound passes unchanged. After it, sound without a pitch plays 10 cents too high, and the reading point stays where it was. Silence between two clips starts it afresh.
- A held note stays until the voice is 0.2 to 0.3 semitones past the middle between two notes.

Ours does the same, except that sound without a pitch keeps its pitch, and the reading point goes back after 0.12 s without one. The rule by which BandLab decides that there is a pitch isn't known. One different decision moves the waveform by part of a period until the next pause, so ours sounds alike but isn't the same waveform.

## Where the exporter gets it

Relative to `https://www.bandlab.com/api/v1.3`. *Measured* unless noted.

- `GET revisions/{id}?edit=true`: the song.
- `POST`, then `GET revisions/{id}/tracks/{track}/download-options/wav-44100-16bit`: starts a track download, then has `url` once it is ready, usually within seconds.
- The same without `/tracks/{track}`: tried first for a lossless finished mix. BandLab refused it within about a second for the one project we tried (2026-12-24), so it may not exist. The exporter then takes `mixdown.file`.
- `file` of a sample or of the mixdown: an M4A that needs no sign-in.
- `GET users/{user}/songs?limit=30`, then `?after={cursor}&limit=30`: somebody's Library, the last changed first, as `{ data, paging: { cursors: { after, before }, itemsCount, limit } }`. Each song has `id`, `name`, `author`, `collaborators` (or null), `modifiedOn`, `picture: { url, isDefault }`, `canEdit`, `isCollaborator` and more, but no revision id. `itemsCount` is only the number on this page; BandLab gives no total. The last page has no `after` (seen 2026-12-25, page 5 of 5). BandLab's own page asks for 30. The exporter asks for 100, takes what it gets, and goes back to 30 if the first page is refused. *Whether BandLab gives more than 30 is not measured.* For other people's songs that this person works on, `canEdit` is `false` and `isCollaborator` is `true`, while `canEdit` of their revision is `true` and BandLab's page has a Studio button.
- `GET songs/{song}`: the same fields, and `revision.id`, the newest version.
- `picture.url` takes a size after it, such as `/80x80`. The exporter asks for `/640x640`. *Assumed.* Whether the image servers let the page read it is unknown. If not, the song has no picture.

The Library page asks for addresses with the user's own id in them: `users/{user}/songs?`, `users/{user}/conversations/count` and `users/{user}/membership-plan`. The exporter reads the id from the page's list of resources.

Cookies alone get a 401. The API wants the headers `Authorization`, `Accept-Language`, `X-Client-Id` and `X-Client-Version`; without the last, it answers 400. The studio makes all its calls in the first two seconds or so after loading. The exporter therefore opens `/studio?id={id}` in a hidden frame and copies the headers from the first call there, which came after 613 ms. BandLab allows such frames on its own pages (`X-Frame-Options: SAMEORIGIN`). *Measured.*

## From BandLab's tab to OpenLabanda.Studio's

The exporter opens OpenLabanda.Studio at `#receive` and hands it the song with `postMessage`, so there is no file to save. The sender is `tabSink` in `exporter/core.js`, the receiver is `src/import/receive.ts`. Every message is an object with `openlab: 1` and a `type`:

| From | `type` | Also holds | |
|---|---|---|---|
| OpenLabanda.Studio | `ready` | `again` | When it can listen, then every second until `begin`. A browser that kept an older studio gets the newest one first, so this can take a moment. `again` is true on the repeats; without it, a `ready` after `begin` means the tab was reloaded |
| Exporter | `begin` | `manifest`, `revision`, `total` | The manifest has no `files` or `problems` yet. `total` is the most files to expect, for the progress bar |
| Exporter | `busy` | | The answer to a repeated `ready` while it isn't ready to begin, so that OpenLabanda.Studio goes on waiting |
| Exporter | `file` | `path`, `blob` | Paths are those of the ZIP |
| OpenLabanda.Studio | `got` | `path` | The next file is sent only after this |
| Exporter | `end` | `problems`, `files` | Both as in the ZIP's manifest |
| Either | `cancel` | | Stop, and drop what was received. After a cancel the exporter also answers a late `ready` with it, until its panel is closed |

Both sides check `event.source` and `event.origin`. OpenLabanda.Studio accepts only `https://www.bandlab.com`, and only the window that opened it. The exporter posts only to OpenLabanda.Studio's exact origin. OpenLabanda.Studio cancels at the first message that makes no sense. Each side looks every second whether the other tab is still open, and the exporter gives up when OpenLabanda.Studio doesn't answer for two minutes. OpenLabanda.Studio gives up, with a `cancel`, when it has heard nothing for 90 seconds before `begin`. Sign-in headers are never part of a message.

### Asked by the studio

"Bring my BandLab songs" opens BandLab's Library with `window.open`, so the exporter there has the studio's tab as `window.opener`. It then needs no second press and no new tab:

| From | `type` | Also holds | |
|---|---|---|---|
| Exporter | `hello` | `quiet` | To the tab that opened this one, up to three times in 1.2 seconds. From the extension, which runs when a page loads, once a second for up to 40 seconds, and with `quiet: true` because nobody pressed anything. Not on the page of a single song |
| OpenLabanda.Studio | `go` | `deleted` | BandLab's ids of songs and versions that were deleted in the studio |
| OpenLabanda.Studio | `taken` | | Instead of `go`: another tab is already receiving a library. The exporter lists nothing |

`awaitHello` in `src/import/receive.ts` waits for `hello`, and `receiveLibrary` in `src/import/library.ts` sends `go` once this tab is the only one that receives. The receiver is `knock` in `exporter/core.js`. OpenLabanda.Studio answers a press for as long as the tab it opened is there and no library is coming over, on every screen, and a `quiet` one only while its Library says that it waits. It answers only to `https://www.bandlab.com`, and only to the very window it opened. The exporter takes the answer only from its opener at OpenLabanda.Studio's exact origin. After `go` everything is as below, with the two tabs' roles unchanged: `ready` comes next. Without an answer the exporter shows its list and opens a tab of its own. That is also what happens when signing in cut the two tabs apart. *Which sign-ins do that is not measured.*

A `cancel` from the exporter can have a `why`: `left` when its page went elsewhere, `choosing` when somebody wants to choose the songs. Then OpenLabanda.Studio waits for the next `hello`.

### A whole library

Without `go`, on BandLab's Library page, the exporter opens OpenLabanda.Studio at `#receive-library` and sends many songs over the same line, in two rounds: first everything but the tracks' WAVs (`part: 'project'`), which is enough to make a song, then those (`part: 'renders'`). In the first round it looks up the newest version of each song just before its turn, so the first one doesn't wait for the others. Songs that aren't in the studio yet go first. One that is complete there, and that BandLab's list gives the same `modifiedOn` as when it came, isn't looked up at all. The sender is `exportLibrary`, the receiver `src/import/library.ts`. `ready`, `file`, `got` and `cancel` are as above, but a `got` means that the file is stored, and a `cancel` drops nothing.

| From | `type` | Also holds | |
|---|---|---|---|
| OpenLabanda.Studio | `ready` | `list` | As above. `list: true` says that it takes a `list` |
| Exporter | `list` | `songs`, `auto` | Once, after such a `ready` and before anything is looked up. The chosen songs as `{ id, title, modifiedOn }`. `auto` as in `library` |
| OpenLabanda.Studio | `known` | `songs`, `free` | The answer. By song id, the songs that are here: with the revision id if it needn't be looked up, otherwise null. `free` as in `have` |
| Exporter | `library` | `songs`, `auto` | After a `list`, once for each song that is looked up, with only that one in it. Without a `list`, once after `ready` with all of them. The songs as `{ id, revisionId, title }`, where `id` is the song's in all its versions. `auto` is true when nobody chose them, false when somebody did after `go`, and absent otherwise. One whose newest version could not be looked up has its song id there, and comes back in `failed` |
| OpenLabanda.Studio | `have` | `songs`, `free` | The answer to each `library`. By revision id, `files` (whole paths) and `done`: `no`, `project`, `all` or, only if `auto` is true, `deleted`. None of these files is sent again, and nothing of a deleted song. `free` is the bytes songs may still take, or null when the browser doesn't say |
| Exporter | `begin` | `revisionId`, `part`, `manifest`, `revision`, `total` | A song that can't be read has none. If BandLab wants no more requests in the middle of a song, its `end` is left out, so it doesn't count as complete |
| Exporter | `end` | `problems`, `files` | `files` also lists what was there before |
| OpenLabanda.Studio | `saved` | `revisionId` | The next song begins only after this. It is held back while more than one song is waiting to be made |
| OpenLabanda.Studio | `busy` | | Every ten seconds while `saved` is held back, so the exporter doesn't take the tab for dead |
| OpenLabanda.Studio | `full` | | There is too little room left. The exporter stops |
| OpenLabanda.Studio | `taken` | | Instead of `ready`: another tab is already receiving a library. The exporter stops |
| Exporter | `library-end` | `stopped`, `failed` | `stopped` is what ended it early, or null. `failed` lists `{ revisionId, title, reason }` for songs that couldn't be read or have parts missing. Without a `revisionId` the title counts |

An older OpenLabanda.Studio doesn't say `list`. Then the exporter looks up all songs first and sends one `library`, as an older exporter always does. The studio keeps the `modifiedOn` of the list with each song's original (`modifiedOn`), and one that came before it did so is looked up once more.

OpenLabanda.Studio leaves room for people's own work: 500 MB, or 5 % of what the browser allows if that is less. It stops the transfer before a round of a song that would usually take more than the rest (110 MB for the first, 140 MB for the second), and before any file that does.

Songs deleted in the studio stay away when `auto` is true. For those deleted for good the studio remembers BandLab's ids, and nothing else, in `localStorage` (`openlab:deleted`). It looks again before it begins a song, because the lookup can take long. Otherwise choosing a deleted song brings it back, and its ids are forgotten once it is saved. At most 10,000 ids are kept, and the oldest go first. The id of a song counts only while no other version of it is in the Library. Songs that came over with an exporter before 0.3.0 are known by their version only.

A song is `done` only if nothing failed in it. Otherwise the next time asks for the missing parts again. Either side passes over a `type` it doesn't know.

What the exporter does when something goes wrong while a library comes over:

| | |
|---|---|
| No answer at all | Tries the same address again after 5, 10, 20, 40, 60 and 120 seconds, then stops the queue. A file on a site that has never answered is only noted, because that site may not let the page read it |
| 401 | Takes the page's sign-in again. If that doesn't help, it leaves out this song, and stops at the second such song in a row |
| 403, 404 | Leaves out the song |
| 429 | Waits as long as BandLab says. It stops at the third time, or when that is more than five minutes |
| 5xx for a project | Three more tries within 35 seconds, then it leaves out the song |
| Three songs in a row that can't be read, or whose tracks all fail | Stops the queue |

Time in which the computer sleeps doesn't count towards any limit. To try all of this by hand with made-up songs, see `test/try-library.config.ts`.
