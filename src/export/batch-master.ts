/** Batch mastering of finished audio files, one file in memory at a time, into one file or one ZIP. */
import type { Mastering } from '../model/types.ts';
import { addRegion, addTrack, newAudioRegion, newProject, newTrack } from '../model/ops.ts';
import { autoMasteringInput } from '../engine/mastering.ts';
import { isNoMemory, letGo } from '../engine/memory.ts';
import { renderProject, type RenderOptions } from '../engine/offline.ts';
import { clipOf, stored, type AudioSource } from '../engine/regions.ts';
import { writeZip, type ZipEntry } from '../storage/zip.ts';
import type { M4aBitrate } from './m4a.ts';
import { encodeMp3, type Mp3Bitrate } from './mp3.ts';
import type { StemFormat } from './stems.ts';
import { encodeLongWav, type WavBits } from './wav.ts';

export interface BatchMasterOptions extends Pick<RenderOptions, 'deps' | 'sampleRate' | 'signal'> {
  mastering: Mastering;
  format?: StemFormat;
  bits?: WavBits;
  kbps?: Mp3Bitrate;
  m4aKbps?: M4aBitrate;
  /** Measure each file's loudness and set the mastering input level automatically. */
  autoInput?: boolean;
  /** Override file decoding in tests. */
  decode?: (file: File) => Promise<AudioBuffer>;
  onProgress?: (fraction: number, label: string) => void;
}

export interface BatchMasterResult {
  blob: Blob;
  ext: StemFormat | 'zip';
  /** Base file name when only one file was mastered. */
  name?: string;
}

const cleanName = (file: File) => file.name.replace(/\.[^.]+$/, '').replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').replace(/[. ]+$/, '').slice(0, 80) || 'Track';

async function decodeFile(file: File): Promise<AudioBuffer> {
  const ctx = new OfflineAudioContext(1, 1, 44100);
  const bytes = await file.arrayBuffer();
  return ctx.decodeAudioData(bytes).catch((e: unknown) => {
    throw isNoMemory(e) ? e : new Error(`"${file.name}" can't be read as sound. Convert it to WAV or MP3 and add it again.`);
  });
}

/**
 * Master finished audio files one at a time, releasing each decoded and rendered buffer before moving on.
 * One file returns that file directly; several return a single ZIP archive.
 */
export async function masterFiles(files: readonly File[], options: BatchMasterOptions): Promise<BatchMasterResult> {
  if (!files.length) throw new Error('Choose at least one audio file to master.');
  const {
    mastering, format = 'wav', bits = 24, kbps = 320, m4aKbps = 256, autoInput = true,
    decode = decodeFile, onProgress = () => {}, signal, ...render
  } = options;
  const entries: ZipEntry[] = [];
  const used = new Set<string>();
  const unique = (base: string) => {
    let candidate = `${base}.${format}`;
    for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${base} ${n}.${format}`;
    used.add(candidate.toLowerCase());
    return candidate;
  };
  let onlyName: string | undefined;

  for (const [i, file] of files.entries()) {
    if (signal?.aborted) throw signal.reason ?? new DOMException('Cancelled', 'AbortError');
    const base = cleanName(file);
    const label = `${file.name} (${i + 1} of ${files.length})`;
    const share = format === 'wav' ? 1 : 0.7;
    onProgress(i / files.length, label);

    const decoded = await decode(file);
    let rendered: AudioBuffer | null = null;
    try {
      const clip = clipOf(decoded);
      // Read channel views through stored() so compact and float clips follow one path.
      clip.channels.forEach((_, c) => stored(clip, c));
      const input = autoInput ? (autoMasteringInput(decoded) ?? mastering.input) : mastering.input;
      const duration = decoded.length / decoded.sampleRate;
      const assetId = 'batch-file';
      const track = newTrack('audio', base);
      let project = addTrack(newProject(base), track);
      project = addRegion(project, track.id, newAudioRegion(assetId, 0, duration, base));
      project = {
        ...project,
        assets: { [assetId]: { id: assetId, name: file.name, kind: 'audio', ext: file.name.split('.').pop()?.toLowerCase() || 'wav', duration } },
        mastering: { ...mastering, bypass: false, input },
      };
      const source: AudioSource = {
        get: (id) => (id === assetId ? decoded : undefined),
        clip: (id) => (id === assetId ? clip : undefined),
      };
      rendered = await renderProject(project, source, {
        ...render,
        sampleRate: render.sampleRate ?? decoded.sampleRate,
        end: duration,
        tail: 0,
        signal,
        onProgress: (f) => onProgress((i + f * share) / files.length, label),
      });
      const encodeProgress = (f: number) => onProgress((i + share + f * (1 - share)) / files.length, label);
      const data = format === 'mp3' ? await encodeMp3(rendered, kbps, encodeProgress, signal)
        : format === 'm4a' ? await (await import('./m4a.ts')).encodeM4a(rendered, m4aKbps, encodeProgress, signal)
          : await encodeLongWav(rendered, bits, { dither: bits === 16, signal });
      const fileName = unique(`${base} (mastered)`);
      onlyName = `${base} (mastered)`;
      entries.push({ name: fileName, data });
    } finally {
      if (rendered) letGo(rendered);
      letGo(decoded);
    }
  }
  onProgress(1, 'Done');
  if (entries.length === 1) return { blob: entries[0]!.data as Blob, ext: format, name: onlyName };
  return { blob: await writeZip(entries), ext: 'zip' };
}
