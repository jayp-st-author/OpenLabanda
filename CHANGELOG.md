# Changelog

Everything added, changed or fixed in OpenLabanda, newest first. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## Unreleased

### Added

- A new name, OpenLabanda, with a new logo and lavender in place of amber. It was called OpenLab Studio. Songs, `.olab` files and presets from before open as always.
- Project page, licence, roadmap and contribution guide.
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
- Import from BandLab: tracks, clips, notes, effects, sends, automation, groups, mixer and mastering. Until you change the sound, the song plays BandLab's own finished mix, sample for sample. A report compares it with OpenLabanda's live mix.
- Exporter for BandLab projects, as a browser extension or a bookmark. It sends the song straight to the studio's tab.
- Import of the stems, MIDI and mixdown you download from BandLab yourself.
- Tuner, key and tempo detection, and turning a recorded melody into notes from the Clip tab.
- Noise Removal, Vocal Tune, a four-voice Harmonizer and a Vocoder, plus 14 vocal presets.
- Phone controls for playback, recording and editing. The production build can open offline after it finishes caching.
- Interrupted microphone and pad recordings can be recovered when you reopen the song.
- Shared editing and an optional Supabase client and database for developers. Online controls are still in development.

### Fixed

- The first step of a drum pattern is clickable again.
- Missing audio no longer blocks saving a song. The affected clips keep their positions.
- A drag on the timeline keeps edits that arrived while the pointer was down.
