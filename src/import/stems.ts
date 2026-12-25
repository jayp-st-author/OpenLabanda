import { AudioStore } from '../engine/audio-store.ts';
import { isNoMemory } from '../engine/memory.ts';
import { barLength, newAudioRegion, newId, newMidiRegion, newProject, newTrack, TRACK_COLORS } from '../model/ops.ts';
import type { Id, ImportNote, Project, Track } from '../model/types.ts';
import { audioDuration } from './audio.ts';
import type { ImportDeps, ImportResult } from './types.ts';

interface NamedFile { name: string; blob: Blob }

const audioFile = /\.(wav|wave|m4a|mp3|aac|flac|ogg|opus)$/i;
const midiFile = /\.midi?$/i;

/** Names are compared without case, spacing and punctuation, in any alphabet. */
const plain = (name: string) => name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** "Song - 02 - Lead_Vox.wav" becomes "Lead Vox". "808 Bass" keeps its number. */
function trackName(fileName: string, song: string): string {
  let name = fileName.replace(/^.*[\\/]/, '').replace(/\.\w+$/, '').replaceAll('_', ' ').trim();
  if (song && name.toLowerCase().startsWith(song.toLowerCase()) && /^\s*[-–:.]\s*\S/.test(name.slice(song.length))) {
    name = name.slice(song.length).replace(/^\s*[-–:.]\s*/, '');
  }
  return name.replace(/^(?:\d{1,2}\s*[-.)]\s*|0\d\s+)(?=\S)/, '').trim() || fileName;
}

const isMixName = (name: string, song: string) =>
  /(^|[\s(-])(mix ?down|full mix|final mix|master|mastered)\)?$|^mix$/i.test(name) || (!!song && plain(name) === plain(song));

/**
 * The way in that uses only BandLab's own downloads: stems, MIDI and the finished mix, loose or in
 * ZIPs. Every stem becomes a track that plays as downloaded.
 */
export async function importStems(
  files: NamedFile[], options: { bpm: number; timeSignature: [number, number]; name: string }, deps: ImportDeps,
): Promise<ImportResult> {
  const { bpm, timeSignature } = options;
  const song = options.name.trim();
  const project: Project = { ...newProject(song || 'Imported song'), bpm, timeSignature };
  const { tracks } = project;
  const bar = barLength(project);
  project.loop.end = bar * 4;
  const notes: ImportNote[] = [];
  const say = (level: ImportNote['level'], text: string, trackId: Id | null = null) => notes.push({ level, trackId, text });
  const all = await unpack(files, deps, say);

  const assets = new Map<Id, Blob>();
  const audio = new AudioStore(async (id) => assets.get(id));
  const addAsset = ({ id, file, name, duration }: (typeof sounds)[number]): Id => {
    assets.set(id, file.blob);
    project.assets[id] = { id, name, kind: 'audio', ext: /\.(\w+)$/.exec(file.name)![1]!.toLowerCase(), duration };
    return id;
  };
  const addTrack = (name: string): Track => {
    const track = newTrack('audio', name, TRACK_COLORS[tracks.length % TRACK_COLORS.length]);
    tracks.push(track);
    return track;
  };

  const sounds: { id: Id; file: NamedFile; name: string; duration: number }[] = [];
  for (const file of all.filter((f) => audioFile.test(f.name))) {
    const id = newId();
    const duration = await audioDuration(file.blob, audio, id);
    if (duration) sounds.push({ id, file, name: trackName(file.name, song), duration });
    else say('missing', `'${file.name}' could not be read as sound and was left out.`);
  }
  let mixdownAssetId: Id | null = null;
  const mixes = sounds.filter((s) => isMixName(s.name, song));
  const stems = mixes.length < sounds.length ? sounds.filter((s) => !mixes.includes(s)) : sounds;
  if (mixes.length < sounds.length) {
    for (const mix of mixes) {
      if (mixdownAssetId) say('info', `'${mix.file.name}' looks like another finished mix and was left out.`);
      else {
        mixdownAssetId = addAsset(mix);
        say('info', `'${mix.file.name}' looks like the finished mix, so it is not a track. You hear it until you change how the song sounds.`);
      }
    }
  }
  for (const stem of stems) {
    const { name, duration } = stem;
    const assetId = addAsset(stem);
    // The same sound as a clip, so the track can also be cut and moved.
    Object.assign(addTrack(name), {
      playback: 'exact', exact: { assetId }, regions: [newAudioRegion(assetId, 0, duration, name)],
    } satisfies Partial<Track>);
  }

  const byName = (name: string) => tracks.find((t) => t.exact && t.kind === 'audio' && plain(t.name) !== '' && plain(t.name) === plain(name));
  for (const file of all.filter((f) => midiFile.test(f.name))) {
    let midi;
    try {
      midi = deps.readMidi(new Uint8Array(await file.blob.arrayBuffer()));
    } catch {
      say('missing', `'${file.name}' could not be read as MIDI and was left out.`);
      continue;
    }
    const parts = midi.tracks.filter((t) => t.notes.length);
    if (!parts.length) say('info', `'${file.name}' has no notes in it and was left out.`);
    // 120 is also what a file without a tempo reads as, so then the notes follow the song's beats.
    const scale = midi.bpm === 120 ? 120 / bpm : 1;
    if (scale === 1 && Math.abs(midi.bpm - bpm) > 0.01) {
      say('info', `'${file.name}' was written at ${+midi.bpm.toFixed(2)} BPM, but the song is set to ${bpm} BPM. If the grid doesn't line up, change the song's tempo before you import.`);
    }
    const fileTrack = trackName(file.name, song);
    for (const [i, part] of parts.entries()) {
      const single = parts.length === 1;
      const own = part.name.trim();
      const name = single ? fileTrack : own || `${fileTrack} ${i + 1}`;
      const track = (single ? byName(fileTrack) : undefined) ?? (own ? byName(own) : undefined) ?? addTrack(name);
      const midiNotes = part.notes.map((n) => ({ ...n, start: n.start * scale, duration: n.duration * scale }));
      const end = Math.max(...midiNotes.map((n) => n.start + n.duration));
      const isDrums = part.channel === 9 || /drum|percussion|\bkit\b/i.test(track.name);
      track.kind = isDrums ? 'drums' : 'instrument';
      track.instrument = { id: deps.matchImported(track.name, isDrums ? 'drum-machine' : '').id, params: {} };
      track.regions = [newMidiRegion(0, Math.max(bar, Math.ceil(end / bar - 1e-6) * bar), midiNotes, track.name)];
      say('approximate', track.exact
        ? `The ${isDrums ? 'drum sounds' : 'instrument'} on '${track.name}' ${isDrums ? 'are' : 'is'} ours, not BandLab's, when the track is set to Editable.`
        : `'${track.name}' came as notes only, so it plays with ${isDrums ? 'drum sounds' : 'an instrument'} of ours.`, track.id);
    }
  }

  if (!tracks.length) {
    throw new Error('There are no stems in these files. Choose the WAV, M4A, MP3 or MIDI files you downloaded from BandLab, or the ZIP they came in.');
  }
  if (stems.length) {
    say('info', 'BandLab\'s downloads hold the sound of each track, but not its volume, position left or right, clips or effect settings. Set the balance by ear, or use the exporter to bring those too.');
  }
  project.origin = { app: 'bandlab', revisionId: '', importedAt: new Date().toISOString(), mixdownAssetId, notes };
  return { project, assets, audio };
}

async function unpack(
  files: NamedFile[], deps: ImportDeps, say: (level: ImportNote['level'], text: string) => void, depth = 0,
): Promise<NamedFile[]> {
  const out: NamedFile[] = [];
  for (const file of files) {
    const base = file.name.replace(/^.*[\\/]/, '');
    // Folders, and the hidden files macOS adds to ZIPs.
    if (!base || base.startsWith('.') || file.name.includes('__MACOSX')) continue;
    if (audioFile.test(base) || midiFile.test(base)) out.push({ name: base, blob: file.blob });
    else if (/\.zip$/i.test(base) && depth < 3) {
      const zip = await deps.openZip(file.blob).catch(() => null);
      if (!zip) {
        say('missing', `'${base}' is damaged and could not be opened. Download it again to get what is inside.`);
        continue;
      }
      const inner: NamedFile[] = [];
      for (const name of zip.names) {
        if (!/\.(zip|wave?|m4a|mp3|aac|flac|ogg|opus|midi?)$/i.test(name)) continue;
        try {
          inner.push({ name, blob: await zip.read(name) });
        } catch (error) {
          if (isNoMemory(error)) throw error;
          say('missing', `'${name.replace(/^.*[\\/]/, '')}' in '${base}' is damaged and was left out. Download it again to get it.`);
        }
      }
      out.push(...await unpack(inner, deps, say, depth + 1));
    } else say('info', `'${base}' isn't sound or MIDI and was left out.`);
  }
  return out;
}
