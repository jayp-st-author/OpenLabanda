# Changelog

Everything added, changed or fixed in OpenLabanda.Studio, newest first. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## Unreleased

### Added

- Changing an effect that is already in BandLab's sound no longer switches the track to OpenLabanda.Studio's effects. BandLab's sound stays and only takes on the difference your change makes, and undoing it brings back exactly what was there. Measured with 43 changed knobs on 23 tracks of three real songs, against a version whose right answer is known: off by 0.8 dB in loudness on average, where OpenLabanda.Studio's own effects are off by 4.4. With an effect turned off it is 1.8 instead of 3.8, and 97.5 % similar instead of 84. With all of its effects off, a track plays its own clips, unless they are stretched or tuned. Seconds in which the track is silent stay as they were, within -82 dB of BandLab's mix. Another instrument, vocal tuning and effects that change the pitch still switch the track.
- Effects you add to a track that plays BandLab's own sound play on top of it. Until now the first new effect switched the whole track to OpenLabanda.Studio's effects. Measured with an effect that does nothing, on 25 tracks of three real songs: the song stays within -61 dB of BandLab's mix, where it was up to 6.6 dB off before. Effects that are already in BandLab's sound have a small lock.
- A new tempo no longer takes BandLab's sound away from imported songs. Drum hits, notes and clips are taken from BandLab's recording at their new places. In seven real songs that finds 97 to 100 % of all drum hits, and as many notes when the song gets faster. At a slower tempo, long notes and tracks with an echo in time with the beat still play with OpenLabanda.Studio's instruments and effects. Back at the old tempo, everything is as it was.
- Where an imported track does play with OpenLabanda.Studio's instruments or effects, it now has the loudness and tone of BandLab's version. Measured on 47 tracks of five real songs: instruments were off by 7.5 dB in loudness on average and are now off by 2.1, drums by 8.8 and now 4.0. A song of 19 tracks with all its instruments and drums switched to ours is off by 0.7 dB on average and by 4.1 in its worst second, which was 8.1.
- Changing a beat or a melody on a track that plays BandLab's own sound keeps that sound. Each changed note is taken from another place in BandLab's recording where the same one plays. Measured by hiding parts of 18 real drum and instrument tracks and putting them together from the rest: 98 % was found, off by 0.4 dB in loudness on average. OpenLabanda.Studio's own instruments are off by 10 dB.
- Editing a clip on a track that plays BandLab's own sound no longer switches the whole track to OpenLabanda.Studio's effects. BandLab's sound goes on everywhere you didn't change anything, and moves along with clips you move or copy. Measured on a real song with 19 tracks: the seconds an edit doesn't touch differ from BandLab's mix by -61 dB at worst. Before, that was up to -3 dB.
- The BandLab exporter includes sampler sounds and unused drum patterns. The drum editor lets you place a saved pattern without adding it to the song on import.
- Original effect values and vocal tuning preset names stay in the project when the editor uses different settings.
- A new name, OpenLabanda.Studio, with a new logo and lavender in place of amber. It was called OpenLab Studio. Songs, `.olab` files and presets from before open as always. The studio is now at https://openlabanda.studio. Put the BandLab button in your bookmarks bar again, because the old one opens the old address.
- Project page, licence, roadmap and contribution guide.
- A progress wiki with every feature, what is missing and the milestones, made from the roadmap each time a new version goes online.
- Project format, version 1.
- Editing core: split, trim, loop, stretch, move and duplicate clips; quantize, swing, humanize, legato and transpose notes; automation; tempo changes; undo and redo.
- 64 effects with an effect chain, wet/dry mix, automation and presets; vocal tuning by key and scale.
- 70 instruments, 9 drum kits and a sampler. MIDI files in and out, MIDI keyboards and the computer keyboard.
- Audio engine: playback, looping, metronome and count-in, clip speed and pitch, sends and buses, automation, and exports that sound like playback.
- Recording with takes, latency correction and monitoring. A take survives a full disk, an unplugged microphone and a stalled browser.
- Mastering with seven presets, plus one learned from an imported song's own finished mix.
- The studio itself: timeline, piano roll, step sequencer, waveform editor, sampler, effects, mixer, version history, keyboard shortcuts.
- Songs are saved in the browser as you work, and as `.olab` files when you want one.
- Export to WAV and MP3, stems and MIDI.
- Import from BandLab: tracks, clips, notes, effects, sends, automation, groups, mixer and mastering. Until you change the sound, the song plays BandLab's own finished mix, sample for sample. A report compares it with OpenLabanda.Studio's live mix.
- Exporter for BandLab projects, as a browser extension or a bookmark. It sends the song straight to the studio's tab.
- Import of the stems, MIDI and mixdown you download from BandLab yourself.
- Tuner, key and tempo detection, and turning a recorded melody into notes from the Clip tab.
- Noise Removal, Vocal Tune, a four-voice Harmonizer and a Vocoder, plus 14 vocal presets.
- Phone controls for playback, recording and editing. The production build can open offline after it finishes caching.
- Interrupted microphone and pad recordings can be recovered when you reopen the song.
- What an edit leaves alone keeps BandLab's sound. Until now the first change swapped the whole song to OpenLabanda.Studio's mixer. The import report shows similarity, difference left and the worst second, for the kept sound and for our mixer alone.
- Recording on several tracks at once, from several inputs.
- Take comping: record over a part as often as you like, see all takes below each other and swipe to choose the best bits.
- Editing sung notes one by one: move, tune, stretch, split and join.
- Hearing yourself through the track's effects while you record.
- Metronome sound, volume and count-in length.
- A first version of working on a song together: sharing, live changes, who is where, chat, listen-only guests, bands, profiles and versions. It isn't switched on yet and moves to Firebase and Backblaze first.
- A panel for lyrics and notes, filled from BandLab's lyrics and description.
- Changing the key can move the whole song along.
- Knobs and faders of a MIDI controller can move any control in the studio, endless knobs too.
- Deleted songs can be brought back for 30 days.
- The sound of a video can be imported. Export to M4A. MP3 files are made on several cores at once.
- Playing drum patterns live. An empty song shows three ways to begin.
- 27 ready-made drum patterns, offered as soon as a drum track is empty. A whole pattern can be cleared at once.
- Any drum can take the sound of another kit or of a file.
- The Add track menu has Guitar, Bass, Drum machine, Sampler and Import a file. Guitar and Bass start with an amp and a cabinet.
- Every armed track has its own choice for hearing yourself: off, direct or through its effects. The input dialog can set all armed tracks at once.
- A latency test plays eight clicks, hears how late they come back and sets the timing correction.
- A line under the top bar says while BandLab's sound is still being learned after an import, and how far it is.
- The code and fonts of others are named in the app with their licences.
- Trim several clips together by the edge of one, and nudge clips by milliseconds with Ctrl+Left and Ctrl+Right.
- Remove noise from one clip in three strengths, and go back to the original.
- Export one clip as WAV or MIDI, several as a ZIP, and the notes of one track as a MIDI file.
- Turn a recording of drums into a drum track with kick, snare, hats, toms and crashes.
- The ruler numbers beats when zoomed in and always shows the bar at the left edge.
- Freeze a track to save computing power, and unfreeze it with everything still there.

### Changed

- Vocal tuning works the way BandLab's does: it follows the voice from one wave to the next and changes the pitch once per wave. Measured on 14 tuned tracks of four real songs, up to 45 seconds of each: short pieces of the sound match BandLab's by 76.7 % on average instead of 73.3, and the tone is off by 3.07 dB instead of 3.15. On the three tracks with little or nothing besides tuning, the tone is off by 0.74 dB instead of 0.85. Over a whole song the waves still don't line up with BandLab's. Tuning now delays your voice by half a millisecond while you sing, not 22.
- The Hybrid Reverb's Plate is quieter and narrower, its short tails no longer begin louder than long ones, and a little Spring Reverb is less than before. That is how BandLab's sound: measured on two voices with the Plate, loudness and tone were off by 2.5 and 3.3 dB on average and are now off by 1.0 and 2.2.
- Boom Bass, Synth Bass, Detuned Bass, the Tine Electric Piano, Pizzicato Strings and the House, Dusty, Rock and Studio kits hold their notes and hits longer and keep more overtones. Songs that use them sound a little different. An imported kantele, psaltery or autoharp plays with the Zither. Measured on all 18 drum and instrument tracks of three imported songs against BandLab's sound: loudness is off by 3.7 dB on average, which was 4.7, and tone by 6.7, which was 9.9.
- Long imported songs need much less memory. BandLab's 16-bit recordings of the tracks stay 16-bit until they are played, and are read a piece at a time, with every sample as before. Measured outside the browser with made-up songs that have as much silence as sound: 5 minutes with 32 tracks take 1.4 GB at most while they come in, where it was 2.4, and 15 minutes with 32 tracks take 3.9 GB.
- Working on a song together moved from Supabase to Firebase, with sounds on Backblaze B2 and a small Vercel function deciding access. It is tested against local emulators and ready to switch on once the accounts are set up.
- Our effects sound closer to BandLab's when you switch an imported track to Editable. Compressors, levelers, the de-esser, gate, distortions, tape, delays, choruses and reverbs were measured against BandLab's own track files: on average the tone is off by 2.7 dB instead of 4.5, and the loudness by 0.7 dB instead of 2.1. Songs you made with these effects sound a little different as well.
- The Natural and Modern Rap kinds of vocal tuning come over with what they add besides tuning, such as the low voice.
- Exports with your own effects are about fifteen times as fast: a song of 4:18 with effects on many tracks took 82 seconds and now takes 5 to 6. The comparison in the import report gets faster too.
- Mastering takes less of the processor while you play.
- After an import, OpenLabanda.Studio learns in seconds how to keep BandLab's sound for your changes. A 4:16 song took 43 seconds and now takes 9, and the studio stays smooth meanwhile. Lining up the song and learning its mastering takes about half as long.
- MP3 files are made about three times as fast and sound closer to the song, with the real LAME encoder.
- The default WAV for a song using the original BandLab mix is 32-bit float. With normalization off, a whole-song export keeps the original decoded samples.
- Additional amp, cabinet and room choices for imported tracks, a large hall among them. Their editable sound is an approximation.
- Files from an untouched import are turned down as a whole when they would clip, instead of being cut off at the top.
- Clips from BandLab start on the exact sample BandLab starts them on, and the learned mastering also learns delays. On its own, our mixer now leaves -17.2, -19.8 and -13.4 dB of difference in three test songs, instead of -16.7, -17.5 and -12.3 dB.

### Fixed

- Messages at the bottom of the screen, such as the one about a new version, can be pressed, reached with Tab and read out while a dialog is open, for example the import report. Until now they lay behind it, or on top of it without reacting. "Reload to update" waits for an import from BandLab's downloads, an export, freezing and noise removal, which a reload would have stopped.
- Cutting a clip inside its fade no longer changes the sound. The left half played at full level up to the cut and the right half got a new, shorter fade: in a real imported song one second got up to 8.2 dB louder. Now the fade goes on through the cut, however often you cut, and BandLab's sound of the track plays on. With all clips of three real songs cut in the middle, what differs from BandLab's mix is 84 dB below it; in one of them it was 24. The timeline and the Clip tab show the fade as it is.
- Cutting a recording never moves a sample any more. Where a clip began exactly halfway between two samples, one of its parts could play a sample early or late after a cut or a move. Now one rule decides for the whole clip and all its parts: 4,000 random clips, cut into 16,881 parts, moved, saved and opened, play the same samples as before the cuts. Imported songs measure what BandLab's mix has besides the tracks once more when they are opened.
- When the memory is full, OpenLabanda.Studio says so and what helps. Until now an import could open a song with sounds missing and no error, as if the files were damaged. Now it stops, and nothing is saved. An export ends with a message, and playback stops instead of failing again and again.
- Tuned and stretched clips of an imported song keep their sound when another part of the same recording is cut or deleted. The stretcher began somewhere else, so what BandLab's mix has besides no longer fitted the clips you hadn't touched, after opening the song again and in exports.
- Stretching a clip and putting it back by hand brings back BandLab's sound, and a recording at its own speed is no longer sent through the stretcher. The speed came back as 0.9999999999, so OpenLabanda.Studio's effects played the clip instead. Moving a clip with a fade away from the start of the song and back no longer changes it either.
- Held notes on an imported track are no longer struck twice when two places close together were changed. OpenLabanda.Studio's instrument began a held note again in its middle, in a made-up song 5.1 dB too loud. Now it begins where nobody hears it.
- Notes and drum hits exactly halfway between two samples, like every other sixteenth at 120 bpm, no longer begin one sample earlier or later depending on where you start playing. That changed a hit by up to -16 dB. A part of a song without mastering now also exports with the same synth sound as the whole, where it differed by up to -39 dB.
- A new note on an imported track no longer brings the end of a loud chord with it. It was taken from a place in BandLab's recording where such a chord had just been let go, in a made-up song 8.4 dB too loud for a second. Now another place is used, or OpenLabanda.Studio's instrument.
- A note that is held while BandLab's sound takes over from OpenLabanda.Studio's instrument no longer sounds twice. After one note was deleted from a melody over a long pad note, the quarter second where they met was 3.8 dB too loud, and is now at most 2.0.
- Splitting a tuned, sped up, reversed or looped clip, or changing one note, on an imported track that has no sound of its own from BandLab no longer changes the rest of that clip. A split differed by up to -23 dB from before, and now by -105.
- After a changed clip, BandLab's sound comes back sooner on tracks with chorus, drive, EQ and other effects that don't ring on: after a tenth of a second instead of three seconds, so the clips after it are often left alone.
- Songs sound the same each time you play them, and like their export. Chorus, vibrato, phaser, doubler and tape began anywhere in their swing at each play, synth notes had other phases depending on where you started, and exports began with the compressor still ducked. In 60 made-up songs with random edits, 31 differed from their export by more than -60 dB somewhere, at worst by more than the song itself is loud there. Now none does.
- Every effect and instrument sounds the same wherever in the song you start playing, and the same in the player as in an export. The harmonizer, vocoder, pitch shifter, octaver and vocal tuning differed by more than the sound itself is loud, lo-fi by -1 dB, compressors by up to -13, and the swing of chorus, vibrato and tape took a moment to get in place. Synths went up to -31 dB off once the player had been open for six minutes. Now all are within -98 dB, apart from what still rings on, or was learned, from before the place where you start. Sound without any pause gets there within two seconds when it is pitch-shifted.
- The end of an imported song no longer gets louder after a change. Echoes and reverb that ring on after the last clip played twice, 6 dB too loud.
- Imported clips with a changed speed sit closer to where BandLab plays them once their track is set to Editable. Measured on 14 such clips in four real songs: 5.7 ms off on average before, 2.4 now.
- Unusual BandLab projects come over whole. Checked with more than 20,000 made-up ones: every clip, note, effect and automation point is in the song or named in the import report.
- One damaged sound no longer keeps an imported song from being lined up with BandLab's mix. The song plays BandLab's recording of that track if there is one, and the report names what is missing.
- Imported tracks of which BandLab only saved the name of an effect preset, or something we don't know, play BandLab's recording instead of the bare clips.
- Sampler sounds from BandLab play on all of their keys and cut each other off where they do in BandLab. A sampler without its sounds gets a drum kit instead of a piano.
- Older and newer versions of BandLab's effects get the version we have, instead of none.
- Clips that begin before the song keep their place, minor keys in more spellings are read as minor, and a song whose tracks share an id no longer plays one recording twice or stops on its way from BandLab's tab.
- After a change to an imported song, playing no longer begins too quietly. Wherever playback began in the middle of sound, the first half second was turned down by up to 6 dB. Measured with a made-up song of 24 tracks that is at full volume from its first sample: the first second now differs from BandLab's mix by -51 dB, before by -23.
- Exports of a changed import and the numbers in its report could lack a part of BandLab's sound in the first second, depending on how busy the computer was. Measured there in two real songs: -25.9 and -31.4 dB, now -61 dB or less.
- An imported track that is soloed and muted at once is silent, and no longer costs the whole song a part of BandLab's sound after a change.
- A Ping-Pong Delay with an offset between left and right answers on the right as loudly as on the left, like in BandLab. Imported songs learn BandLab's sound again when you open them.
- A clip nudged by a few milliseconds on a track with BandLab's own sound no longer begins twice, and a note cut short there is let go instead of fading away.
- A song sent from BandLab's tab is always brought over by the newest version. A browser that had kept an older studio used that one's importer, and offered the update only afterwards.
- Newly added De-Essers start at a gentler threshold (-14 dB), and Clean Limiter threshold automation carries over from BandLab imports.
- Imported clips with changed speed or pitch start where BandLab puts them. They were up to 29 ms off when their track played as Editable.
- Auto Wah and Auto Filter follow how loud you play correctly in the browser, and no longer drift at extreme settings.
- OpenLabanda.Studio also learns BandLab's sound for your changes when you bring in a second song with another one open, or change something while the import report is open. It could wait forever.
- Volume that moves from one point to the next follows the fader evenly, like in BandLab. Halfway through a fade to silence, imported songs were 6 dB too loud after an edit.
- Songs imported earlier keep BandLab's sound when a new version of OpenLabanda.Studio sounds different: they learn it again when you open them.
- An imported song no longer gets our shared reverb after an edit. BandLab's own mix has none of it, so it starts turned down.
- A track that is turned down takes its echo on a shared effect along.
- The import report no longer shows the numbers of an earlier version of the song.
- After a microphone was unplugged while recording, its silence no longer gets into the next recording. Disarming one track no longer interrupts hearing yourself on another device.
- Studio Reverb, Hybrid Reverb and Vocal Reverb sound the same every time. In Chrome each playback and export came out a little different, and an imported song with a shared reverb lost some of BandLab's sound after an edit.
- Imported volume changes sit at the right moment. They were read as beats and ended up too early or too late at any tempo but 60, so an edit could change the song's sound.
- Short drum hits, keys like G sharp and spaces in names survive the import, and an untouched song keeps the very start and end of BandLab's mix.
- A song whose drums sound different in BandLab's mix than in BandLab's own file of them keeps its sound after an edit as well.
- After an edit, an imported song no longer stops at its last clip while the original mix still rings on, and a song you shortened ends with its clips.
- What rings on in the original mix goes along with a clip you mute or cut.
- "Reload to update" brings the newest version with one click, and the message stays until you use it.
- Lyrics from BandLab were left behind by the import.
- Clips that play backwards in BandLab played forwards at normal speed once their track was set to Editable.
- The import report names anything in a BandLab song that OpenLabanda.Studio doesn't know, instead of passing over it.
- A song edited and closed right after the import lost BandLab's sound for the parts nobody touched.
- Recordings keep their last moment, and takes join without clicks.
- A wrong clock or a second tab can no longer remove deleted songs early or lose edits.
- Ctrl+S saves while you are typing in a field.
- Moving the song to another key says which clips can't move along.
- The first step of a drum pattern is clickable again.
- Missing audio no longer blocks saving a song. The affected clips keep their positions.
- A drag on the timeline keeps edits that arrived while the pointer was down.
