import { AT_ONCE, AudioStore } from '../../engine/audio-store.ts';
import { isNoMemory } from '../../engine/memory.ts';
import type { Id } from '../../model/types.ts';
import { audioDuration } from '../audio.ts';
import type { ImportDeps, ImportResult, MidiFile, OnProgress } from '../types.ts';
import { parseRevision } from './parse.ts';
import type { ManifestFiles } from './parse.ts';
import { songHash } from './song.ts';

const damaged = 'This file is damaged or incomplete. Export the song from BandLab again, or download the file again.';

type Json = Record<string, unknown>;

/** What the exporter sends straight to OpenLabanda.Studio; see `receiveBandlab`. */
export interface BandlabExport {
  manifest: Json;
  revision: Json;
  /** By path, as in the ZIP. */
  files: Map<string, Blob>;
}

/** Both ways in, a ZIP and a direct transfer, become this. */
interface Source {
  manifest: Json;
  revision: Json;
  names: Set<string>;
  read(path: string): Promise<Blob>;
}

function checkManifest(manifest: Json): void {
  if (manifest.format !== 'openlab-bandlab-export') {
    throw new Error('This wasn\'t made by the OpenLabanda.Studio exporter, so it can\'t be opened as a BandLab song.');
  }
  if (typeof manifest.version !== 'number') throw new Error(damaged);
  if (manifest.version > 2) {
    throw new Error('This song was saved by a newer exporter than this version of OpenLabanda.Studio understands. Reload OpenLabanda.Studio to update it, then try again.');
  }
}

async function openExport(file: Blob, deps: ImportDeps): Promise<Source> {
  const magic = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  if (magic[0] !== 0x50 || magic[1] !== 0x4b) {
    throw new Error('This isn\'t a song exported from BandLab. Choose the ZIP file that the OpenLabanda.Studio exporter saved.');
  }
  const zip = await deps.openZip(file).catch((cause: unknown) => { throw new Error(damaged, { cause }); });
  const names = new Set(zip.names);
  if (!names.has('manifest.json')) {
    throw new Error('This ZIP wasn\'t made by the OpenLabanda.Studio exporter. If it holds stems you downloaded from BandLab, import it as stems instead.');
  }
  const readJson = async (name: string): Promise<Json> => {
    try {
      const value: unknown = JSON.parse(await (await zip.read(name)).text());
      if (value && typeof value === 'object' && !Array.isArray(value)) return value as Json;
    } catch (cause) {
      throw new Error(damaged, { cause });
    }
    throw new Error(damaged);
  };
  const manifest = await readJson('manifest.json');
  // Before the rest is read, so a newer file says so instead of looking damaged.
  checkManifest(manifest);
  return { manifest, revision: await readJson('revision.json'), names, read: (path) => zip.read(path) };
}

/**
 * Opens a ZIP made by the exporter, or what it sent straight here. Anything missing inside becomes a
 * note, not an error. `assetId` names the asset of a file that is stored already.
 */
export async function importBandlab(
  input: Blob | BandlabExport, deps: ImportDeps, onProgress: OnProgress = () => {}, assetId?: (path: string) => Id | undefined,
): Promise<ImportResult> {
  onProgress(0, 'Opening the song');
  let source: Source;
  if (input instanceof Blob) source = await openExport(input, deps);
  else {
    checkManifest(input.manifest);
    source = { ...input, names: new Set(input.files.keys()), read: async (path) => input.files.get(path)! };
  }
  const { manifest, revision, names } = source;

  // Read every file first, so one that is listed but unreadable counts as missing from here on.
  const listed = (manifest.files ?? {}) as Partial<Record<keyof ManifestFiles, unknown>>;
  const entries = (v: unknown) => Object.entries(v && typeof v === 'object' ? v : {})
    .filter((e): e is [string, string] => typeof e[1] === 'string' && names.has(e[1]));
  const samples = entries(listed.samples);
  const renders = entries(listed.renders);
  const mixdown = typeof listed.mixdown === 'string' && names.has(listed.mixdown) ? listed.mixdown : null;
  const checked = new Set([...renders.map((e) => e[1]), ...(mixdown ? [mixdown] : []), ...measuredSamples(revision, samples)]);
  const paths = [...new Set([...samples.map((e) => e[1]), ...checked])];
  const blobs = new Map<string, Blob>();
  const midi = new Map<string, MidiFile>();
  const durations = new Map<string, number>();
  const decoded = new AudioStore();
  let started = 0;
  const readNext = async (): Promise<void> => {
    while (started < paths.length) {
      const path = paths[started++]!;
      onProgress((0.95 * (started - 1)) / paths.length, `Reading sounds, ${started} of ${paths.length}`);
      try {
        const blob = await source.read(path);
        if (!blob.size) continue;
        if (/\.midi?$/i.test(path)) midi.set(path, deps.readMidi(new Uint8Array(await blob.arrayBuffer())));
        else if (checked.has(path)) {
          const seconds = await audioDuration(blob, decoded, path);
          if (!seconds) continue;
          durations.set(path, seconds);
        }
        blobs.set(path, blob);
      } catch (error) {
        // Anything else is unreadable: left out, and noted by the parser where the song needs it.
        if (!isNoMemory(error)) continue;
        started = paths.length;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, readNext));

  onProgress(0.95, 'Building the project');
  const usable = (list: [string, string][]) => Object.fromEntries(list.filter((e) => blobs.has(e[1])));
  const { project, assetPaths } = parseRevision({
    ...revision, id: revision.id || manifest.revisionId, name: revision.name || manifest.title,
    // From version 2 on, what BandLab's list of songs says of it.
    song: { ...(revision.song as Json | undefined), ...(manifest.song as Json | undefined) },
  }, {
    samples: usable(samples), renders: usable(renders), mixdown: mixdown && blobs.has(mixdown) ? mixdown : null,
  }, { ...deps, midi, durations, assetId });

  const from = await songHash({ ...revision, id: revision.id || manifest.revisionId });
  if (from) project.origin!.song = from;

  // Nobody misses a picture that can't be read, so no note says so.
  const picture = (manifest.files as Json | undefined)?.cover;
  const cover = typeof picture === 'string' && names.has(picture) && await source.read(picture).then((blob) => deps.coverFrom?.(blob)).catch(() => undefined);
  if (cover) project.cover = cover;

  const problems = Array.isArray(manifest.problems) ? manifest.problems.filter((p) => typeof p === 'string') : [];
  if (problems.length) {
    const more = problems.length > 5 ? ` And ${problems.length - 5} more.` : '';
    project.origin!.notes.push({ level: 'info', trackId: null, text: `While saving the song, the exporter reported: ${problems.slice(0, 5).join(' ')}${more}` });
  }
  const assets = new Map<Id, Blob>([...assetPaths].map(([id, path]) => [id, blobs.get(path)!]));
  const audio = new AudioStore(async (id) => assets.get(id));
  audio.adopt(decoded, assetPaths);
  onProgress(1, 'Done');
  return { project, assets, audio };
}

/** Whole tracks and sampler pads have no clip to tell us their length, and clips that play backwards count from their sound's end. */
function measuredSamples(revision: Json, samples: [string, string][]): string[] {
  const ids = new Set<string>();
  for (const t of Array.isArray(revision.tracks) ? revision.tracks : []) {
    if (t?.sampleId && !t.regions?.length) ids.add(String(t.sampleId));
    if (Array.isArray(t?.regions)) for (const r of t.regions) if (Number(r?.playbackRate) < 0) ids.add(String(r.sampleId));
    const layers = t?.samplerKit?.kit?.layers;
    if (Array.isArray(layers)) for (const layer of layers) if (layer?.sampleId) ids.add(String(layer.sampleId));
  }
  return samples.filter(([id, path]) => ids.has(id) && !/\.midi?$/i.test(path)).map((e) => e[1]);
}
