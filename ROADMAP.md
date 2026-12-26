# Roadmap

This list has every feature of BandLab Studio that we know of, free and paid, and says honestly where OpenLabanda.Studio stands.

- ✅ works: the whole feature is in the studio, on a computer and on a phone unless the last column says otherwise.
- 🟡 partly: some of it is there. The last column says what is missing.
- ⬜ missing: not there yet.
- ➖ not planned: we decided against it.
- ◆ paid on BandLab, free here.

**"Tests"** alone in the last column means that automatic tests check the feature, but nobody has confirmed it by hand in the studio yet.

What we want to build, and what we don't, is in [docs/scope.md](docs/scope.md). BandLab's features come from its [public help pages](https://help.bandlab.com/hc/en-us). BandLab doesn't publish full lists of its effects and instruments, so a few may be missing here. From January 22, 2027, BandLab Studio needs a [paid plan](https://help.bandlab.com/hc/en-us/articles/63415042774553).

| Section | ✅ | 🟡 | ⬜ | ➖ | Total |
|---|--:|--:|--:|--:|--:|
| [Bringing your songs over](#bringing-your-songs-over) | 9 | 2 | 0 | 0 | 11 |
| [Recording](#recording) | 12 | 0 | 0 | 0 | 12 |
| [Arranging](#arranging) | 29 | 0 | 0 | 0 | 29 |
| [Notes and drums](#notes-and-drums) | 24 | 0 | 0 | 3 | 27 |
| [Instruments and sounds](#instruments-and-sounds) | 17 | 2 | 0 | 4 | 23 |
| [Effects](#effects) | 37 | 2 | 0 | 3 | 42 |
| [Mixing and mastering](#mixing-and-mastering) | 10 | 1 | 3 | 0 | 14 |
| [Exporting](#exporting) | 5 | 2 | 0 | 0 | 7 |
| [Sharing and working together](#sharing-and-working-together) | 6 | 7 | 0 | 0 | 13 |
| [Phones](#phones) | 3 | 3 | 0 | 0 | 6 |
| [Later](#later) | 1 | 1 | 2 | 2 | 6 |
| **All** | 153 | 20 | 5 | 12 | 190 |

## Milestones

What we aim for comes from [docs/scope.md](docs/scope.md). This table and the ones below also make the [progress wiki](https://openlabanda.studio/progress-wiki/). It counts the features of every section that a milestone links to.

| Milestone | When | What it covers |
|---|---|---|
| The project starts | December 23, 2026 | The first commit, after BandLab said that its studio will need a paid plan. |
| The first working studio | December 24, 2026 | Record, arrange, mix and export in the browser, with 70 instruments and 64 effects. |
| BandLab songs come over exactly | December 24, 2026 | Until you change something, an imported song plays BandLab's own finished mix, sample for sample. |
| Exports in seconds | December 24, 2026 | A song of 4:18 with effects on many tracks takes 5 to 6 seconds. It took 82. |
| Edits keep BandLab's sound | December 24, 2026 | Move a clip or change a beat, and everything you didn't touch still sounds like BandLab's mix. |
| New effects and a new tempo keep it too | December 25, 2026 | An effect you add plays on top of BandLab's sound, and a faster or slower song still takes its hits and notes from BandLab's recording. |
| The Library is the home page | December 25, 2026 | Opening the studio shows your own songs. |
| Bringing BandLab songs over | By January 22, 2027 | The whole project with its tracks, notes, effects and mix. [What comes along](#bringing-your-songs-over) |
| Making a full song | By January 22, 2027 | [Recording](#recording), [arranging](#arranging), [notes and drums](#notes-and-drums), [instruments](#instruments-and-sounds), [effects](#effects), [mixing](#mixing-and-mastering) and [exporting](#exporting) |
| Working on songs together | By January 22, 2027 | [Sharing and working together](#sharing-and-working-together). Switched on December 25, 2026, for people who were invited. Two real people still have to try it. |
| On phones | By January 22, 2027 | Listening, recording and small edits. [What only phones need](#phones) |
| Community presets and plugins | After that | Share your presets, and combine our effects into new ones. |
| Everything else | After that | What is still open above, and the list for [later](#later). |

## Bringing your songs over

| Feature | State | What is missing or good to know |
|---|:-:|---|
| Bring a whole BandLab project over with one press | 🟡 | Works on a computer with the bookmark or the extension. A phone can't run them, but it can open the finished file. Sign in to BandLab first. Tests; three songs of up to 19 tracks and 409 MB brought over by hand. |
| Bring your whole BandLab library over in one go | ✅ | On a computer. Choose Bring my BandLab songs and press the bookmark in BandLab's tab; all songs come while you go on working, or only those you choose. Songs of other people that you work on come too. They keep their picture, date and people, and it goes on after a stop. Tests; three songs of up to 19 tracks brought over by hand, stopped twice on the way, each as close to BandLab's mix as when it came alone; a list of 121 songs read to its end. A whole large library hasn't been tried yet, nor the way with one press on BandLab itself. |
| Tempo, time signature, key, tracks, clips, fades and mixer settings come along | ✅ | Tests; checked by hand. |
| Notes and drum patterns come along | ✅ | Tests; checked by hand. |
| Effects, sends, automation and instruments come along | 🟡 | Every BandLab effect we know of has a counterpart, but most sound similar, not the same. Instruments we don't have get the closest match. The import report names them. |
| Sounds exactly as on BandLab until you change it | ✅ | Plays BandLab's finished mix, and BandLab's version of each track you leave alone. Tests; checked by hand, by recording what the studio plays. |
| A report that compares the song with BandLab's mix | ✅ | It also lists how close our own instruments and effects come to BandLab's, track by track. Tests; the report itself checked by hand. |
| Start from BandLab's own downloads: separate tracks, MIDI and the mix | ✅ | You type in the tempo. Clips, effects and mixer settings aren't in those files. Tests. |
| Import MP3, WAV, M4A, AAC and OGG | ✅ | Your browser has to know the format. Tests; WAV and M4A checked by hand. |
| Import a video and use its sound | ✅ | The pictures are left out. Tests; checked by hand. |
| Import MIDI files | ✅ | One track for each part. Tests; checked by hand. |

## Recording

| Feature | State | What is missing or good to know |
|---|:-:|---|
| Tracks for voice and other sound | ✅ | Tests; checked by hand. |
| Tracks for guitar and bass | ✅ | They start with an amp and a cabinet. Tests; checked by hand. |
| Choose the input and channel for each track | ✅ | You can also give each track its own device, or a stereo pair. Tests; checked by hand with synthetic inputs. |
| Record several tracks at once | ✅ | As many as your sound card has inputs. BandLab in the browser stops at two. Tests; checked by hand with synthetic inputs. |
| Hear yourself while you record | ✅ | Off, direct or through the effects, for each track by itself. Tests; controls checked by hand. |
| Latency test, and a correction by hand | ✅ | Eight clicks measure the delay and set the correction. Tests; checked by hand with made-up sound instead of a real microphone. |
| Record take after take over the same place ◆ | ✅ | Takes are saved with the song. Tests; checked by hand. |
| Put the best parts of several takes together ◆ | ✅ | Tests; checked by hand with made-up sound instead of a real microphone. |
| Metronome with a choice of sound, volume and count-in | ✅ | Four sounds of our own, and up to two bars of count-in. Tests; checked by hand. |
| A metronome tool with tap tempo, subdivisions and accents you choose | ✅ | Tap tempo, 1 to 4 clicks per beat, and accent, normal or silent per beat. Tests; checked by hand. |
| Tuner | ✅ | Any note or string modes for guitar, drop D, bass, ukulele and violin, with a tone when in tune. Tests; checked by hand with made-up sound instead of a real microphone. |
| Input level meter | ✅ | Tests. |

## Arranging

| Feature | State | What is missing or good to know |
|---|:-:|---|
| Up to 32 tracks ◆ | ✅ | We set no limit. How many run smoothly depends on your computer or phone. Tests; 19 tracks checked by hand. |
| Songs up to 15 minutes long | ✅ | We set no limit. Tests; a made-up song of 15 minutes with 40 tracks was opened, played and exported in Chromium: 33 to 39 seconds for a WAV or MP3, with 2.5 GB of memory at most. |
| Slice a clip | ✅ | Tests; checked by hand. |
| Merge clips | ✅ | Works on a computer, and on a phone via Choose several. Tests. |
| Copy, cut and paste clips | ✅ | Tests; checked by hand. |
| Shorten or lengthen clips by their edges | ✅ | Several together on a computer; one at a time on a phone. Tests. |
| Delete clips | ✅ | Tests. |
| Rename clips | ✅ | Tests. |
| Choose several clips at once | ✅ | Move, trim, merge and export them together, on a computer or with Choose several on a phone. Tests. |
| Loop a clip | ✅ | Drag its corner on a computer, or use Loop in the Clip tab for sound, instrument and drum clips. Tests. |
| Fade in and fade out | ✅ | Tests. |
| Fade out the whole song | ✅ | Up to 20 seconds, set beside the mastering. Playback and exports of the song have it; tracks exported by themselves don't. Tests. |
| Normalise a clip | ✅ | Tests; checked by hand. |
| Reverse a clip | ✅ | Tests; checked by hand. |
| Remove noise from one clip | ✅ | In three strengths, and back to the original. Tests; checked by hand. |
| Change the pitch, speed and level of a clip, and go back | ✅ | Tests; checked by hand. |
| Stretch a clip without changing its pitch | ✅ | Stretch tool on computers and phones, or Speed in the Clip tab. Tests. |
| Nudge a clip by a few milliseconds | ✅ | With the keyboard, in steps from 1 to 500 ms. Tests; checked by hand. |
| Loop part of the song | ✅ | Drag on the ruler, or fit it to the chosen clips. Tests. |
| Snap to the grid | ✅ | Tests. |
| Set the tempo and time signature | ✅ | Tests; checked by hand. |
| Change the key, and move the whole song with it if you like | ✅ | Drums stay as they are. Tests; checked by hand. |
| Automate volume, pan and every number in an effect | ✅ | On a phone, arm the track and move the control while the song plays. Tests; lanes checked by hand. |
| Draw and edit automation points | ✅ | Copy, cut and paste points on computers; tap, drag and delete points on phones. Tests; checked by hand. |
| Record automation with a MIDI knob | ✅ | Also with the mouse or a finger. Tests. |
| Shortcuts for playing and recording | ✅ | Shift+Space plays from the start or the loop, but doesn't pause. For computers. Tests. |
| Shortcuts for clips, notes and automation points | ✅ | For computers. Tests; checked by hand. |
| Shortcuts for tracks, the view and saving | ✅ | For computers. The full list is behind Ctrl+/. Tests. |
| Undo and redo | ✅ | Everything, step by step. Tests; checked by hand. |

## Notes and drums

| Feature | State | What is missing or good to know |
|---|:-:|---|
| Draw and delete notes in a piano roll | ✅ | Tests; checked by hand. |
| Move notes and change their length | ✅ | A new note is as long as the last one. Tests; checked by hand. |
| Zoom, with a grid that follows the time signature | ✅ | Tests. |
| Hear notes as you draw, and hide the empty rows | ✅ | Tests; hiding empty rows checked by hand. |
| Move notes by a semitone or an octave | ✅ | Tests; checked by hand. |
| Show only the rows of a scale | ✅ | A note outside the scale keeps its row. You can also lock notes to the scale. Tests; checked by hand. |
| How hard each note is played, with a random touch | ✅ | Shown in percent, not up to 127. Tests; checked by hand. |
| Quantize | ✅ | With strength and swing. Tests; checked by hand. |
| Humanize and legato | ✅ | Tests; checked by hand. |
| Smart Tools: Generate parts ◆ | ➖ | We build tools for the music you make, not tools that make the music for you. |
| Smart Tools: Extend a part ◆ | ➖ | It writes music for you, so the same reason. |
| Smart Tools: Recompose a part ◆ | ➖ | It writes music for you, so the same reason. |
| Play chords with one key | ✅ | In the key of the song or one kind everywhere, as triads, 7th or 9th chords. A menu instead of BandLab's pad. Tests; checked by hand. |
| Arpeggiator | ✅ | All five orders, rate, length and swing, live while you hold keys or for notes that are written. Tests; checked by hand. |
| Drum machine with patterns A to H, one to four bars long | ✅ | In any time signature. BandLab only has 4/4. Tests; checked by hand. |
| Swing in the drum machine | ✅ | Set for each pattern, not for all at once. Tests; checked by hand. |
| Three levels for each drum hit | ✅ | You can set exact values as well. Tests; checked by hand. |
| Copy, paste and clear a drum pattern | ✅ | One row or the whole pattern. Tests; clearing checked by hand. |
| Ready-made drum patterns | ✅ | 27 of our own, from rock to trap. Tests; checked by hand. |
| Swap the sound of one drum in a kit | ✅ | For a sound of another kit or a file of yours. Tests; checked by hand. |
| Play patterns live | ✅ | The next pattern starts at the next bar. Tests; checked by hand. |
| Play with a MIDI keyboard | ✅ | Every keyboard plays the track you have chosen, or a track of its own. Not on iPhone or iPad, whose browsers don't offer MIDI. Tests. |
| Fixed velocity, and a display of the note you play | ✅ | Tests; checked by hand. |
| Control the studio with MIDI knobs and faders | ✅ | Remembered in this browser. Not on iPhone or iPad. Tests. |
| Play with the letter keys | ✅ | As a piano, or with every letter a step of the song's key. Hold Tab for sustain. For computers. Tests; checked by hand. |
| Turn a voice, an instrument or drums into notes ◆ | ✅ | Melodies, chords and drums. Organs and some pads come out badly. Tests; checked by hand. |
| Export the notes of one track as MIDI | ✅ | One track, or the whole song. Tests; checked by hand. |

## Instruments and sounds

| Feature | State | What is missing or good to know |
|---|:-:|---|
| Virtual instruments: keys, synths, bass, guitars, strings, brass | 🟡 | 284 instruments and 19 drum kits, all our own, with family browsing, search, favourites and arrow-key previews. BandLab has more than 400. Tests. Nobody has listened to all the new ones yet, and some may sound much alike. |
| Drum kits | ✅ | 19 kits of 16 sounds. Tests; nine checked by hand. |
| Shape the sound of an instrument ◆ | ✅ | Attack, release, tone, vibrato, width and octave on every instrument, plus glide and one-voice mode on basses, leads, brass, woodwinds and retro game sounds, alongside each instrument's own knobs. Tests. |
| Sampler with 16 pads | ✅ | Sounds can be longer than a minute. Tests; checked by hand. |
| Save your own kits | ✅ | Kept in this browser with their sounds, for all your songs. Tests; checked by hand. |
| Fill a pad from a recording, a file or a clip | ✅ | Drag an audio clip onto a pad, or use its menu. On a phone, use the menu. Tests; recordings and files checked by hand. |
| Settings for each pad | ✅ | Volume, pan, tuning, start, end, reverse, normalise, copy and paste. Attack, release and tone are shared by all pads until you give a pad its own. Tests; checked by hand. |
| Play a pad to the end, while held, or in a loop | ✅ | A loop crossfades for 5 ms where it starts over. Tests; checked by hand. |
| Let one pad cut off another | ✅ | Tests; checked by hand. |
| Colours for pads | ✅ | The colours that tracks have. Tests; checked by hand. |
| Slice a sound across the pads ◆ | ✅ | At each hit, or in equal parts. Tests; checked by hand. |
| Starter kits for the sampler | ✅ | Six kits of 16 pads in different styles, made from our own drums and instruments when you choose one. Tests; checked by hand. |
| Make a drum kit with AI | ➖ | We don't make music or sounds with AI. |
| Play one sound across the keyboard | ✅ | With loop, normalise and reverse. It takes your own files, which BandLab's doesn't. Tests; checked by hand. |
| Library of free loops and single sounds | ✅ | 16 packs of 128 loops and 489 single sounds made from our own instruments and kits, plus your own files. BandLab's own library stays with BandLab. Tests; checked by hand. |
| Packs, favourites and collections | ✅ | 16 packs, hearts for favourites, named collections and recently used sounds, kept in this browser. Tests; checked by hand. |
| Find sounds by genre, instrument, tempo and key | ✅ | Search by name, pack, genre, instrument or mood, and filter by kind, genre, instrument, major or minor, and tempo range. Tests; checked by hand. |
| Listen to sounds and drag them into the song | ✅ | Hear loops in the song's key and tempo, and drag or double-click them into the song or onto a sampler pad or drum row. Press L to open. Tests; adding loops checked by hand. |
| Your own sounds online, with tags ◆ | 🟡 | Add your own files with tempo, key, genre and mood, and have them follow the song's key and tempo. Kept in this browser, and online too if you turn that on, up to 500 MB. Tests, also on emulators; not tried yet with a real account. |
| Finished beats to sing or rap over | ✅ | Sixteen of our own, one for each genre, in the Sounds panel. Use one as a song with a track for your voice, or add it to yours in its tempo and key. Loudness and peaks are measured. Tests; looked at in a browser. Nobody has listened to all of them yet. |
| Weekly limits on sounds | ➖ | We have no paid plans, so there is nothing to limit. |
| SongStarter | ➖ | It makes song ideas for you. Our tools work on what you made. |
| Palette ◆ | ➖ | It makes loops for you, so the same reason. |

## Effects

Most of our effects do the same job as BandLab's and have the same main controls. They are our own, so they don't sound identical.

| Feature | State | What is missing or good to know |
|---|:-:|---|
| Up to 20 effects on a track ◆ | ✅ | We set no limit. Tests. |
| Visual EQ ◆ | ✅ | Eight points, each with every filter type and its own switch, plus a live frequency picture behind the curve while playing. Tests. |
| Eight effects with one knob ◆ | ✅ | Room, Warmth, Air, Punch, Echo, Width, Crush and Glue. Tests. |
| Vocal reverb that steps aside while you sing ◆ | ✅ | Tests. |
| Shimmer reverb ◆ | ✅ | Octave-up reverb tail. Tests. |
| Bit crusher with bit depth and sample rate | ✅ | Called Digital Wreck. Tests. |
| Clean limiter ◆ | ✅ | Tests. |
| Rhythmic gate ◆ | ✅ | Called Chopper. Tests. |
| Transient shaper ◆ | ✅ | Tests. |
| Multiband compressor ◆ | ✅ | Four bands you can hear alone. Tests. |
| Studio reverb | ✅ | Tests. |
| Reverb with a choice of spaces | ✅ | Called Hybrid Reverb and Places. Tests. |
| Spring reverb | ✅ | Tests. |
| Delays, also from side to side | ✅ | Four of them. Tests. |
| Graphic EQ | ✅ | Tests. |
| Filter | ✅ | Tests. |
| Pitch shifter | ✅ | Tests. |
| De-esser | ✅ | Tests. |
| Compressor | ✅ | Tests. |
| Soft, slow compressor in the old studio style | ✅ | Called Opto Leveler. Tests. |
| Drive | ✅ | Called Overdrive. Tests. |
| Tape sound | ✅ | Tests. |
| Stereo widener | ✅ | Tests. |
| Lo-fi bit crusher | ✅ | Tests. |
| Chorus | ✅ | Three kinds. Tests. |
| Noise gate | ✅ | Tests. |
| Warm overdrive and vibrato pedals | ✅ | Tests. |
| Wah, distortion, fuzz, phaser, flanger and tremolo | ✅ | Flanger, pedal mode on Auto Wah, plus distortion, fuzz, phaser and tremolo. Tests. |
| Guitar and bass amps with speaker cabinets | ✅ | Eight guitar and bass amp characters in one effect with matched or chosen cabinets, plus standalone amp heads and cabinets. Tests. |
| Presets for voice, guitar and bass | ✅ | 63 for voice, 25 for guitar and 15 for bass, in groups with a search. Tests. |
| Save your own presets and share them | ✅ | As a file or as a link. Whoever opens the link is asked whether to add the preset. Tests; checked by hand. |
| Describe a sound and get a preset ◆ | ➖ | Not planned. There are 140 presets with a search, and you can save and share your own. |
| Improve your effects with AI ◆ | ➖ | Not planned. AutoMix sets level, EQ and compression for you. |
| 24 named vocal tuning effects ◆ | ✅ | 24 characters of our own, in four groups, and three ways of tuning. Tests; checked by hand with made-up sound instead of a real microphone. |
| Tune a voice to a key and scale, also while you record | ✅ | The key can be found from a clip. Tests; controls checked by hand. |
| Choose the notes to tune to ◆ | ✅ | Tests; controls checked by hand. |
| Choose how the tuning works ◆ | ✅ | Natural, Tight and Gentle. Tests. |
| Harmonies mixed in with the tuned voice ◆ | ✅ | Up to two extra voices in the song's scale, with level and side. Tests; checked by hand. |
| Voice Cleaner: noise, room echo and tone ◆ | ✅ | Made for rooms. In a hall that rings for more than about a second it helps little. Tests; checked by hand. |
| Voice Changer ◆ | ➖ | Not now, and probably never: an AI voice in place of your own. |
| Harmonizer ◆ | 🟡 | Up to four voices with their own level, side and interval, made from your own voice. None of BandLab's eight AI singers. |
| Move single sung notes ◆ | 🟡 | Move, slice, join, steady and reset notes. The voice always keeps its colour: no mode that changes it, and no solo button in the editor. |

## Mixing and mastering

| Feature | State | What is missing or good to know |
|---|:-:|---|
| Volume, pan, mute and solo | ✅ | Tests; checked by hand. |
| Rename, duplicate and delete tracks | ✅ | Tests; checked by hand. |
| Master volume and meter | ✅ | Tests; checked by hand. |
| Freeze a track to save computing power | ✅ | Tests; checked by hand. |
| Master a song with a preset | ✅ | Seven presets of our own. Tests; checked by hand. |
| More mastering styles, and how strong they are ◆ | ✅ | Tests; checked by hand. |
| Low, mid and high in the mastering ◆ | ✅ | Tests; checked by hand. |
| Master a song to sound like another one ◆ | ✅ | Choose a reference audio file to measure a smoothed tone curve and loudness match (only the curve and name are kept), or keep BandLab's learned mastering. Tests; checked by hand. |
| Input level before mastering, set by hand or by itself | ✅ | Manual input knob plus Auto button calibrated to -18 LUFS. Tests; checked by hand. |
| Master finished files, several at once | ✅ | Master files dialog in the Library and song menu processes one file at a time into one file or one ZIP. Tests; checked by hand. |
| AutoMix ◆ | 🟡 | One press sets level, side, EQ, compression and a little room for every track, in four styles, with Before and After and a way back. It tells voices from drums by their sound: right for 138 of 138 real voices and 10 of 11 drum recordings. Tests; checked by hand. Nobody has judged it by ear on real songs yet. |
| Split a song into voice, drums, bass and the rest | ⬜ | Planned. |
| Split into seven parts, strings and backing vocals ◆ | ⬜ |  |
| 360 Reality Audio | ⬜ |  |

## Exporting

| Feature | State | What is missing or good to know |
|---|:-:|---|
| Mix as WAV | ✅ | 16, 24 or 32 bits, for the whole song or the loop. Tests; checked by hand. |
| Mix as MP3 | ✅ | 128 to 320 kbps. Tests; checked by hand. |
| Mix as M4A | 🟡 | Only in browsers that can make M4A. The others say that they can't. Checked by hand in Chromium. |
| Every track as its own file | ✅ | WAV, MP3 or M4A (when supported), all starting together at equal length, in a ZIP. Tests; checked by hand. |
| One track by itself | ✅ | Choose Export this track in the track menu or tick one track in Export to get the file directly. Tests; checked by hand. |
| One clip as sound or MIDI | ✅ | WAV or MIDI for one clip, ZIP for several. Tests; checked by hand. |
| Video or picture of the song | 🟡 | An MP4 with the song's picture, title and a moving waveform, square, tall or wide. Only in browsers that can make H.264 and AAC; the others say that they can't. Tests; checked by hand in Chromium. |

## Sharing and working together

Working on songs together is written on Firebase, Backblaze B2 and a small Vercel function, and tested against local emulators. It is switched on since December 25, 2026, for people who were invited.

| Feature | State | What is missing or good to know |
|---|:-:|---|
| The Library: all your projects on the home page | ✅ | With pictures, length, tempo, key and people, search, sorting, playing without opening, downloading the mix as WAV or MP3, versions, copies and deleted songs. Your songs only, no feed. Tests; tried by hand, also with 69 songs at phone size. |
| Keep versions of a song and go back to them | ✅ | Tests; checked by hand. |
| Saved by itself | ✅ | In your browser. Tests; checked by hand. |
| Get a deleted song back for 30 days | ✅ | Tests; checked by hand. |
| Lyrics and notes next to the song | ✅ | Others in the song see them too. Tests; checked by hand. |
| Work without internet | ✅ | After the first visit, with everything in the studio. Tests; checked by hand. |
| Invite people by name, email or link | 🟡 | All three are switched on. Tested on emulators, and on December 26, 2026, tried by hand by email and by link, with two made-up people in two tabs, against a copy of the service on one computer; not tried yet between two real people. The live service doesn't do this yet: its database still has older rules, found on the same day. |
| Work on a song at the same time | 🟡 | Switched on. Tested on emulators, and on December 26, 2026, tried by hand with two made-up people in two tabs, against a copy of the service on one computer; not tried yet between two real people. |
| Share songs with a band | 🟡 | Songs, a chat and roles for a group, with a page in the Library. Switched on. Tested on emulators, and on December 26, 2026, tried by hand with two made-up people in two tabs, against a copy of the service on one computer; not tried yet between two real people. The live service doesn't do this yet: its database still has older rules, found on the same day. |
| Publish a song | 🟡 | A finished mix with a page of its own, for people with an account. Switched on. Tested on emulators, and on December 26, 2026, tried by hand with two made-up people in two tabs, against a copy of the service on one computer; not tried yet between two real people. The live service doesn't do this yet: its database still has older rules, found on the same day. |
| Let others make their own copy of your song | 🟡 | You decide for each song you publish. Switched on. Tested on emulators, and on December 26, 2026, tried by hand with two made-up people in two tabs, against a copy of the service on one computer; not tried yet between two real people. |
| Chat inside a song | 🟡 | Switched on. Tested on emulators, and on December 26, 2026, tried by hand with two made-up people in two tabs, against a copy of the service on one computer; not tried yet between two real people. |
| Profiles | 🟡 | A name, a username, a picture, a text and your published songs. Switched on. Tested on emulators, and on December 26, 2026, tried by hand with two made-up people in two tabs, against a copy of the service on one computer; not tried yet between two real people. |

## Phones

| Feature | State | What is missing or good to know |
|---|:-:|---|
| Listen, record and make small edits on a phone | 🟡 | Built, and checked in a browser at phone size. Nobody has tried it on a real phone yet. Tests. |
| The full editor on a phone | 🟡 | Built, and checked in a browser at phone size. Nobody has tried it on a real phone yet. Tests. |
| Automation on a phone | ✅ | Arm a track while playing, or tap the line to add points, drag to move and tap a point to see its value or delete it. Tests. |
| Looper | ✅ | On computers and phones. 16 pads: the 8 loops of a pack and 8 of your own. They start and stop on the bar, and what you play goes into the song as clips. Tests; tried by hand in the browser, nobody has judged it by ear yet. |
| Performance effects for the looper: filter and gate pads, stutter, tape stop | ✅ | Two fields and three buttons over the pads, for mouse, finger and keyboard, with Hold. What you record gets them as effects with automation, except the tape stop. Tests; looked at in a browser. |
| A safe sound mode for Android phones with trouble | 🟡 | Safe sound in the song menu gives the device more time, on phones and computers. Nobody has tried it on a real phone yet. Tests. |

## Later

| Feature | State | What is missing or good to know |
|---|:-:|---|
| Community presets and plugins | ⬜ | Planned after January 22, 2027. |
| A practice tool that slows a song down to a standstill | 🟡 | Practice plays up to a minute of the song round and round at 25 to 100 % of its speed, a little faster each time if you like, and without the track you play yourself. No standstill, and at 25 % long notes flutter. Tests; tried by hand in the browser, nobody has judged it by ear yet. |
| Voice training: your range, warm-ups and breathing | ✅ | Finds your lowest and highest note, five warm-ups that stay inside them and show your voice beside the notes, and three breathing patterns. Tests; nobody has sung into it yet. |
| Film yourself with your song | ➖ | Not planned. Export makes a video with the song's picture instead. |
| Lyric videos | ⬜ |  |
| Videos made by AI | ➖ | We don't make music, sounds or pictures with AI. |

## What goes further than BandLab

These work today, and automatic tests check them:

- Everything marked ◆ and ✅ above is free for everyone.
- Record as many tracks at once as your sound card has inputs.
- Takes are saved with the song and stay there.
- Save the whole song with every sound in one file, and open it on any computer.
- Browse the sounds that Splice keeps on your computer, if you use it, beside your own. We aren't partners of Splice and earn nothing from it.
- Put tracks in a group with one fader, and markers in the song. BandLab's help pages mention neither.
- Drum patterns in any time signature, not only 4/4.
- Lock notes to a scale while you draw and move them.
- A sampler that plays your own files across the keyboard.
- Vocal tuning as an effect anywhere in the chain, and a vocoder.
- A song that crashed while recording offers you the recording when you come back.
