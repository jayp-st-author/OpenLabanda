/** Files coming in, by dialog or by drop: project files, BandLab exports, sounds and MIDI. */
import type { Asset, Id, Project, Track } from '../model/types.ts';
import { addTrack, barLength, editTrack, findTrack, newAudioRegion, newId, newMidiRegion, newProject, newTrack, setTempo, TRACK_COLORS } from '../model/ops.ts';
import { useStudio } from '../model/store.ts';
import { effectForBandlab, resolveParams } from '../effects/registry.ts';
import { inWords } from '../engine/memory.ts';
import { finishImport } from '../import/finish.ts';
import type { ImportDeps, OnProgress } from '../import/types.ts';
import { type BandlabExport, importBandlab } from '../import/bandlab/import.ts';
import { receiveBandlab } from '../import/receive.ts';
import { defaultInstrumentParams, fallbackInstrument, instrumentById, matchImported } from '../instruments/registry.ts';
import { readMidi } from '../midi/file.ts';
import { readBundle } from '../storage/bundle.ts';
import { openZip } from '../storage/zip.ts';
import { edit, song } from './actions.ts';
import { coverFrom } from './cover.ts';
import { trackOf } from './edits.ts';
import { plural } from './format.ts';
import { db, toast, toastError, transport } from './session.ts';
import { readSound } from './sounds.ts';
import { openProject, useApp } from './song.ts';
import { showClip } from './timeline/Timeline.tsx';
import { during, messageOf } from './toast.ts';

export const SOUND = /\.(wav|wave|mp3|m4a|aac|flac|ogg|opus|webm|aiff?|mp4|m4v|mov|3gp)$/i;
const MIDI = /\.midi?$/i;
export const ACCEPT = '.olab,.zip,.wav,.mp3,.m4a,.aac,.flac,.ogg,.opus,.webm,.aif,.aiff,.mp4,.m4v,.mov,.3gp,.mid,.midi';

export const importDeps: ImportDeps = {
  openZip,
  readMidi: (bytes) => {
    const m = readMidi(bytes);
    return { ...m, bpm: m.bpm ?? 120, timeSignature: m.timeSignature ?? [4, 4] };
  },
  effectForBandlab, resolveParams, matchImported, coverFrom,
};

/** Set once something came over with the bookmark, so whoever has it isn't told about it again. */
const BROUGHT = 'openlab:brought';
export const hasBrought = (): boolean => localStorage.getItem(BROUGHT) !== null;
export const noteBrought = (): void => {
  // Without room for it nothing is lost but this.
  try { localStorage.setItem(BROUGHT, '1'); } catch (e) { console.warn(e); }
};

const busy = (text: string, fraction = 0) => useApp.setState({ busy: { text, fraction } });

/** Ask for files with the browser's own dialog, or for a folder, which gives all files in it. */
export function chooseFiles(accept = ACCEPT, multiple = true, folder = false): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    // iPhones grey out files whose ending they don't know, .olab among them. What can't be opened says so.
    if (!matchMedia('(pointer: coarse)').matches) input.accept = accept;
    input.multiple = multiple;
    input.webkitdirectory = folder;
    input.onchange = () => resolve([...input.files ?? []]);
    input.oncancel = () => resolve([]);
    input.click();
  });
}

export interface DropPlace { time: number; trackId: Id | null }
export const startOf = (place?: DropPlace): number => place?.time ?? transport.position();
/** The first file goes on the track it is dropped on, if it is a sound and that is an audio track. Nothing means a new track. */
export function trackForFile(p: Project, index: number, sound: boolean, place?: DropPlace): Track | undefined {
  const track = index === 0 && sound && place?.trackId ? findTrack(p, place.trackId) : undefined;
  return track?.kind === 'audio' ? track : undefined;
}

const isUsable = (f: File): boolean => SOUND.test(f.name) || MIDI.test(f.name) || /^(audio|video)\//.test(f.type);
export const canOpen = (f: File): boolean => isUsable(f) || /\.(olab|zip)$/i.test(f.name);

const OPENS = /\.(olab|zip|midi?)$/i;
/** More tracks than this from one folder is somebody's whole collection, not a song. */
const MOST = 100;

const filesOf = async (entry: FileSystemEntry): Promise<File[]> => {
  if (entry.isFile) return [await new Promise<File>((resolve, reject) => { (entry as FileSystemFileEntry).file(resolve, reject); })];
  const reader = (entry as FileSystemDirectoryEntry).createReader(), inside: FileSystemEntry[] = [];
  // It hands them out in portions, and an empty one is the end.
  for (;;) {
    const some = await new Promise<FileSystemEntry[]>((resolve, reject) => { reader.readEntries(resolve, reject); });
    if (!some.length) break;
    inside.push(...some);
  }
  const all: File[] = [];
  for (const e of inside.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) if (!e.name.startsWith('.') && e.name !== '__MACOSX') all.push(...await filesOf(e));
  return all;
};

/**
 * What was dropped, with the files inside of folders. Of those only sounds are taken, and with `song` also what else a
 * song is made from. Call it while the drop is handled: the browser forgets the files right after.
 */
export async function droppedFiles(data: Pick<DataTransfer, 'files' | 'items'>, song = false): Promise<File[]> {
  const plain = [...data.files];
  const entries = [...data.items].flatMap((i) => (i.kind === 'file' ? i.webkitGetAsEntry?.() ?? [] : []));
  const folder = entries.find((e) => e.isDirectory);
  if (!folder) return plain;
  const all: File[] = [];
  let within = 0;
  for (const e of entries) {
    const files = await filesOf(e);
    const fit = e.isDirectory ? files.filter((f) => SOUND.test(f.name) || (song && OPENS.test(f.name))) : files;
    if (e.isDirectory) within += fit.length;
    all.push(...fit);
  }
  if (!all.length) throw new Error(`There is nothing in the folder “${folder.name}” that can be used here.`);
  if (song && within > MOST) throw new Error(`There are ${within} files in the folder, too many for one song. Drop up to ${MOST}, or drop the folder on the Sounds panel to keep them all under Your sounds.`);
  return all;
}

/** Take in whatever was chosen or dropped. `askStems` handles files that need a tempo first. */
export async function takeFiles(files: File[], askStems: (files: File[]) => void, showReport: () => void, place?: DropPlace): Promise<void> {
  if (!files.length) return;
  try {
    const bundle = files.find((f) => /\.olab$/i.test(f.name));
    if (bundle) { await openBundle(bundle); return; }
    const zip = files.find((f) => /\.zip$/i.test(f.name));
    if (zip) {
      busy('Opening the file');
      if ((await openZip(zip)).names.includes('manifest.json')) { await openBandlab(zip); showReport(); } else askStems(files);
      return;
    }
    const usable = files.filter(isUsable);
    if (!usable.length) throw new Error(`"${files[0]!.name}" is not something the studio can open. It opens .olab songs, BandLab exports, audio, video and MIDI files.`);
    if (useApp.getState().screen === 'start') await openProject(newProject(usable[0]!.name.replace(/\.\w+$/, '')), new Map());
    await during(() => addFiles(files, place));
  } catch (e) {
    toastError(e);
  } finally {
    useApp.setState({ busy: null });
  }
}

async function openBundle(file: File): Promise<void> {
  busy('Opening the song');
  const { project, assets } = await readBundle(file);
  // All songs share the sounds in this browser. One that is here already stays as it is, whatever a file from somebody
  // else has under its name.
  for (const id of assets.keys()) if (await db.asset(id)) assets.delete(id);
  // Opening an older file of a song that is also here must not replace the newer one.
  const taken = [...await db.list(), ...(await db.deleted()).songs].some((s) => s.id === project.id);
  await openProject(taken ? { ...project, id: newId() } : project, assets);
  if (taken) toast({ text: 'Opened as a new song. The one you already had is still in your Library.' });
}

/** For an import that failed. Nothing is saved before it is done. */
export const tooLarge = (error: unknown): never => {
  throw inWords(error, 'There isn\'t enough free memory for this song, so it was not imported. Nothing was changed or saved.');
};

/** From a ZIP, or from what the exporter sent straight here. */
async function openBandlab(source: File | BandlabExport, tell: OnProgress = (fraction, text) => busy(text, fraction), signal?: AbortSignal): Promise<void> {
  const [result, project] = await importBandlab(source, importDeps, tell).then(async (r) => [r, await finishImport(r, tell)] as const).catch(tooLarge);
  signal?.throwIfAborted();
  await openProject(project, result.assets, result.audio);
}

/**
 * The exporter opened this page at #receive and sends a song from BandLab's tab. Ends with that song
 * and its report, or in the Library with a sentence about what went wrong.
 */
export async function receiveSong(showReport: () => void, win: Window = window): Promise<void> {
  // Dropped at once, so a reload doesn't wait for a tab that has given up by then.
  win.history.replaceState(null, '', win.location.pathname + win.location.search);
  const stop = new AbortController();
  const { signal } = stop;
  const cancel = () => stop.abort(new Error('You cancelled, so the song was not brought over.'));
  const tell: OnProgress = (fraction, text) => {
    if (!signal.aborted) useApp.setState({ busy: { text: text.replace('Receiving the song', 'Receiving your song from BandLab'), fraction, cancel } });
  };
  const cancelled = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => {
      // receiveBandlab tells BandLab's tab when this page is left, and has no other way to be stopped.
      win.dispatchEvent(new Event('pagehide'));
      reject(signal.reason);
    });
  });
  try {
    await Promise.race([cancelled, receiveBandlab(win, tell).then((sent) => openBandlab(sent, tell, signal))]);
    showReport();
    noteBrought();
  } catch (e) {
    if (useApp.getState().screen === 'studio') toastError(e);
    else useApp.setState({ notice: messageOf(e) });
  } finally {
    useApp.setState({ busy: null });
  }
}

/** Add sounds and notes to the open song: one track each, except that a sound dropped on an audio track goes there. */
async function addFiles(files: File[], place?: DropPlace): Promise<void> {
  const at = startOf(place);
  const { id } = song();
  const made: { track: Track; asset?: Asset }[] = [];
  let tempo: Pick<Project, 'bpm' | 'timeSignature'> | null = null;
  const failed: string[] = [];
  const color = () => TRACK_COLORS[(song().tracks.length + made.length) % TRACK_COLORS.length];
  for (const [i, file] of files.entries()) {
    busy(`Reading ${file.name}`, i / files.length);
    try {
      if (!isUsable(file)) throw new Error(`"${file.name}" is not sound or MIDI.`);
      if (MIDI.test(file.name)) {
        const midi = readMidi(new Uint8Array(await file.arrayBuffer()));
        const p = song();
        if (!p.tracks.length && midi.bpm) tempo ??= { bpm: midi.bpm, timeSignature: midi.timeSignature ?? p.timeSignature };
        const scale = (midi.bpm ?? 120) / (tempo?.bpm ?? p.bpm);
        const bar = barLength({ ...p, ...tempo });
        for (const part of midi.tracks.filter((t) => t.notes.length)) {
          const name = part.name.trim() || file.name.replace(/\.\w+$/, '');
          const drums = part.channel === 9;
          const track = newTrack(drums ? 'drums' : 'instrument', name, color());
          const def = instrumentById(matchImported(name, drums ? 'drum-machine' : '').id) ?? fallbackInstrument(track.kind);
          track.instrument = { id: def.id, params: defaultInstrumentParams(def) };
          const notes = part.notes.map((n) => ({ ...n, start: n.start * scale, duration: n.duration * scale }));
          const end = notes.reduce((last, n) => Math.max(last, n.start + n.duration), 0);
          track.regions = [newMidiRegion(at, Math.max(bar, Math.ceil(end / bar - 1e-6) * bar), notes, name)];
          made.push({ track });
        }
      } else {
        const asset = await readSound(file);
        const track = newTrack('audio', asset.name, color());
        track.regions = [newAudioRegion(asset.id, at, asset.duration!, asset.name)];
        made.push({ track, asset });
      }
    } catch (e) {
      failed.push((e as Error).message);
    }
  }
  // Another tab can take the song by force when this one didn't answer it.
  if (song().id !== id) throw new Error('The song was opened in another tab meanwhile, so nothing was added to it. Add the files again there.');
  if (made.length) {
    edit(made.length > 1 ? 'Add files' : 'Add file', (p) => {
      const assets = Object.fromEntries(made.flatMap((m) => (m.asset ? [[m.asset.id, m.asset]] : [])));
      let next: Project = tempo ? { ...setTempo(p, tempo.bpm), timeSignature: tempo.timeSignature } : p;
      // It stays the same bar in the new tempo.
      for (const { track } of made) track.regions = track.regions.map((r) => ({ ...r, start: at * p.bpm / next.bpm }));
      next = { ...next, assets: { ...p.assets, ...assets } };
      for (const [i, m] of made.entries()) {
        const target = trackForFile(next, i, !!m.asset, place);
        next = target ? editTrack(next, target.id, (t) => ({ ...t, regions: [...t.regions, ...m.track.regions] })) : addTrack(next, m.track);
      }
      return next;
    });
    const ids = made.flatMap((m) => m.track.regions.map((r) => r.id)), first = trackOf(song(), ids[0]!)!;
    useStudio.getState().selectRegions(ids, first.id);
    showClip(first.id, made[0]!.track.regions[0]!);
  }
  if (failed.length) toast({ text: failed.length === 1 ? failed[0]! : `${plural(failed.length, 'file')} can't be read: ${failed.join(' ')}`, tone: 'error' });
}
