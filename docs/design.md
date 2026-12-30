# Design

## Feel

A small studio at night: warm dark surfaces, cream lettering, and lavender light where something is live. Lavender means **now**: the playhead, a lit button, the meter, the focused field. It is never decoration; only the logo wears it all the time. Track colours carry everything else.

People arrive here from BandLab, many of them on a cheap laptop, with a song they care about. They should find every control where they expect it, and never wonder whether their song is safe.

## Tokens

| Token | Value | Use |
|---|---|---|
| `--bg` | `#171412` | Timeline ground |
| `--panel` | `#211d1a` | Track heads, dock, bars |
| `--raised` | `#2c2723` | Controls, menus |
| `--line` | `#3a342f` | Dividers, grid |
| `--text` | `#f3eadb` | Text |
| `--dim` | `#b0a493` | Secondary text (4.5:1 on `--panel`) |
| `--lamp` | `#b9a5f0` | Live, selected, focused |
| `--rec` | `#ff5a45` | Recording and clipping, nothing else |
| `--ok` | `#9db55c` | Finished well |

Type: **Barlow Semi Condensed** (400, 500, 600) for the interface, 13px base, tabular figures for time and values. **Jost** (300, 500) for the wordmark, dialog titles and the Library. Both are bundled, not fetched.

Corners 4px on clips and controls, 8px on dialogs. No shadows except under menus and dialogs. No gradients except the fade shapes on clips. Motion is only for things that move for a reason: playhead, meters, panel height, and the logo while a song loads. Respect `prefers-reduced-motion`.

## Logo

A flower of five guitar picks, one of them cream: the one in your hand. The gaps between the petals widen outward, so the middle never reads as a star. The name is set in Jost, "OpenLa" in 300 and "banda" in 500. App icons put the flower on lavender. The drawing is `Mark` in `src/ui/icons.tsx`; the files are in `docs/brand`.

## Layout

```
┌──────────────────────────────────────────────────────────────────────────┐
│ ☰ ◐ BandLab's mix ▾            Song name            Last saved  ☺  Export │
│ ↶ ↷ ⌨ ♩ 120 4/4 Am   ⏮ ▶ ● ⟳  1.1.00  0:00.0   Mastering  ▮▮▮  Tuner     │
├───────────────┬──────────────────────────────────────────────────────────┤
│ + Add track   │ ruler, markers, loop range              snap follow zoom  │
│ AutoMix       ├──────────────────────────────────────────────────────────┤
│ track head    │ clips                                                     │
│ track head    │ clips                                                     │
├───────────────┴──────────────────────────────────────────────────────────┤
│ Dock, one panel at a time                                  (resizable)    │
├──────────────────────────────────────────────────────────────────────────┤
│ Tuning · Effects · Editor · Mixer       Lyrics and notes · Sounds · Keys  │
└──────────────────────────────────────────────────────────────────────────┘
```

Arranged like BandLab's studio, so that nobody has to look for anything.

- **Two rows at the top**, 44px each. Above, the song: its menu, the logo (which leads to the Library), its name (edited where it stands), when it was last saved, the people and Export. Below, what plays it: undo, notes with the letter keys, metronome and tempo, key, transport and position, mastering, master volume and tuner. Position reads as bars.beats first, minutes second; click to swap.
- **Track heads**, 280px, 248 in small windows: icon in the track's colour, number, name, mute, solo, effects, arm, volume, pan, meter, and for imported tracks the Exact/Editable switch. The arrow folds a track to a line of 32px. Folding belongs to this browser, not to the song.
- **Rows** are told apart by a dark gap of 5px after each one and a hint of the track's colour over the whole row, head and lane alike, a little stronger on the chosen track. The grid ends at the last track. On phones a row begins at the track's name.
- **AutoMix** is the first row above the tracks.
- **The bar at the bottom**, 44px, is always there and opens the panels: what a track is made of at the left (Tuning, Instrument or Drum kit), then Effects, Editor and Mixer, and at the right what belongs to the whole song. Every panel of a track has its volume, meter and pan at the right.
- **Sounds** opens at the right (L, or Sounds at the bottom): packs, loops, single sounds, favourites, collections, recently used and your own files. The first loop sets a song's tempo. The first loop with a key sets the key, as long as only drums are in the song. New tracks for loops start at about -9 dB, so that all parts of a pack fit together. Splice is only there for people who use it: a plain button under Your sounds, a tab after the first use, no logo, no offers, and a line saying that we are no partners. Nothing that can cost somebody a credit happens without their press or drop.
- **New track** is one dialog, which also comes up with a new song. Below the last track a dashed field says what can be dropped. While a file or a sound is dragged over the studio, a shadow shows the track and the bar it will land on, and only a song file still gets the whole window as its target.
- **Timeline** is drawn on canvas and stays smooth with 32 tracks and 1,000 clips.
- **Dock** follows the selection. *Editor*: piano roll for notes, step grid for drum patterns, waveform with pitch, speed, gain, fades and reverse for audio, and Turn into notes with Melody, Chords and Drums. *Instrument*, *Drum kit* or *Tuning*: instrument browser (by family, search, favourites, recent and arrow-key previews) and its controls, sampler pads, or vocal tuning with its characters at the left, one large knob for the strength in the middle, key, scale and notes at the right, and the harmonies after that. Added knobs leave a preset's sound untouched until they are turned; after a deliberate change of sound, renew the table with `npx vitest run test/instruments-sound.test.ts --mode renew`. *Effects*: the chain, left to right, in signal order. *Mixer*: every track as a strip, plus buses and master.
- From 700 to 1100 px with a mouse the arrangement stays. What doesn't fit is under More controls.
- Below 700 px, and up to 1100 px on a touch screen or when the window is under 500 px high, track names sit in the lanes. Tap a name to open its controls. Tap a clip to select it and place the playhead, then drag to move it. One finger scrolls and two zoom.
- On a phone, a panel has three stops: closed, half and full. Track rows are 88 px. The tools of the editor and the places of the Library take one row each, and the rest is under More. A tap beside an open sheet only closes it.
- On a phone, playback and recording stay at the bottom. One panel opens above the tabs. In landscape below 500 px high and at least 640 px wide, the controls move to the top and the panel opens beside the timeline. In a song, messages stand at the bottom, over the tabs or the open panel, so they don't cover the clip they are about.
- In the drum machine a finger draws along a row and scrolls up and down. Two fingers, or one on the drums' names, scroll sideways too. A phone shows one bar at a time, with arrows to the others.

## Recording

- **Arm** records on that track alone. Ctrl/Cmd+click, or holding a finger on it, adds a track; "Record several tracks at once" makes every click add. Each audio track remembers its own input and channels on this computer: right-click the arm button. However many tracks were recorded, one Undo takes them all back.
- **Takes** unfold under the track from the count on the clip, the newest at the bottom. Swipe over a take to use that part, click it to use all of it. The part that is heard is lit in the track's colour, the rest is dim. Drag a join to move it, with Shift to make the crossfade longer; the clip's menu does both for the join next to the playhead. Recording over a recording adds a take to it.
- **Hear yourself**: Off, Direct, or With effects, for each armed track by itself or for all of them at once, with the real delay in milliseconds beside it. It is off again when the track is disarmed and after a reload, because it can howl. The recording itself never has the effects in it.
- **Timing correction** has a test beside it: eight clicks through the speakers, heard by the microphone. It says in milliseconds how much earlier recordings will be moved, offers the old value back, and changes nothing when it can't tell.
- **Metronome**: right-click it, hold a finger on it or use its arrow for volume, sound, count-in and accent. It is remembered on this computer and never exported.

## Imported tracks

An imported track shows a switch: **Exact** and **Editable**. In Exact its clips have a solid top edge and a small lock; in Editable they look like any other clip.

Nothing is blocked. Clips of an Exact track can be edited, and BandLab's sound goes on wherever they are as they were. It also moves along with a clip that is moved or copied, and changed notes are found elsewhere in BandLab's recording of the track. A clip that has to play with our effects or instrument loses the lock and the solid edge, and the first time a message says so: "What you changed on Vocals plays with OpenLabanda.Studio's effects. The rest keeps BandLab's sound.", or for notes "BandLab's recording of Bass doesn't have all of these notes, so OpenLabanda.Studio's instrument plays them. The rest keeps BandLab's sound.", with **Undo** and **Use them on the whole track**.

New effects play on top of BandLab's sound. Those that are already in it have a small lock on their card. They can be changed, moved, turned off and removed like any other: BandLab's sound stays, and only takes on the change. No message comes up, because nothing is lost. The lock's tooltip says it. With all of them off, a track of recordings plays its own clips; a message and the tooltip of Exact say so.

A change to the tuning, to the instrument or to an effect that changes the pitch switches all of an Exact track: "Vocals now plays your clips with OpenLabanda.Studio's effects." with **Undo** and **Keep the original sound**, which turns BandLab's render into ordinary clips instead and reapplies only the effects that were added on top. At another tempo, clips and notes take their part of BandLab's sound along. Only a track with an effect in time with the song, or an automated one, becomes Editable then, and is Exact again when the old tempo is back.

After an import, the report opens once: how close the song is to BandLab's mixdown, in words first ("Matches BandLab's mix") with the numbers under it, then notes grouped by track. It stays available from the song menu, with a Copy button. It also lists the tracks by how far our own sound is from BandLab's, the worst first, while close ones share one line.

## Practice

A dialog, from the song menu and the bar at the bottom. It only reads the song, so closing it leaves nothing to put back. What is chosen while it plays takes over where the music is.

## Looper

It takes the dock's place on a computer and fills the screen on a phone. Each pad shows its state with a word, an icon and its border; a bar shows how far into its round it is. While the song says another tempo than the one that plays, a line above the pads says so.

Above the pads are the effects for playing live: two fields to touch, Filter and Gate, and two buttons to hold, Stutter and Tape stop. They work on all loops together and only while they are held; Hold keeps a field on. Lavender shows what is held, and the value stands above the field in one line, shorter where the panel is narrow; there the buttons go under the fields. The Effects button in the top row folds them away, which also lets go of what is held. They begin folded on a phone, and the choice is remembered. What is recorded gets the filter, the gate and the stutter as effects with automation. The tape stop is only heard live, and says "Not recorded" meanwhile; so does a stutter that was held already when the recording began, until it is pressed again. Escape, Stop all and closing the Looper let go of everything, Hold included.

## Voice training

One dialog, from the Library and from the song menu, with three tabs: Your range, Warm-ups and Breathing. The microphone is on only between Start and Stop, and goes off when a tab is left. The range is named by the voices it is "closest to", never judged. In Warm-ups the bars are the notes to sing and the lavender line is the voice. With reduced motion, Breathing counts instead of moving a circle.

## Library

The home page, and where the logo leads from everywhere. At the left All songs, From BandLab, your bands (once working together is switched on) and Deleted songs; on phones these are one row above the list, without icons, and what doesn't fit is under the three dots. Bring my BandLab songs is below them, and on phones at the top of From BandLab. Voice training comes last. Each song is one row: its picture, or its tracks drawn small when it has none, the name, and below it where it comes from, the people, the last change, length, tempo and key. A click opens it, the button on the picture plays it, and the three dots hold everything else. The song changed last comes first; one that came from BandLab keeps BandLab's date until you change it. No feed, no trends, nobody else's songs.

Songs that come over from BandLab show in one strip at the top of the list: how many are here, Stop, and what failed and why. Everything else stays in use, and the strip can be closed at the end.

With no songs yet the page shows how to bring them over, in three steps, and says plainly that BandLab's free accounts lose Studio on January 22, 2027.

Every song has an address of its own (`#song/…`), and so has each part of the Library. A band's page sits between the Library and a song in the browser's history.

## Words

- Say what happens: "Export WAV", then "Exported". Buttons use the same word all the way through.
- Musicians' words: song, track, clip, notes, beat, effects. Not project entity, region, asset or buffer.
- Errors say what went wrong and what to do. No apologies, no blame.
- Every destructive action can be undone, so there are few "Are you sure?" dialogs. A deleted song goes to Deleted songs in the Library for 30 days. Only deleting it for good asks.

## Keyboard

Same as BandLab, so habits carry over: Space play/stop · Shift+Space play from loop or start · R record · Enter to start · S slice · Q quantize · Delete · Ctrl/Cmd C X V A Z Shift+Z S · Alt+drag duplicate · A automation · Shift+A arm automation · C loop · V velocity · Shift+M mute · Shift+S solo · Shift+T add track · Shift+D duplicate track · Shift+Delete delete track · L sounds · Shift+L drum machine live mode · M metronome · Ctrl/Cmd+click on arm to record on one more track · G snap (hold Ctrl/Cmd to disable) · Ctrl/Cmd − + zoom · Alt − + vertical zoom · Left/Right move the playhead a grid step, with Shift a bar · Up/Down transpose, with Shift an octave · Ctrl/Cmd+S saves and keeps a version, also while typing · Ctrl/Cmd+Shift+S keeps one with a name · Ctrl/Cmd+/ shows this list.

In the drum machine Space plays the pattern alone, round and round, and Shift+Space plays the song. "In the drum machine" means the last click was there. In live mode (Shift+L) the pattern buttons A to H switch at the next bar and the steps make room for pads; the song's own loop is off for as long as it lasts.

What differs, and why:

- **Alt+Left/Right chooses the next or previous clip, with Shift it moves the clip.** Not Tab: in a browser Tab is how people without a mouse get from control to control, and taking it away would lock them out.
- **Space on a step that was reached with the keyboard sets the step.** It is a button there, and Space presses buttons everywhere. The pattern can still be heard with its Play button.
- **Ctrl/Cmd+S makes no second version while nothing has changed**, so pressing it out of habit doesn't fill the version history. It doesn't ask for a name either.
- **K plays notes with the letter keys and Shift+N opens Lyrics and notes.** They are ours. While letters play notes, their shortcuts rest.
- **Ctrl/Cmd+Up/Down chooses the track, with Shift it moves the clip a track.** Up and Down alone already transpose, as in BandLab.

## Accessibility

Every control is a real button, input or `role="slider"` with a name, value text and arrow keys (Shift for fine steps, double-click or Backspace to reset, type to enter a value). Focus is a 2px lavender ring. Colour is never the only signal. Clips can be reached and moved from the keyboard, and the selected clip is announced.
